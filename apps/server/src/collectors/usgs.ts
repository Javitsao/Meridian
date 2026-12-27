import type {
  DataSourceOrigin,
  EarthquakeEvent,
  EarthquakesResponse,
  HistoricalEarthquakesResponse,
} from '@meridian/shared';
import { createFallbackEarthquakes } from '../data/fallbackFixtures.js';
import type { CollectorStatus, FetchLike, TelemetryCollector } from './types.js';

export const DEFAULT_USGS_URL =
  'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson';
export const DEFAULT_USGS_HISTORICAL_URL =
  'https://earthquake.usgs.gov/fdsnws/event/1/query';
export const DEFAULT_USGS_MIN_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const HISTORICAL_CACHE_BUCKET_MS = 5 * 60 * 1000;
const MAX_HISTORICAL_CACHE_ENTRIES = 48;

export interface UsgsCollectorOptions {
  url?: string;
  historicalUrl?: string;
  minIntervalMs?: number;
  enableUpstream?: boolean;
  fetchFn?: FetchLike;
  now?: () => number;
}

export function parseUsgsGeoJson(payload: unknown): EarthquakeEvent[] {
  if (!payload || typeof payload !== 'object') return [];
  const features = (payload as { features?: unknown }).features;
  if (!Array.isArray(features)) return [];

  const events: EarthquakeEvent[] = [];
  for (const feature of features) {
    if (!feature || typeof feature !== 'object') continue;
    const f = feature as {
      id?: unknown;
      geometry?: { coordinates?: unknown };
      properties?: { mag?: unknown; place?: unknown; time?: unknown };
    };
    const coords = f.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;

    const lon = typeof coords[0] === 'number' ? coords[0] : Number.NaN;
    const lat = typeof coords[1] === 'number' ? coords[1] : Number.NaN;
    const depthKm = typeof coords[2] === 'number' && Number.isFinite(coords[2]) ? Math.max(0, coords[2]) : 0;

    if (!Number.isFinite(lat) || lat < -90 || lat > 90) continue;
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) continue;

    const mag = typeof f.properties?.mag === 'number' && Number.isFinite(f.properties.mag)
      ? f.properties.mag
      : 0;
    const timeMs = typeof f.properties?.time === 'number' && Number.isFinite(f.properties.time)
      ? f.properties.time
      : Date.now();
    const place = typeof f.properties?.place === 'string' && f.properties.place.trim().length > 0
      ? f.properties.place.trim()
      : 'Unknown location';
    const id = typeof f.id === 'string' && f.id.length > 0 ? f.id : `usgs-${events.length + 1}`;

    events.push({
      id,
      lat,
      lon,
      depthKm,
      magnitude: mag,
      place,
      timeMs,
    });
  }

  return events;
}

export class UsgsCollector implements TelemetryCollector<EarthquakesResponse> {
  public readonly name = 'usgs';
  public readonly minIntervalMs: number;

  private readonly url: string;
  private readonly historicalUrl: string;
  private enableUpstream: boolean;
  private readonly fetchFn: FetchLike | null;
  private readonly now: () => number;

  private readonly bundledSnapshot: EarthquakesResponse;
  private snapshot: EarthquakesResponse;
  private readonly historicalCache = new Map<string, HistoricalEarthquakesResponse>();
  private lastUpstreamAttemptMs: number | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: UsgsCollectorOptions = {}) {
    this.url = options.url ?? DEFAULT_USGS_URL;
    this.historicalUrl = options.historicalUrl ?? DEFAULT_USGS_HISTORICAL_URL;
    this.minIntervalMs = Math.max(1000, options.minIntervalMs ?? DEFAULT_USGS_MIN_INTERVAL_MS);
    this.enableUpstream = options.enableUpstream ?? false;
    this.now = options.now ?? (() => Date.now());
    this.fetchFn =
      options.fetchFn ?? (typeof globalThis.fetch === 'function' ? (globalThis.fetch as unknown as FetchLike) : null);

    const initialNow = this.now();
    this.bundledSnapshot = {
      source: 'fallback',
      updatedAt: new Date(initialNow).toISOString(),
      events: createFallbackEarthquakes(initialNow),
    };
    this.snapshot = this.bundledSnapshot;
  }

  public getStatus(): CollectorStatus {
    return {
      name: this.name,
      source: this.snapshot.source,
      updatedAt: this.snapshot.updatedAt,
      lastAttemptMs: this.lastUpstreamAttemptMs,
      minIntervalMs: this.minIntervalMs,
    };
  }

  public getSnapshot(): EarthquakesResponse {
    return {
      source: this.snapshot.source,
      updatedAt: this.snapshot.updatedAt,
      events: this.snapshot.events,
    };
  }

  public getBundledSnapshot(): EarthquakesResponse {
    return {
      source: this.bundledSnapshot.source,
      updatedAt: this.bundledSnapshot.updatedAt,
      events: this.bundledSnapshot.events,
    };
  }

  public setUpstreamEnabled(enabled: boolean): void {
    this.enableUpstream = enabled;
    if (!enabled) {
      this.stop();
    }
  }

  public async refresh(force = false): Promise<EarthquakesResponse> {
    if (!this.enableUpstream || !this.fetchFn) {
      return this.getSnapshot();
    }

    const nowMs = this.now();
    // Enforce minimum 5-minute polling interval to protect USGS feed from bursts
    if (
      !force &&
      this.lastUpstreamAttemptMs !== null &&
      nowMs - this.lastUpstreamAttemptMs < this.minIntervalMs
    ) {
      return this.getSnapshot();
    }

    this.lastUpstreamAttemptMs = nowMs;

    try {
      const response = await this.fetchFn(this.url);
      if (!response.ok) {
        throw new Error(`USGS HTTP ${response.status}`);
      }
      const payload = await response.json();
      const parsed = parseUsgsGeoJson(payload);
      if (parsed.length === 0) {
        throw new Error('USGS returned zero valid earthquake features');
      }

      const source: DataSourceOrigin = 'live';
      this.snapshot = {
        source,
        updatedAt: new Date(nowMs).toISOString(),
        events: parsed,
      };
    } catch {
      if (this.snapshot.source === 'live') {
        this.snapshot = {
          ...this.snapshot,
          source: 'cache',
        };
      }
    }

    return this.getSnapshot();
  }

  /**
   * Fetch real historical earthquakes from USGS FDSNWS for `[atMs - windowHours, atMs]`
   * when upstream is enabled, or time-filter cached events when offline.
   */
  public async fetchHistorical(
    atMs: number,
    windowHours = 24,
  ): Promise<HistoricalEarthquakesResponse> {
    const safeHours = Number.isFinite(windowHours)
      ? Math.max(1, Math.min(168, Math.round(windowHours)))
      : 24;
    const windowEndMs = Math.round(atMs);
    const windowStartMs = windowEndMs - safeHours * 3_600_000;
    const cacheKey = `${Math.floor(windowEndMs / HISTORICAL_CACHE_BUCKET_MS)}:${safeHours}`;

    const cached = this.historicalCache.get(cacheKey);
    if (cached && (!this.enableUpstream || cached.source === 'live')) {
      return {
        ...cached,
        windowStartMs,
        windowEndMs,
      };
    }

    const nowMs = this.now();
    if (this.enableUpstream && this.fetchFn) {
      const params = new URLSearchParams({
        format: 'geojson',
        starttime: new Date(windowStartMs).toISOString(),
        endtime: new Date(windowEndMs).toISOString(),
        minmagnitude: '2.5',
        limit: '500',
      });
      try {
        const response = await this.fetchFn(`${this.historicalUrl}?${params.toString()}`);
        if (!response.ok) {
          throw new Error(`USGS historical HTTP ${response.status}`);
        }
        const payload = await response.json();
        if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { features?: unknown }).features)) {
          throw new Error('Invalid USGS historical GeoJSON payload');
        }
        const events = parseUsgsGeoJson(payload);
        const result: HistoricalEarthquakesResponse = {
          source: 'live',
          updatedAt: new Date(nowMs).toISOString(),
          events,
          windowStartMs,
          windowEndMs,
        };
        if (this.historicalCache.size >= MAX_HISTORICAL_CACHE_ENTRIES) {
          const oldestKey = this.historicalCache.keys().next().value;
          if (oldestKey !== undefined) {
            this.historicalCache.delete(oldestKey);
          }
        }
        this.historicalCache.set(cacheKey, result);
        return result;
      } catch {
        // Fall through to honest time-filtered local cache below
      }
    }

    const filteredEvents = this.snapshot.events.filter(
      (ev) => ev.timeMs >= windowStartMs && ev.timeMs <= windowEndMs,
    );
    return {
      source: this.snapshot.source === 'live' ? 'cache' : 'fallback',
      updatedAt: this.snapshot.updatedAt,
      events: filteredEvents,
      windowStartMs,
      windowEndMs,
    };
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
