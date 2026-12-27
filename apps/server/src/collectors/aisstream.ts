import {
  MAX_UINT32,
  normalizeDegrees360,
  type DataSourceOrigin,
  type EntityMetadata,
} from '@meridian/shared';
import type { EntityCache } from '../cache/entityCache.js';
import type {
  ClientWebSocketFactory,
  ClientWebSocketLike,
  CollectorStatus,
  TelemetryCollector,
} from './types.js';

export const DEFAULT_AISSTREAM_WS_URL = 'wss://stream.aisstream.io/v0/stream';
export const DEFAULT_AIS_MIN_RECONNECT_MS = 10_000;
const KNOTS_TO_MPS = 0.514444;

export interface AisSnapshot {
  entities: EntityMetadata[];
  source: DataSourceOrigin;
  updatedAt: string | null;
}

export interface AisStreamCollectorOptions {
  cache: EntityCache<EntityMetadata>;
  apiKey?: string;
  url?: string;
  enableUpstream?: boolean;
  minReconnectIntervalMs?: number;
  webSocketFactory?: ClientWebSocketFactory;
  now?: () => number;
}

export function parseAisStreamMessage(raw: unknown, nowMs: number): EntityMetadata | null {
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      return null;
    }
  } else if (raw instanceof Uint8Array || Buffer.isBuffer(raw)) {
    try {
      payload = JSON.parse(Buffer.from(raw).toString('utf8'));
    } catch {
      return null;
    }
  }

  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as {
    MessageType?: string;
    MetaData?: {
      MMSI?: number;
      ShipName?: string;
      latitude?: number;
      longitude?: number;
    };
    Message?: {
      PositionReport?: {
        UserID?: number;
        Latitude?: number;
        Longitude?: number;
        Sog?: number;
        Cog?: number;
        TrueHeading?: number;
      };
      ShipStaticData?: {
        UserID?: number;
        Name?: string;
        CallSign?: string;
        Type?: number;
      };
    };
  };

  const posReport = obj.Message?.PositionReport;
  const staticData = obj.Message?.ShipStaticData;
  const meta = obj.MetaData;

  const rawMmsi = posReport?.UserID ?? staticData?.UserID ?? meta?.MMSI;
  if (typeof rawMmsi !== 'number' || !Number.isInteger(rawMmsi) || rawMmsi <= 0 || rawMmsi > MAX_UINT32) {
    return null;
  }

  const lat = posReport?.Latitude ?? meta?.latitude;
  const lon = posReport?.Longitude ?? meta?.longitude;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;

  const rawHeading =
    typeof posReport?.TrueHeading === 'number' &&
    posReport.TrueHeading >= 0 &&
    posReport.TrueHeading < 360
      ? posReport.TrueHeading
      : typeof posReport?.Cog === 'number' && Number.isFinite(posReport.Cog)
        ? posReport.Cog
        : 0;
  const heading = normalizeDegrees360(rawHeading);

  const sogKnots = typeof posReport?.Sog === 'number' && Number.isFinite(posReport.Sog) && posReport.Sog >= 0
    ? posReport.Sog
    : 0;
  const speed = Math.round(sogKnots * KNOTS_TO_MPS * 100) / 100;

  const rawName = (staticData?.Name ?? meta?.ShipName ?? '').trim();
  const rawCallsign = (staticData?.CallSign ?? '').trim();
  const callsign = rawCallsign.length > 0 ? rawCallsign : `MMSI-${rawMmsi}`;
  const name = rawName.length > 0 ? rawName : undefined;

  return {
    id: rawMmsi,
    entityId: rawMmsi,
    layer: 'ships',
    callsign,
    name,
    category: staticData?.Type !== undefined ? `AIS Type ${staticData.Type}` : 'Vessel',
    lat,
    lon,
    alt: 0,
    heading,
    speed,
    lastSeenMs: nowMs,
  };
}

export class AisStreamCollector implements TelemetryCollector<AisSnapshot> {
  public readonly name = 'aisstream';
  public readonly minIntervalMs: number;

  private readonly cache: EntityCache<EntityMetadata>;
  private readonly apiKey?: string;
  private readonly url: string;
  private enableUpstream: boolean;
  private readonly webSocketFactory: ClientWebSocketFactory | null;
  private readonly now: () => number;

  private socket: ClientWebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private source: DataSourceOrigin = 'fallback';
  private updatedAt: string | null = null;
  private lastAttemptMs: number | null = null;
  private stopped = true;

  constructor(options: AisStreamCollectorOptions) {
    this.cache = options.cache;
    this.apiKey = options.apiKey?.trim() || undefined;
    this.url = options.url ?? DEFAULT_AISSTREAM_WS_URL;
    this.enableUpstream = options.enableUpstream ?? false;
    this.minIntervalMs = Math.max(1000, options.minReconnectIntervalMs ?? DEFAULT_AIS_MIN_RECONNECT_MS);
    this.now = options.now ?? (() => Date.now());
    this.webSocketFactory =
      options.webSocketFactory ??
      (typeof globalThis.WebSocket === 'function'
        ? (wsUrl: string) => new globalThis.WebSocket(wsUrl) as unknown as ClientWebSocketLike
        : null);
  }

  public getStatus(): CollectorStatus {
    return {
      name: this.name,
      source: this.source,
      updatedAt: this.updatedAt,
      lastAttemptMs: this.lastAttemptMs,
      minIntervalMs: this.minIntervalMs,
    };
  }

  public getSnapshot(): AisSnapshot {
    return {
      entities: this.cache.values(this.now()),
      source: this.source,
      updatedAt: this.updatedAt,
    };
  }

  public setUpstreamEnabled(enabled: boolean): void {
    this.enableUpstream = enabled;
    if (!enabled) {
      this.stop();
    }
  }

  public start(): void {
    if (!this.enableUpstream || !this.apiKey || !this.webSocketFactory) {
      return;
    }
    this.stopped = false;
    this.connect();
  }

  private connect(): void {
    if (this.stopped || !this.apiKey || !this.webSocketFactory || this.socket) return;

    const nowMs = this.now();
    if (this.lastAttemptMs !== null && nowMs - this.lastAttemptMs < this.minIntervalMs) {
      const remainingMs = Math.max(10, this.minIntervalMs - (nowMs - this.lastAttemptMs));
      if (!this.stopped && this.reconnectTimer === null) {
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, remainingMs);
        if (typeof this.reconnectTimer.unref === 'function') {
          this.reconnectTimer.unref();
        }
      }
      return;
    }
    this.lastAttemptMs = nowMs;

    try {
      const ws = this.webSocketFactory(this.url);
      this.socket = ws;

      ws.onopen = () => {
        if (this.stopped) {
          ws.close();
          return;
        }
        ws.send(
          JSON.stringify({
            APIKey: this.apiKey,
            BoundingBoxes: [[[-90, -180], [90, 180]]],
            FilterMessageTypes: ['PositionReport', 'ShipStaticData'],
          }),
        );
      };

      ws.onmessage = (event) => {
        const msgNow = this.now();
        const parsed = parseAisStreamMessage(event.data, msgNow);
        if (!parsed) return;
        this.cache.upsert(parsed.entityId, parsed, msgNow);
        this.source = 'live';
        this.updatedAt = new Date(msgNow).toISOString();
      };

      ws.onerror = () => {
        this.source = this.cache.activeCount(this.now()) > 0 ? 'cache' : 'fallback';
      };

      ws.onclose = () => {
        this.socket = null;
        this.source = this.cache.activeCount(this.now()) > 0 ? 'cache' : 'fallback';
        if (!this.stopped && this.reconnectTimer === null) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, this.minIntervalMs);
          if (typeof this.reconnectTimer.unref === 'function') {
            this.reconnectTimer.unref();
          }
        }
      };
    } catch {
      this.socket = null;
      this.source = this.cache.activeCount(this.now()) > 0 ? 'cache' : 'fallback';
    }
  }

  public async refresh(): Promise<AisSnapshot> {
    if (this.enableUpstream && this.apiKey && !this.socket && !this.stopped) {
      this.connect();
    }
    return this.getSnapshot();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore close error on teardown
      }
    }
  }
}
