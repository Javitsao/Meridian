import {
  MAX_UINT32,
  type DataSourceOrigin,
  type EntityMetadata,
} from '@meridian/shared';
import type { EntityCache } from '../cache/entityCache.js';
import type { CollectorStatus, FetchLike, TelemetryCollector } from './types.js';

export const DEFAULT_OPENWATERS_API_URL = 'https://ais.openwaters.io/v1/vessels';
/** 4s interval -> max 15 area req/min, safely under Open Waters anonymous cap of 20 req/min. */
export const DEFAULT_OPENWATERS_MIN_INTERVAL_MS = 4_000;
export const DEFAULT_OPENWATERS_MAX_AGE = '30m';
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000;
const KNOTS_TO_MS = 0.514444;

export interface OpenWatersCorridor {
  readonly name: string;
  readonly latMin: number;
  readonly lonMin: number;
  readonly latMax: number;
  readonly lonMax: number;
}

/**
 * 12 major global maritime shipping corridors, each strictly <= 96 sq deg
 * so every query fits inside the free anonymous Open Waters 100 sq deg limit
 * with zero API key required.
 */
export const OPENWATERS_CORRIDORS: readonly OpenWatersCorridor[] = Object.freeze([
  { name: 'Taiwan Strait & East China Sea', latMin: 21, lonMin: 117, latMax: 27, lonMax: 126 },
  { name: 'Singapore & Malacca Strait', latMin: -1, lonMin: 100, latMax: 5, lonMax: 108 },
  { name: 'Tokyo Bay & Japan Pacific', latMin: 31, lonMin: 132, latMax: 38, lonMax: 142 },
  { name: 'English Channel & North Sea', latMin: 48, lonMin: -4, latMax: 54, lonMax: 6 },
  { name: 'Gibraltar & Western Med', latMin: 34, lonMin: -8, latMax: 42, lonMax: 4 },
  { name: 'Norwegian Sea & Oslo Fjord', latMin: 58, lonMin: 5, latMax: 63, lonMax: 15 },
  { name: 'Baltic Sea & Gulf of Finland', latMin: 58, lonMin: 18, latMax: 63, lonMax: 28 },
  { name: 'US East Coast', latMin: 36, lonMin: -78, latMax: 43, lonMax: -68 },
  { name: 'US West Coast', latMin: 31, lonMin: -126, latMax: 39, lonMax: -117 },
  { name: 'Gulf of Mexico', latMin: 24, lonMin: -96, latMax: 30, lonMax: -84 },
  { name: 'Suez & Eastern Med', latMin: 29, lonMin: 28, latMax: 37, lonMax: 37 },
  { name: 'Korea Strait & Busan', latMin: 32, lonMin: 125, latMax: 38, lonMax: 132 },
]);

export interface OpenWatersSnapshot {
  source: DataSourceOrigin;
  updatedAt: string | null;
  entities: EntityMetadata[];
}

export interface OpenWatersCollectorOptions {
  cache: EntityCache<EntityMetadata>;
  apiUrl?: string;
  /** Optional free personal API token (raises rate limits to 400 sq deg & 60 req/min). */
  apiKey?: string;
  minIntervalMs?: number;
  maxAge?: string;
  corridors?: readonly OpenWatersCorridor[];
  enableUpstream?: boolean;
  fetchFn?: FetchLike;
  now?: () => number;
}

const REGION_DISPLAY_NAMES = (() => {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      return new Intl.DisplayNames(['en'], { type: 'region' });
    }
  } catch {
    // Fallback below
  }
  return null;
})();

const FALLBACK_ISO2_NAMES: Readonly<Record<string, string>> = {
  TW: 'Taiwan',
  JP: 'Japan',
  SG: 'Singapore',
  US: 'United States',
  CN: 'China',
  GB: 'United Kingdom',
  KR: 'South Korea',
  DE: 'Germany',
  FR: 'France',
  HK: 'Hong Kong',
  AU: 'Australia',
  CA: 'Canada',
  PA: 'Panama',
  LR: 'Liberia',
  MH: 'Marshall Islands',
  NO: 'Norway',
  NL: 'Netherlands',
  IT: 'Italy',
  ES: 'Spain',
  IN: 'India',
  GR: 'Greece',
  DK: 'Denmark',
  SE: 'Sweden',
  FI: 'Finland',
  CY: 'Cyprus',
  MT: 'Malta',
  BS: 'Bahamas',
  AG: 'Antigua and Barbuda',
};

/**
 * Decode standard ITU-R M.1371 numeric AIS ship type codes into human-readable categories.
 */
export function decodeAisShipType(typeCode: unknown): string {
  if (typeof typeCode !== 'number' || !Number.isFinite(typeCode)) return 'Vessel';
  const code = Math.trunc(typeCode);
  if (code === 30) return 'Fishing';
  if (code === 31 || code === 32 || code === 52) return 'Tug';
  if (code === 35) return 'Military';
  if (code === 36 || code === 37) return 'Sailing';
  if (code >= 40 && code <= 49) return 'High-Speed Craft';
  if (code === 50) return 'Pilot';
  if (code === 51) return 'SAR';
  if (code === 55) return 'Law Enforcement';
  if (code >= 60 && code <= 69) return 'Passenger';
  if (code >= 70 && code <= 79) return 'Cargo';
  if (code >= 80 && code <= 89) return 'Tanker';
  return 'Vessel';
}

export function resolveFlagCountryName(iso2: unknown): string | undefined {
  if (typeof iso2 !== 'string') return undefined;
  const code = iso2.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return undefined;
  const fallback = FALLBACK_ISO2_NAMES[code];
  if (fallback) return fallback;
  try {
    const resolved = REGION_DISPLAY_NAMES?.of(code);
    if (resolved && resolved !== code) return resolved;
  } catch {
    // Ignore invalid region codes
  }
  return code;
}

interface RawOpenWatersFeature {
  geometry?: {
    type?: unknown;
    coordinates?: unknown;
  };
  properties?: {
    mmsi?: unknown;
    name?: unknown;
    callsign?: unknown;
    flag?: unknown;
    kind?: unknown;
    type?: unknown;
    sog?: unknown;
    cog?: unknown;
    heading?: unknown;
    nav_status?: unknown;
    destination?: unknown;
    draught?: unknown;
    length?: unknown;
    beam?: unknown;
    seen?: unknown;
  };
}

/**
 * Parse an Open Waters GeoJSON FeatureCollection (`/v1/vessels`) into Meridian EntityMetadata records.
 */
export function parseOpenWatersFeatureCollection(
  payload: unknown,
  nowMs: number,
): EntityMetadata[] {
  if (!payload || typeof payload !== 'object') return [];
  const features = (payload as { features?: unknown }).features;
  if (!Array.isArray(features)) return [];

  const results: EntityMetadata[] = [];
  for (const raw of features as RawOpenWatersFeature[]) {
    if (!raw || typeof raw !== 'object') continue;
    const coords = raw.geometry?.coordinates;
    const props = raw.properties;
    if (!Array.isArray(coords) || coords.length < 2 || !props) continue;

    // Exclude aids-to-navigation / base stations if accidentally returned
    if (typeof props.kind === 'string' && props.kind !== 'vessel') continue;

    const rawMmsi = props.mmsi;
    const mmsi =
      typeof rawMmsi === 'number'
        ? Math.trunc(rawMmsi)
        : typeof rawMmsi === 'string' && /^\d+$/.test(rawMmsi.trim())
          ? Number.parseInt(rawMmsi.trim(), 10)
          : Number.NaN;
    if (!Number.isInteger(mmsi) || mmsi <= 0 || mmsi > MAX_UINT32) continue;

    const lon = typeof coords[0] === 'number' ? coords[0] : Number.NaN;
    const lat = typeof coords[1] === 'number' ? coords[1] : Number.NaN;
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) continue;
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) continue;

    const sogKnots =
      typeof props.sog === 'number' && Number.isFinite(props.sog) && props.sog >= 0
        ? props.sog
        : 0;
    const speed = sogKnots * KNOTS_TO_MS;

    let heading = 0;
    if (
      typeof props.heading === 'number' &&
      Number.isFinite(props.heading) &&
      props.heading >= 0 &&
      props.heading < 360
    ) {
      heading = props.heading;
    } else if (typeof props.cog === 'number' && Number.isFinite(props.cog)) {
      heading = ((props.cog % 360) + 360) % 360;
    }

    const name =
      typeof props.name === 'string' && props.name.trim().length > 0
        ? props.name.trim()
        : undefined;
    const rawCallsign =
      typeof props.callsign === 'string' && props.callsign.trim().length > 0
        ? props.callsign.trim()
        : undefined;
    const callsign = rawCallsign ?? name ?? `MMSI-${mmsi}`;

    let lastSeenMs = nowMs;
    if (typeof props.seen === 'string') {
      const parsedTs = Date.parse(props.seen);
      if (Number.isFinite(parsedTs)) {
        lastSeenMs = parsedTs;
      }
    }

    const destination =
      typeof props.destination === 'string' && props.destination.trim().length > 0
        ? props.destination.trim()
        : undefined;
    const draughtM =
      typeof props.draught === 'number' && Number.isFinite(props.draught) && props.draught > 0
        ? props.draught
        : undefined;
    const lengthM =
      typeof props.length === 'number' && Number.isFinite(props.length) && props.length > 0
        ? props.length
        : undefined;
    const beamM =
      typeof props.beam === 'number' && Number.isFinite(props.beam) && props.beam > 0
        ? props.beam
        : undefined;
    const navStatus =
      typeof props.nav_status === 'string' && props.nav_status.trim().length > 0
        ? props.nav_status.trim()
        : undefined;

    results.push({
      id: mmsi,
      entityId: mmsi,
      layer: 'ships',
      callsign,
      name,
      originCountry: resolveFlagCountryName(props.flag),
      category: decodeAisShipType(props.type),
      destination,
      draughtM,
      lengthM,
      beamM,
      navStatus,
      lat,
      lon,
      alt: 0,
      heading,
      speed,
      lastSeenMs,
    });
  }

  return results;
}

function parseRetryAfterMs(rawHeader: string | null | undefined, nowMs: number): number {
  if (!rawHeader) return DEFAULT_RATE_LIMIT_BACKOFF_MS;
  const trimmed = rawHeader.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.max(5_000, Math.min(300_000, Number.parseInt(trimmed, 10) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(5_000, Math.min(300_000, dateMs - nowMs));
  }
  return DEFAULT_RATE_LIMIT_BACKOFF_MS;
}

/**
 * Free, zero-API-key global maritime AIS collector backed by Open Waters AIS API
 * (`https://ais.openwaters.io/v1/vessels`).
 *
 * Rotates politely across major global shipping corridors (each <= 96 sq deg)
 * at <= 15 req/min to stay comfortably within the anonymous free tier limits,
 * populating Meridian's shared `shipCache` with thousands of real vessels.
 */
export class OpenWatersCollector implements TelemetryCollector<OpenWatersSnapshot> {
  public readonly name = 'openwaters';
  public readonly minIntervalMs: number;

  private readonly cache: EntityCache<EntityMetadata>;
  private readonly apiUrl: string;
  private readonly apiKey?: string;
  private readonly maxAge: string;
  private readonly corridors: readonly OpenWatersCorridor[];
  private enableUpstream: boolean;
  private readonly fetchFn: FetchLike | null;
  private readonly now: () => number;

  private source: DataSourceOrigin = 'fallback';
  private updatedAt: string | null = null;
  private lastUpstreamAttemptMs: number | null = null;
  private retryAfterUntilMs = 0;
  private corridorIndex = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: OpenWatersCollectorOptions) {
    this.cache = options.cache;
    this.apiUrl = options.apiUrl ?? DEFAULT_OPENWATERS_API_URL;
    this.apiKey = options.apiKey?.trim() || undefined;
    this.minIntervalMs = Math.max(
      1_000,
      options.minIntervalMs ?? DEFAULT_OPENWATERS_MIN_INTERVAL_MS,
    );
    this.maxAge = options.maxAge ?? DEFAULT_OPENWATERS_MAX_AGE;
    this.corridors =
      options.corridors && options.corridors.length > 0
        ? options.corridors
        : OPENWATERS_CORRIDORS;
    this.enableUpstream = options.enableUpstream ?? false;
    this.now = options.now ?? (() => Date.now());
    this.fetchFn =
      options.fetchFn ??
      (typeof globalThis.fetch === 'function'
        ? (globalThis.fetch as unknown as FetchLike)
        : null);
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

  public getSnapshot(): OpenWatersSnapshot {
    return {
      source: this.source,
      updatedAt: this.updatedAt,
      entities: this.cache.values(this.now()),
    };
  }

  public setUpstreamEnabled(enabled: boolean): void {
    this.enableUpstream = enabled;
    if (!enabled) {
      this.stop();
    }
  }

  public buildCorridorUrl(corridor: OpenWatersCorridor): string {
    const params = new URLSearchParams({
      bbox: `${corridor.latMin},${corridor.lonMin},${corridor.latMax},${corridor.lonMax}`,
      max_age: this.maxAge,
      kind: 'vessel',
    });
    return `${this.apiUrl}?${params.toString()}`;
  }

  public async refresh(force = false): Promise<OpenWatersSnapshot> {
    if (!this.enableUpstream || !this.fetchFn) {
      return this.getSnapshot();
    }

    const nowMs = this.now();
    if (!force && nowMs < this.retryAfterUntilMs) {
      return this.getSnapshot();
    }
    if (
      !force &&
      this.lastUpstreamAttemptMs !== null &&
      nowMs - this.lastUpstreamAttemptMs < this.minIntervalMs
    ) {
      return this.getSnapshot();
    }

    this.lastUpstreamAttemptMs = nowMs;
    const corridor = this.corridors[this.corridorIndex % this.corridors.length]!;
    this.corridorIndex = (this.corridorIndex + 1) % this.corridors.length;

    const headers: Record<string, string> = {
      Accept: 'application/geo+json, application/json',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    try {
      const response = await this.fetchFn(this.buildCorridorUrl(corridor), { headers });
      if (response.status === 429) {
        const backoffMs = parseRetryAfterMs(response.headers?.get('retry-after'), nowMs);
        this.retryAfterUntilMs = nowMs + backoffMs;
        throw new Error(`Open Waters HTTP 429 (backing off ${Math.round(backoffMs / 1000)}s)`);
      }
      if (!response.ok) {
        throw new Error(`Open Waters HTTP ${response.status}`);
      }

      const payload = await response.json();
      const parsed = parseOpenWatersFeatureCollection(payload, nowMs);
      for (const vessel of parsed) {
        this.cache.upsert(vessel.entityId, vessel, nowMs);
      }

      if (parsed.length > 0 || this.cache.activeCount(nowMs) > 0) {
        this.source = 'live';
        this.updatedAt = new Date(nowMs).toISOString();
      }
    } catch {
      if (this.source === 'live') {
        this.source = 'cache';
      }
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
