import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  DEFAULT_HISTORY_MAX_DRIFT_MS,
  DEFAULT_REPLAY_MAX_DURATION_MS,
  decodeTelemetryFrame,
  encodeTelemetryFrame,
  type EntityIndexEntry,
  type EntityMetadata,
  type EntityMetadataResponse,
  type EntityTrackPoint,
  type HistoryLayerSnapshot,
  type HistoryStatusResponse,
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
const MAX_TRACK_POINTS_PER_ENTITY = 240;

function roundCoord(value: number): number {
  return Math.round(value * 100_000) / 100_000;
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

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
  private playbackSource: 'auto' | 'bundled' = 'auto';

  private readonly bundledFrames: Record<TelemetryLayer, StoredReplayFrame[]>;
  private readonly bundledMetadata: Record<TelemetryLayer, Map<number, EntityMetadata>>;
  private readonly bundledTracks: Record<TelemetryLayer, Map<number, EntityTrackPoint[]>>;

  private readonly recordedFrames: Record<TelemetryLayer, StoredReplayFrame[]> = {
    flights: [],
    ships: [],
  };
  private readonly recordedMetadata: Record<TelemetryLayer, Map<number, EntityMetadata>> = {
    flights: new Map(),
    ships: new Map(),
  };
  private readonly recordedTracks: Record<TelemetryLayer, Map<number, EntityTrackPoint[]>> = {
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
    this.bundledTracks = {
      flights: new Map(),
      ships: new Map(),
    };
    for (const frame of bundled.flightFrames) {
      this.appendTrackPoints(this.bundledTracks.flights, frame);
    }
    for (const frame of bundled.shipFrames) {
      this.appendTrackPoints(this.bundledTracks.ships, frame);
    }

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

  /**
   * Control whether replay playback prefers recorded frames ('auto') or explicitly
   * serves deterministic bundled demo fixtures ('bundled') while preserving recorded history
   * for point-in-time historical queries.
   */
  public setPlaybackSource(source: 'auto' | 'bundled'): void {
    this.playbackSource = source;
    const nowMs = this.now();
    const fBucket = this.getActiveBucket('flights');
    const sBucket = this.getActiveBucket('ships');
    this.syncLatestFromStoredFrame(
      'flights',
      fBucket[this.currentIndex.flights % Math.max(1, fBucket.length)],
      nowMs,
    );
    this.syncLatestFromStoredFrame(
      'ships',
      sBucket[this.currentIndex.ships % Math.max(1, sBucket.length)],
      nowMs,
    );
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
    const prevLatest = bucket[bucket.length - 1];
    if (prevLatest && prevLatest.timestampMs === stored.timestampMs) {
      bucket[bucket.length - 1] = stored;
    } else {
      bucket.push(stored);
    }

    // Prune rolling window to maxDurationMs (default 5 minutes; 6 hours in server live archive)
    const newestTs = stored.timestampMs;
    let prunedAny = false;
    while (bucket.length > 1 && newestTs - bucket[0]!.timestampMs > this.maxDurationMs) {
      bucket.shift();
      prunedAny = true;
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
        verticalRateMs: prev?.verticalRateMs,
        baroAltitudeM: prev?.baroAltitudeM,
        geoAltitudeM: prev?.geoAltitudeM,
        squawk: prev?.squawk,
        onGround: prev?.onGround,
        aircraftType: prev?.aircraftType,
        aircraftModel: prev?.aircraftModel,
        registration: prev?.registration,
        airline: prev?.airline,
        airlineIcao: prev?.airlineIcao,
        airlineIata: prev?.airlineIata,
        flightNumber: prev?.flightNumber,
        routeOrigin: prev?.routeOrigin,
        routeDestination: prev?.routeDestination,
        flightSchedule: prev?.flightSchedule,
        destination: prev?.destination,
        draughtM: prev?.draughtM,
        lengthM: prev?.lengthM,
        beamM: prev?.beamM,
        navStatus: prev?.navStatus,
        lat: entity.lat,
        lon: entity.lon,
        alt: entity.alt,
        heading: entity.heading,
        speed: entity.speed,
        lastSeenMs: decoded.timestampMs,
      });
    }

    // Incrementally index per-entity tracks for O(1) GET /api/entities/:layer/:id/track lookups
    const trackMap = this.recordedTracks[decoded.layer];
    this.appendTrackPoints(trackMap, decoded);

    // Prune expired recordedMetadata & recordedTracks entries once frames roll off the window to bound memory
    if (prunedAny || metaMap.size > 50_000 || trackMap.size > 50_000) {
      const cutoffTs = newestTs - this.maxDurationMs;
      for (const [id, entry] of metaMap) {
        if (entry.lastSeenMs < cutoffTs) {
          metaMap.delete(id);
        }
      }
      for (const [id, pts] of trackMap) {
        let firstValid = 0;
        while (firstValid < pts.length && pts[firstValid]!.timestampMs < cutoffTs) {
          firstValid += 1;
        }
        if (firstValid >= pts.length) {
          trackMap.delete(id);
        } else if (firstValid > 0) {
          pts.splice(0, firstValid);
        }
      }
    }

    if (bucket.length === 1) {
      this.currentIndex[decoded.layer] = 0;
      this.iterCursor[decoded.layer] = 0;
      this.syncLatestFromStoredFrame(decoded.layer, stored);
    }

    return stored;
  }

  private appendTrackPoints(
    trackMap: Map<number, EntityTrackPoint[]>,
    frame: TelemetryFrame,
  ): void {
    const ts = frame.timestampMs;
    for (const entity of frame.entities) {
      let pts = trackMap.get(entity.entityId);
      if (!pts) {
        pts = [];
        trackMap.set(entity.entityId, pts);
      }
      const last = pts[pts.length - 1];
      if (last && last.timestampMs >= ts) continue;
      pts.push({
        timestampMs: ts,
        lat: roundCoord(entity.lat),
        lon: roundCoord(entity.lon),
        alt: roundTenth(entity.alt),
        heading: roundTenth(entity.heading),
        speed: roundTenth(entity.speed),
      });
      if (pts.length > MAX_TRACK_POINTS_PER_ENTITY) {
        // Lossless-endpoint 2:1 thinning keeps full chronological window in bounded O(1) memory
        const compacted: EntityTrackPoint[] = [];
        for (let i = 0; i < pts.length - 1; i += 2) {
          compacted.push(pts[i]!);
        }
        compacted.push(pts[pts.length - 1]!);
        trackMap.set(entity.entityId, compacted);
      }
    }
  }

  public clearRecordedFrames(): void {
    this.recordedFrames.flights = [];
    this.recordedFrames.ships = [];
    this.recordedMetadata.flights.clear();
    this.recordedMetadata.ships.clear();
    this.recordedTracks.flights.clear();
    this.recordedTracks.ships.clear();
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
    if (this.playbackSource === 'bundled') {
      return this.bundledFrames[layer];
    }
    return this.recordedFrames[layer].length > 0
      ? this.recordedFrames[layer]
      : this.bundledFrames[layer];
  }

  private getActiveMetadataSource(layer: TelemetryLayer): Map<number, EntityMetadata> {
    if (this.playbackSource === 'bundled') {
      return this.bundledMetadata[layer];
    }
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
        verticalRateMs: base?.verticalRateMs,
        baroAltitudeM: base?.baroAltitudeM,
        geoAltitudeM: base?.geoAltitudeM,
        squawk: base?.squawk,
        onGround: base?.onGround,
        aircraftType: base?.aircraftType,
        aircraftModel: base?.aircraftModel,
        registration: base?.registration,
        airline: base?.airline,
        airlineIcao: base?.airlineIcao,
        airlineIata: base?.airlineIata,
        flightNumber: base?.flightNumber,
        routeOrigin: base?.routeOrigin,
        routeDestination: base?.routeDestination,
        flightSchedule: base?.flightSchedule,
        destination: base?.destination,
        draughtM: base?.draughtM,
        lengthM: base?.lengthM,
        beamM: base?.beamM,
        navStatus: base?.navStatus,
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

  public getRecordedEntityMetadata(
    layer: TelemetryLayer,
    entityId: number,
  ): EntityMetadataResponse | undefined {
    const rec = this.recordedMetadata[layer].get(entityId);
    if (!rec) return undefined;
    return { ...rec, id: rec.entityId };
  }

  /**
   * Retrieve chronological trajectory breadcrumbs for an entity in O(1) time from
   * incrementally maintained per-entity track indices, capped to `maxPoints`.
   */
  public getEntityTrack(
    layer: TelemetryLayer,
    entityId: number,
    options?: { source?: 'recorded' | 'active'; maxPoints?: number },
  ): { source: 'recorded' | 'replay'; points: EntityTrackPoint[] } {
    const useRecordedOnly = options?.source === 'recorded';
    const useRecorded =
      useRecordedOnly ||
      (this.playbackSource !== 'bundled' && this.recordedFrames[layer].length > 0);
    const source: 'recorded' | 'replay' =
      useRecorded && this.recordedFrames[layer].length > 0 ? 'recorded' : 'replay';
    const trackMap = useRecorded ? this.recordedTracks[layer] : this.bundledTracks[layer];
    const maxPoints = Math.max(2, Math.min(300, options?.maxPoints ?? 120));

    const points = trackMap.get(entityId);
    if (!points || points.length === 0) {
      return { source, points: [] };
    }

    // In bundled replay loop mode, emit ONLY elapsed frames up to the current active playback
    // cursor so /track never returns future positions ahead of the aircraft/vessel.
    let slice = points;
    if (source === 'replay') {
      const bucketLen = Math.max(1, this.bundledFrames[layer].length);
      const activeIdx = this.currentIndex[layer] % bucketLen;
      slice = points.slice(0, Math.min(points.length, activeIdx + 1));
    }

    if (slice.length <= maxPoints) {
      return { source, points: slice.map((p) => ({ ...p })) };
    }

    const sampled: EntityTrackPoint[] = [];
    for (let i = 0; i < maxPoints; i++) {
      const idx = Math.round((i * (slice.length - 1)) / (maxPoints - 1));
      sampled.push({ ...slice[idx]! });
    }
    return { source, points: sampled };
  }

  /**
   * Inspect ONLY real recorded historical frames (never synthetic bundled demo fixtures).
   */
  public getHistoryStatus(): HistoryStatusResponse {
    const flights = this.recordedFrames.flights;
    const ships = this.recordedFrames.ships;
    const hasRecordedHistory = flights.length > 0 || ships.length > 0;

    let earliestMs: number | null = null;
    let latestMs: number | null = null;
    const uniqueTs = new Set<number>();

    for (const f of flights) {
      if (earliestMs === null || f.timestampMs < earliestMs) earliestMs = f.timestampMs;
      if (latestMs === null || f.timestampMs > latestMs) latestMs = f.timestampMs;
      uniqueTs.add(f.timestampMs);
    }
    for (const s of ships) {
      if (earliestMs === null || s.timestampMs < earliestMs) earliestMs = s.timestampMs;
      if (latestMs === null || s.timestampMs > latestMs) latestMs = s.timestampMs;
      uniqueTs.add(s.timestampMs);
    }

    const sortedTs = Array.from(uniqueTs).sort((a, b) => a - b);
    let recordedTimestamps = sortedTs;
    const maxTicks = 200;
    if (sortedTs.length > maxTicks) {
      const sampled: number[] = [];
      for (let i = 0; i < maxTicks; i++) {
        const idx = Math.round((i * (sortedTs.length - 1)) / (maxTicks - 1));
        sampled.push(sortedTs[idx]!);
      }
      recordedTimestamps = sampled;
    }

    return {
      hasRecordedHistory,
      recording: this.recording,
      earliestMs,
      latestMs,
      flightFrameCount: flights.length,
      shipFrameCount: ships.length,
      maxRetentionSec: Math.round(this.maxDurationMs / 1000),
      recordedTimestamps,
    };
  }

  /**
   * Look up the nearest real recorded frame for `layer` within `maxDriftMs` of `targetMs`.
   * Never substitutes bundled synthetic demo fixtures.
   */
  public getHistoricalLayerSnapshot(
    layer: TelemetryLayer,
    targetMs: number,
    maxDriftMs: number = DEFAULT_HISTORY_MAX_DRIFT_MS,
    options?: { includeIndex?: boolean },
  ): HistoryLayerSnapshot {
    const bucket = this.recordedFrames[layer];
    if (bucket.length === 0 || !Number.isFinite(targetMs)) {
      return {
        available: false,
        snapshotMs: null,
        driftMs: null,
        entities: [],
        index: [],
      };
    }

    // Binary search for closest timestamp in chronological bucket
    let lo = 0;
    let hi = bucket.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (bucket[mid]!.timestampMs < targetMs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    let best = bucket[lo]!;
    if (lo > 0) {
      const prev = bucket[lo - 1]!;
      if (Math.abs(prev.timestampMs - targetMs) <= Math.abs(best.timestampMs - targetMs)) {
        best = prev;
      }
    }

    const driftMs = best.timestampMs - targetMs;
    if (Math.abs(driftMs) > maxDriftMs) {
      return {
        available: false,
        snapshotMs: null,
        driftMs: null,
        entities: [],
        index: [],
      };
    }

    const decoded = decodeTelemetryFrame(best.binary);
    const roundedEntities = decoded.entities.map((e) => ({
      entityId: e.entityId,
      lat: roundCoord(e.lat),
      lon: roundCoord(e.lon),
      alt: roundTenth(e.alt),
      heading: roundTenth(e.heading),
      speed: roundTenth(e.speed),
    }));
    const includeIndex = options?.includeIndex ?? true;
    const metaMap = this.recordedMetadata[layer];
    const index: EntityIndexEntry[] = includeIndex
      ? roundedEntities.map((entity) => {
          const meta = metaMap.get(entity.entityId);
          return {
            entityId: entity.entityId,
            callsign:
              meta?.callsign ??
              (layer === 'flights'
                ? `ICAO-${entity.entityId.toString(16).toUpperCase()}`
                : `MMSI-${entity.entityId}`),
            name: meta?.name,
          };
        })
      : [];

    return {
      available: true,
      snapshotMs: best.timestampMs,
      driftMs,
      entities: roundedEntities,
      index,
    };
  }

  /**
   * Persist recorded entity callsigns/names/countries sidecar JSON alongside `.mrrp` archive.
   */
  public saveMetadataToFile(filePath: string): number {
    const payload = {
      flights: Array.from(this.recordedMetadata.flights.values()),
      ships: Array.from(this.recordedMetadata.ships.values()),
    };
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(payload), 'utf8');
    return payload.flights.length + payload.ships.length;
  }

  public loadMetadataFromFile(filePath: string): number {
    if (!existsSync(filePath)) return 0;
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as {
      flights?: unknown;
      ships?: unknown;
    };
    let loaded = 0;
    for (const layer of ['flights', 'ships'] as const) {
      const entries = raw?.[layer];
      if (!Array.isArray(entries)) continue;
      const target = this.recordedMetadata[layer];
      for (const item of entries) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as EntityMetadata).entityId === 'number'
        ) {
          const meta = item as EntityMetadata;
          target.set(meta.entityId, { ...meta, id: meta.entityId, layer });
          loaded += 1;
        }
      }
    }
    return loaded;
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
    this.recordedTracks.flights.clear();
    this.recordedTracks.ships.clear();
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
