import {
  MAX_UINT32,
  lookupAirlineByCallsign,
  normalizeDegrees360,
  type DataSourceOrigin,
  type EntityMetadata,
} from '@meridian/shared';
import type { EntityCache } from '../cache/entityCache.js';
import type { CollectorStatus, FetchLike, TelemetryCollector } from './types.js';

export const DEFAULT_OPENSKY_URL = 'https://opensky-network.org/api/states/all';
export const DEFAULT_OPENSKY_MIN_INTERVAL_MS = 10_000; // 10 seconds

export interface BoundingBox {
  lamin: number;
  lomin: number;
  lamax: number;
  lomax: number;
}

export interface OpenSkySnapshot {
  entities: EntityMetadata[];
  source: DataSourceOrigin;
  updatedAt: string | null;
}

export interface OpenSkyCollectorOptions {
  cache: EntityCache<EntityMetadata>;
  url?: string;
  minIntervalMs?: number;
  enableUpstream?: boolean;
  username?: string;
  password?: string;
  bbox?: BoundingBox | null;
  fetchFn?: FetchLike;
  now?: () => number;
}

export function parseOpenSkyStates(payload: unknown, nowMs: number): EntityMetadata[] {
  if (!payload || typeof payload !== 'object') return [];
  const rawStates = (payload as { states?: unknown }).states;
  if (!Array.isArray(rawStates)) return [];

  const results: EntityMetadata[] = [];
  for (const row of rawStates) {
    if (!Array.isArray(row) || row.length < 11) continue;
    const icaoHex = typeof row[0] === 'string' ? row[0].trim() : '';
    if (!/^[0-9a-fA-F]{1,8}$/.test(icaoHex)) continue;

    const entityId = Number.parseInt(icaoHex, 16);
    if (!Number.isInteger(entityId) || entityId < 0 || entityId > MAX_UINT32) continue;

    const lon = typeof row[5] === 'number' ? row[5] : Number.NaN;
    const lat = typeof row[6] === 'number' ? row[6] : Number.NaN;
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) continue;
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) continue;

    const baroAltitudeM =
      typeof row[7] === 'number' && Number.isFinite(row[7]) ? Math.max(0, row[7]) : undefined;
    const geoAltitudeM =
      typeof row[13] === 'number' && Number.isFinite(row[13]) ? Math.max(0, row[13]) : undefined;
    const alt = baroAltitudeM ?? geoAltitudeM ?? 0;

    const onGround = typeof row[8] === 'boolean' ? row[8] : undefined;
    const verticalRateMs =
      typeof row[11] === 'number' && Number.isFinite(row[11]) ? row[11] : undefined;
    const squawk =
      typeof row[14] === 'string' && row[14].trim().length > 0 ? row[14].trim() : undefined;

    const rawSpeed = typeof row[9] === 'number' ? row[9] : 0;
    const speed = Number.isFinite(rawSpeed) && rawSpeed >= 0 ? rawSpeed : 0;

    const rawHeading = typeof row[10] === 'number' ? row[10] : 0;
    const heading = Number.isFinite(rawHeading) ? normalizeDegrees360(rawHeading) : 0;

    const callsignRaw = typeof row[1] === 'string' ? row[1].trim() : '';
    const callsign = callsignRaw.length > 0 ? callsignRaw : icaoHex.toUpperCase();
    const airlineMatch = lookupAirlineByCallsign(callsign);
    const originCountry = typeof row[2] === 'string' && row[2].trim().length > 0 ? row[2].trim() : 'Unknown';
    const lastContactSec = typeof row[4] === 'number' && Number.isFinite(row[4]) ? row[4] : null;
    const lastSeenMs = lastContactSec !== null ? Math.round(lastContactSec * 1000) : nowMs;

    results.push({
      id: entityId,
      entityId,
      layer: 'flights',
      callsign,
      name: callsign,
      originCountry,
      category: 'Aircraft',
      airline: airlineMatch?.ref.en,
      airlineIcao: airlineMatch?.ref.icao,
      airlineIata: airlineMatch?.ref.iata,
      flightNumber: airlineMatch?.flightNumber,
      baroAltitudeM,
      geoAltitudeM,
      verticalRateMs,
      squawk,
      onGround,
      lat,
      lon,
      alt,
      heading,
      speed,
      lastSeenMs,
    });
  }

  return results;
}

export class OpenSkyCollector implements TelemetryCollector<OpenSkySnapshot> {
  public readonly name = 'opensky';
  public readonly minIntervalMs: number;

  private readonly cache: EntityCache<EntityMetadata>;
  private readonly url: string;
  private enableUpstream: boolean;
  private readonly username?: string;
  private readonly password?: string;
  private readonly bbox?: BoundingBox | null;
  private readonly fetchFn: FetchLike | null;
  private readonly now: () => number;

  private source: DataSourceOrigin = 'fallback';
  private updatedAt: string | null = null;
  private lastUpstreamAttemptMs: number | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: OpenSkyCollectorOptions) {
    this.cache = options.cache;
    this.url = options.url ?? DEFAULT_OPENSKY_URL;
    this.minIntervalMs = Math.max(1000, options.minIntervalMs ?? DEFAULT_OPENSKY_MIN_INTERVAL_MS);
    this.enableUpstream = options.enableUpstream ?? false;
    this.username = options.username;
    this.password = options.password;
    this.bbox = options.bbox ?? null;
    this.now = options.now ?? (() => Date.now());
    this.fetchFn =
      options.fetchFn ?? (typeof globalThis.fetch === 'function' ? (globalThis.fetch as unknown as FetchLike) : null);
  }

  private buildRequestUrl(): string {
    if (!this.bbox) return this.url;
    const params = new URLSearchParams({
      lamin: String(this.bbox.lamin),
      lomin: String(this.bbox.lomin),
      lamax: String(this.bbox.lamax),
      lomax: String(this.bbox.lomax),
    });
    const sep = this.url.includes('?') ? '&' : '?';
    return `${this.url}${sep}${params.toString()}`;
  }

  public getStatus(): CollectorStatus {
    return {
      name: this.name,
      source: this.source,
      updatedAt: this.updatedAt,
      lastAttemptMs: this.lastUpstreamAttemptMs,
      minIntervalMs: this.minIntervalMs,
    };
  }

  public getSnapshot(): OpenSkySnapshot {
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

  public async refresh(force = false): Promise<OpenSkySnapshot> {
    if (!this.enableUpstream || !this.fetchFn) {
      return this.getSnapshot();
    }

    const nowMs = this.now();
    // Enforce minimum polling interval to protect OpenSky quota from burst calls
    if (
      !force &&
      this.lastUpstreamAttemptMs !== null &&
      nowMs - this.lastUpstreamAttemptMs < this.minIntervalMs
    ) {
      return this.getSnapshot();
    }

    this.lastUpstreamAttemptMs = nowMs;

    try {
      const headers: Record<string, string> = {};
      if (this.username && this.password) {
        const credentials = Buffer.from(`${this.username}:${this.password}`, 'utf8').toString('base64');
        headers.Authorization = `Basic ${credentials}`;
      }

      const response = await this.fetchFn(this.buildRequestUrl(), { headers });
      if (!response.ok) {
        throw new Error(`OpenSky HTTP ${response.status}`);
      }

      const payload = await response.json();
      const parsed = parseOpenSkyStates(payload, nowMs);
      for (const flight of parsed) {
        this.cache.upsert(flight.entityId, flight, nowMs);
      }
      this.source = 'live';
      this.updatedAt = new Date(nowMs).toISOString();
    } catch {
      this.source = this.cache.activeCount(nowMs) > 0 ? 'cache' : 'fallback';
    }

    return this.getSnapshot();
  }

  public start(intervalMs: number = this.minIntervalMs): void {
    this.stop();
    if (!this.enableUpstream) return;
    const safeInterval = Math.max(this.minIntervalMs, intervalMs);
    this.pollTimer = setInterval(() => {
      void this.refresh();
    }, safeInterval);
    if (typeof this.pollTimer.unref === 'function') {
      this.pollTimer.unref();
    }
  }

  public stop(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
