import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  DEFAULT_REPLAY_MAX_DURATION_MS,
  decodeTelemetryFrame,
  encodeTelemetryFrame,
  type EntityMetadata,
  type EntityMetadataResponse,
  type ReplayMode,
  type ReplayStatusResponse,
  type TelemetryFrame,
  type TelemetryLayer,
} from '@meridian/shared';
import {
  generateBundledReplayDataset,
  type BundledReplayOptions,
} from '../data/fallbackFixtures.js';

const REPLAY_FILE_MAGIC = 0x4d525250; // "MRRP"
const REPLAY_FILE_VERSION = 1;
const REPLAY_FILE_HEADER_BYTES = 12;

export interface StoredReplayFrame {
  readonly layer: TelemetryLayer;
  readonly timestampMs: number;
  readonly entityCount: number;
  readonly binary: Uint8Array;
}

export interface ReplayManagerOptions {
  initialMode?: ReplayMode;
  maxDurationMs?: number;
  recording?: boolean;
  bundledOptions?: BundledReplayOptions;
  now?: () => number;
}

function toUint8Array(input: ArrayBuffer | Uint8Array): Uint8Array {
  if (input instanceof Uint8Array) {
    return new Uint8Array(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
  }
  return new Uint8Array(input.slice(0));
}

function encodeFrameToUint8(frame: TelemetryFrame): Uint8Array {
  return new Uint8Array(encodeTelemetryFrame(frame));
}

/**
 * Manages rolling 5-minute binary telemetry recording, disk persistence, and
 * deterministic offline Replay Mode playback for flights and ships.
 */
export class ReplayManager {
  public readonly maxDurationMs: number;

  private readonly now: () => number;
  private mode: ReplayMode;
  private recording: boolean;

  private readonly bundledFrames: Record<TelemetryLayer, StoredReplayFrame[]>;
  private readonly bundledMetadata: Record<TelemetryLayer, Map<number, EntityMetadata>>;

  private readonly recordedFrames: Record<TelemetryLayer, StoredReplayFrame[]> = {
    flights: [],
    ships: [],
  };
  private readonly recordedMetadata: Record<TelemetryLayer, Map<number, EntityMetadata>> = {
    flights: new Map(),
    ships: new Map(),
  };

  private readonly currentIndex: Record<TelemetryLayer, number> = {
    flights: 0,
    ships: 0,
  };
  private readonly iterCursor: Record<TelemetryLayer, number> = {
    flights: 0,
    ships: 0,
  };
  private readonly latestPlayedEntities: Record<TelemetryLayer, Map<number, EntityMetadata>> = {
    flights: new Map(),
    ships: new Map(),
  };

  constructor(options: ReplayManagerOptions = {}) {
    this.mode = options.initialMode ?? 'replay';
    this.maxDurationMs = Math.max(10_000, options.maxDurationMs ?? DEFAULT_REPLAY_MAX_DURATION_MS);
    this.recording = options.recording ?? false;
    this.now = options.now ?? (() => Date.now());

    const bundled = generateBundledReplayDataset(options.bundledOptions);
    this.bundledFrames = {
      flights: bundled.flightFrames.map((frame) => ({
        layer: 'flights',
        timestampMs: frame.timestampMs,
        entityCount: frame.entities.length,
        binary: encodeFrameToUint8(frame),
      })),
      ships: bundled.shipFrames.map((frame) => ({
        layer: 'ships',
        timestampMs: frame.timestampMs,
        entityCount: frame.entities.length,
        binary: encodeFrameToUint8(frame),
      })),
    };
    this.bundledMetadata = {
      flights: bundled.flightMetadata,
      ships: bundled.shipMetadata,
    };

    // Hydrate initial active replay snapshot stamped at current clock so lastSeenMs is never in the future
    const initNow = this.now();
    this.syncLatestFromStoredFrame('flights', this.bundledFrames.flights[0], initNow);
    this.syncLatestFromStoredFrame('ships', this.bundledFrames.ships[0], initNow);
  }

  public getMode(): ReplayMode {
    return this.mode;
  }

  public setMode(mode: ReplayMode): ReplayStatusResponse {
    if (mode !== 'live' && mode !== 'replay') {
      throw new RangeError(`Invalid replay mode: ${String(mode)}. Expected "live" or "replay".`);
    }
    this.mode = mode;
    if (mode === 'replay') {
      this.recording = false;
      const nowMs = this.now();
      const fBucket = this.getActiveBucket('flights');
      const sBucket = this.getActiveBucket('ships');
      this.syncLatestFromStoredFrame('flights', fBucket[this.currentIndex.flights % Math.max(1, fBucket.length)], nowMs);
      this.syncLatestFromStoredFrame('ships', sBucket[this.currentIndex.ships % Math.max(1, sBucket.length)], nowMs);
    }
    return this.getStatus();
  }

  public isRecording(): boolean {
    return this.recording;
  }

  public setRecording(enabled: boolean): void {
    this.recording = Boolean(enabled);
  }

  public hasRecordedFrames(layer?: TelemetryLayer): boolean {
    if (layer) {
      return this.recordedFrames[layer].length > 0;
    }
    return this.recordedFrames.flights.length > 0 || this.recordedFrames.ships.length > 0;
  }

  /**
   * Append a binary or structured TelemetryFrame to the rolling 5-minute buffer,
   * automatically pruning entries older than `maxDurationMs`.
   */
  public recordFrame(
    frameOrBuffer: TelemetryFrame | ArrayBuffer | Uint8Array,
    metadata?: ReadonlyArray<EntityMetadata>,
  ): StoredReplayFrame {
    let binary: Uint8Array;
    let decoded: TelemetryFrame;

    if (frameOrBuffer instanceof ArrayBuffer || frameOrBuffer instanceof Uint8Array) {
      binary = toUint8Array(frameOrBuffer);
      decoded = decodeTelemetryFrame(binary);
    } else {
      binary = encodeFrameToUint8(frameOrBuffer);
      decoded = decodeTelemetryFrame(binary);
    }

    const stored: StoredReplayFrame = {
      layer: decoded.layer,
      timestampMs: decoded.timestampMs,
      entityCount: decoded.entities.length,
      binary,
    };

    const bucket = this.recordedFrames[decoded.layer];
    bucket.push(stored);

    // Prune rolling window to maxDurationMs (default 5 minutes)
    const newestTs = stored.timestampMs;
    while (bucket.length > 1 && newestTs - bucket[0]!.timestampMs > this.maxDurationMs) {
      bucket.shift();
      if (this.currentIndex[decoded.layer] > 0) {
        this.currentIndex[decoded.layer] -= 1;
      }
      if (this.iterCursor[decoded.layer] > 0) {
        this.iterCursor[decoded.layer] -= 1;
      }
    }

    const metaMap = this.recordedMetadata[decoded.layer];
    if (metadata) {
      for (const item of metadata) {
        metaMap.set(item.entityId, { ...item, id: item.entityId });
      }
    }
    for (const entity of decoded.entities) {
      const prev = metaMap.get(entity.entityId);
      metaMap.set(entity.entityId, {
        id: entity.entityId,
        entityId: entity.entityId,
        layer: decoded.layer,
        callsign: prev?.callsign ?? (decoded.layer === 'flights' ? `ICAO-${entity.entityId.toString(16).toUpperCase()}` : `MMSI-${entity.entityId}`),
        name: prev?.name,
        originCountry: prev?.originCountry,
        category: prev?.category ?? (decoded.layer === 'flights' ? 'Aircraft' : 'Vessel'),
        lat: entity.lat,
        lon: entity.lon,
        alt: entity.alt,
        heading: entity.heading,
        speed: entity.speed,
        lastSeenMs: decoded.timestampMs,
      });
    }

    if (bucket.length === 1) {
      this.currentIndex[decoded.layer] = 0;
      this.iterCursor[decoded.layer] = 0;
      this.syncLatestFromStoredFrame(decoded.layer, stored);
    }

    return stored;
  }

  public clearRecordedFrames(): void {
    this.recordedFrames.flights = [];
    this.recordedFrames.ships = [];
    this.recordedMetadata.flights.clear();
    this.recordedMetadata.ships.clear();
    this.currentIndex.flights = 0;
    this.currentIndex.ships = 0;
    this.iterCursor.flights = 0;
    this.iterCursor.ships = 0;
    const nowMs = this.now();
    this.syncLatestFromStoredFrame('flights', this.bundledFrames.flights[0], nowMs);
    this.syncLatestFromStoredFrame('ships', this.bundledFrames.ships[0], nowMs);
  }

  public resetCursors(): void {
    this.currentIndex.flights = 0;
    this.currentIndex.ships = 0;
    this.iterCursor.flights = 0;
    this.iterCursor.ships = 0;
    const nowMs = this.now();
    const f = this.getActiveBucket('flights')[0];
    const s = this.getActiveBucket('ships')[0];
    this.syncLatestFromStoredFrame('flights', f, nowMs);
    this.syncLatestFromStoredFrame('ships', s, nowMs);
  }

  private getActiveBucket(layer: TelemetryLayer): StoredReplayFrame[] {
    return this.recordedFrames[layer].length > 0
      ? this.recordedFrames[layer]
      : this.bundledFrames[layer];
  }

  private getActiveMetadataSource(layer: TelemetryLayer): Map<number, EntityMetadata> {
    return this.recordedFrames[layer].length > 0
      ? this.recordedMetadata[layer]
      : this.bundledMetadata[layer];
  }

  private syncLatestFromStoredFrame(
    layer: TelemetryLayer,
    stored: StoredReplayFrame | undefined,
    overrideTimestampMs?: number,
  ): void {
    const target = this.latestPlayedEntities[layer];
    target.clear();
    if (!stored) return;

    const decoded = decodeTelemetryFrame(stored.binary);
    const metaSource = this.getActiveMetadataSource(layer);
    const ts = overrideTimestampMs ?? decoded.timestampMs;

    for (const entity of decoded.entities) {
      const base = metaSource.get(entity.entityId);
      target.set(entity.entityId, {
        id: entity.entityId,
        entityId: entity.entityId,
        layer,
        callsign: base?.callsign ?? (layer === 'flights' ? `ICAO-${entity.entityId.toString(16).toUpperCase()}` : `MMSI-${entity.entityId}`),
        name: base?.name,
        originCountry: base?.originCountry,
        category: base?.category ?? (layer === 'flights' ? 'Aircraft' : 'Vessel'),
        lat: entity.lat,
        lon: entity.lon,
        alt: entity.alt,
        heading: entity.heading,
        speed: entity.speed,
        lastSeenMs: ts,
      });
    }
  }

  /**
   * Peek the currently active replay binary frame (matching latestPlayedEntities)
   * without advancing the playback cursor.
   */
  public getCurrentFrameBinary(layer: TelemetryLayer, overrideTimestampMs?: number): Uint8Array {
    const bucket = this.getActiveBucket(layer);
    if (bucket.length === 0) {
      return encodeFrameToUint8({
        version: 1,
        layer,
        timestampMs: overrideTimestampMs ?? this.now(),
        entities: [],
      });
    }
    const index = this.currentIndex[layer] % bucket.length;
    const stored = bucket[index]!;
    if (overrideTimestampMs === undefined) {
      return new Uint8Array(stored.binary);
    }
    const decoded = decodeTelemetryFrame(stored.binary);
    return encodeFrameToUint8({
      ...decoded,
      timestampMs: overrideTimestampMs,
    });
  }

  /**
   * Advance the active broadcast frame by one step and return the newly active binary frame,
   * ensuring tick #1 immediately advances past initial frame #0 and stays synchronized with
   * /api/entities/:layer/:id metadata lookups.
   */
  public advanceFrameBinary(layer: TelemetryLayer, overrideTimestampMs?: number): Uint8Array {
    const bucket = this.getActiveBucket(layer);
    if (bucket.length === 0) {
      return encodeFrameToUint8({
        version: 1,
        layer,
        timestampMs: overrideTimestampMs ?? this.now(),
        entities: [],
      });
    }
    const nextIdx = (this.currentIndex[layer] + 1) % bucket.length;
    this.currentIndex[layer] = nextIdx;
    this.iterCursor[layer] = (nextIdx + 1) % bucket.length;
    const stored = bucket[nextIdx]!;
    this.syncLatestFromStoredFrame(layer, stored, overrideTimestampMs);

    if (overrideTimestampMs === undefined) {
      return new Uint8Array(stored.binary);
    }
    const decoded = decodeTelemetryFrame(stored.binary);
    return encodeFrameToUint8({
      ...decoded,
      timestampMs: overrideTimestampMs,
    });
  }

  /**
   * Iterator-style playback stepping from frame 0 through N-1 and wrapping cleanly.
   * Preserves exact entity counts and coordinates deterministically.
   */
  public nextFrameBinary(layer: TelemetryLayer, overrideTimestampMs?: number): Uint8Array {
    const bucket = this.getActiveBucket(layer);
    if (bucket.length === 0) {
      return encodeFrameToUint8({
        version: 1,
        layer,
        timestampMs: overrideTimestampMs ?? this.now(),
        entities: [],
      });
    }
    const index = this.iterCursor[layer] % bucket.length;
    const stored = bucket[index]!;
    this.currentIndex[layer] = index;
    this.iterCursor[layer] = (index + 1) % bucket.length;
    this.syncLatestFromStoredFrame(layer, stored, overrideTimestampMs);

    if (overrideTimestampMs === undefined) {
      return new Uint8Array(stored.binary);
    }
    const decoded = decodeTelemetryFrame(stored.binary);
    return encodeFrameToUint8({
      ...decoded,
      timestampMs: overrideTimestampMs,
    });
  }

  public getCurrentEntityCount(layer: TelemetryLayer): number {
    const bucket = this.getActiveBucket(layer);
    if (bucket.length === 0) return 0;
    return bucket[this.currentIndex[layer] % bucket.length]!.entityCount;
  }

  public getEntityMetadata(layer: TelemetryLayer, entityId: number): EntityMetadataResponse | undefined {
    const live = this.latestPlayedEntities[layer].get(entityId);
    if (live) {
      return { ...live, id: live.entityId };
    }
    const fallback = this.getActiveMetadataSource(layer).get(entityId);
    if (fallback) {
      return { ...fallback, id: fallback.entityId };
    }
    return undefined;
  }

  public getAllEntityIds(layer: TelemetryLayer): number[] {
    return Array.from(this.latestPlayedEntities[layer].keys());
  }

  public getAllEntityMetadata(layer: TelemetryLayer): EntityMetadata[] {
    return Array.from(this.latestPlayedEntities[layer].values());
  }

  public getStatus(): ReplayStatusResponse {
    const flights = this.getActiveBucket('flights');
    const ships = this.getActiveBucket('ships');
    const all = [...flights, ...ships];
    let minTs = Number.POSITIVE_INFINITY;
    let maxTs = Number.NEGATIVE_INFINITY;
    for (const frame of all) {
      if (frame.timestampMs < minTs) minTs = frame.timestampMs;
      if (frame.timestampMs > maxTs) maxTs = frame.timestampMs;
    }
    const durationSec =
      all.length > 1 && Number.isFinite(minTs) && Number.isFinite(maxTs)
        ? Math.max(0, Math.round((maxTs - minTs) / 1000))
        : 0;

    return {
      mode: this.mode,
      recording: this.recording,
      frameCount: all.length,
      durationSec,
    };
  }

  /**
   * Persist recorded binary frames (or active replay frames when no recording exists)
   * to disk in Meridian's framed binary container format.
   */
  public saveToFile(filePath: string): number {
    const frames = this.hasRecordedFrames()
      ? [...this.recordedFrames.flights, ...this.recordedFrames.ships].sort(
          (a, b) => a.timestampMs - b.timestampMs,
        )
      : [...this.bundledFrames.flights, ...this.bundledFrames.ships].sort(
          (a, b) => a.timestampMs - b.timestampMs,
        );

    let totalBytes = REPLAY_FILE_HEADER_BYTES;
    for (const frame of frames) {
      totalBytes += 4 + frame.binary.byteLength;
    }

    const out = new ArrayBuffer(totalBytes);
    const view = new DataView(out);
    const bytes = new Uint8Array(out);

    view.setUint32(0, REPLAY_FILE_MAGIC, true);
    view.setUint32(4, REPLAY_FILE_VERSION, true);
    view.setUint32(8, frames.length, true);

    let offset = REPLAY_FILE_HEADER_BYTES;
    for (const frame of frames) {
      view.setUint32(offset, frame.binary.byteLength, true);
      offset += 4;
      bytes.set(frame.binary, offset);
      offset += frame.binary.byteLength;
    }

    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, bytes);
    return frames.length;
  }

  /**
   * Load a persisted Meridian replay binary container from disk into the recorded
   * replay buffer, validating every embedded TelemetryFrame.
   */
  public loadFromFile(filePath: string): number {
    if (!existsSync(filePath)) {
      throw new Error(`Replay file does not exist: ${filePath}`);
    }
    const raw = readFileSync(filePath);
    if (raw.byteLength < REPLAY_FILE_HEADER_BYTES) {
      throw new Error(`Replay file too short: ${raw.byteLength} bytes`);
    }

    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== REPLAY_FILE_MAGIC) {
      throw new Error(`Invalid replay file magic: 0x${magic.toString(16)}`);
    }
    const version = view.getUint32(4, true);
    if (version !== REPLAY_FILE_VERSION) {
      throw new Error(`Unsupported replay file version: ${version}`);
    }
    const frameCount = view.getUint32(8, true);

    const parsedBuffers: Uint8Array[] = [];
    let offset = REPLAY_FILE_HEADER_BYTES;
    for (let i = 0; i < frameCount; i++) {
      if (offset + 4 > raw.byteLength) {
        throw new Error(`Truncated replay frame header at index ${i}`);
      }
      const len = view.getUint32(offset, true);
      offset += 4;
      if (offset + len > raw.byteLength) {
        throw new Error(`Truncated replay frame payload at index ${i}`);
      }
      const slice = new Uint8Array(raw.buffer, raw.byteOffset + offset, len);
      // Validate each embedded binary telemetry frame before mutating state
      decodeTelemetryFrame(slice);
      parsedBuffers.push(toUint8Array(slice));
      offset += len;
    }

    if (offset !== raw.byteLength) {
      throw new Error(`Unexpected trailing bytes in replay file: ${raw.byteLength - offset}`);
    }

    this.recordedFrames.flights = [];
    this.recordedFrames.ships = [];
    this.recordedMetadata.flights.clear();
    this.recordedMetadata.ships.clear();
    this.currentIndex.flights = 0;
    this.currentIndex.ships = 0;
    this.iterCursor.flights = 0;
    this.iterCursor.ships = 0;

    for (const buf of parsedBuffers) {
      this.recordFrame(buf);
    }

    return parsedBuffers.length;
  }
}
