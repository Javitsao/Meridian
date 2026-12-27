import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSourceOrigin } from '@meridian/shared';
import { countTleSatellites, INLINE_FALLBACK_TLE_TEXT } from '../data/fallbackFixtures.js';
import type { CollectorStatus, FetchLike, TelemetryCollector } from './types.js';

export const DEFAULT_CELESTRAK_URL =
  'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle';
export const DEFAULT_CELESTRAK_MIN_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface TleSnapshot {
  tleText: string;
  satelliteCount: number;
  source: DataSourceOrigin;
  updatedAt: string;
}

export interface CelesTrakCollectorOptions {
  url?: string;
  minIntervalMs?: number;
  /** Allow hitting upstream network when refresh() is called (default false for offline safety). */
  enableUpstream?: boolean;
  /** Optional directory for persisting cached TLE text across restarts. */
  cacheDir?: string;
  /** Optional path to bundled fallback TLE file. */
  fallbackTlePath?: string;
  fetchFn?: FetchLike;
  now?: () => number;
}

function resolveDefaultBundledTlePath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../../web/public/data/satellites.tle'),
    resolve(process.cwd(), 'apps/web/public/data/satellites.tle'),
    resolve(process.cwd(), '../web/public/data/satellites.tle'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}

export class CelesTrakCollector implements TelemetryCollector<TleSnapshot> {
  public readonly name = 'celestrak';
  public readonly minIntervalMs: number;

  private readonly url: string;
  private enableUpstream: boolean;
  private readonly cacheFilePath: string | null;
  private readonly cacheMetaPath: string | null;
  private readonly fetchFn: FetchLike | null;
  private readonly now: () => number;

  private readonly bundledSnapshot: TleSnapshot;
  private snapshot: TleSnapshot;
  private lastUpstreamAttemptMs: number | null = null;
  private refreshInFlight: Promise<TleSnapshot> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: CelesTrakCollectorOptions = {}) {
    this.url = options.url ?? DEFAULT_CELESTRAK_URL;
    this.minIntervalMs = Math.max(1000, options.minIntervalMs ?? DEFAULT_CELESTRAK_MIN_INTERVAL_MS);
    this.enableUpstream = options.enableUpstream ?? false;
    this.now = options.now ?? (() => Date.now());
    this.fetchFn =
      options.fetchFn ?? (typeof globalThis.fetch === 'function' ? (globalThis.fetch as unknown as FetchLike) : null);

    if (options.cacheDir) {
      this.cacheFilePath = resolve(options.cacheDir, 'celestrak-active.tle');
      this.cacheMetaPath = resolve(options.cacheDir, 'celestrak-active.meta.json');
    } else {
      this.cacheFilePath = null;
      this.cacheMetaPath = null;
    }

    this.bundledSnapshot = this.loadBundledSnapshot(options.fallbackTlePath);
    this.snapshot = this.loadInitialSnapshot(this.bundledSnapshot);
  }

  private loadBundledSnapshot(customFallbackPath?: string): TleSnapshot {
    const fallbackPath = customFallbackPath ?? resolveDefaultBundledTlePath();
    if (existsSync(fallbackPath)) {
      try {
        const bundledText = readFileSync(fallbackPath, 'utf8');
        const satCount = countTleSatellites(bundledText);
        if (satCount > 0) {
          return {
            tleText: bundledText,
            satelliteCount: satCount,
            source: 'fallback',
            updatedAt: new Date(this.now()).toISOString(),
          };
        }
      } catch {
        // Fall through to inline TLE
      }
    }

    return {
      tleText: INLINE_FALLBACK_TLE_TEXT,
      satelliteCount: countTleSatellites(INLINE_FALLBACK_TLE_TEXT),
      source: 'fallback',
      updatedAt: new Date(this.now()).toISOString(),
    };
  }

  private loadInitialSnapshot(bundledFallback: TleSnapshot): TleSnapshot {
    // 1. Try persisted disk cache first
    if (this.cacheFilePath && existsSync(this.cacheFilePath)) {
      try {
        const cachedText = readFileSync(this.cacheFilePath, 'utf8');
        const satCount = countTleSatellites(cachedText);
        if (satCount > 0) {
          const nowMs = this.now();
          let updatedAt = new Date(nowMs).toISOString();
          if (this.cacheMetaPath && existsSync(this.cacheMetaPath)) {
            try {
              const meta = JSON.parse(readFileSync(this.cacheMetaPath, 'utf8')) as {
                updatedAt?: string;
              };
              if (typeof meta.updatedAt === 'string' && meta.updatedAt.length > 0) {
                updatedAt = meta.updatedAt;
                const parsedMs = Date.parse(meta.updatedAt);
                // Honor CelesTrak's 2h update window across server restarts so we don't trigger HTTP 403
                if (Number.isFinite(parsedMs) && parsedMs <= nowMs && nowMs - parsedMs < this.minIntervalMs) {
                  this.lastUpstreamAttemptMs = parsedMs;
                }
              }
            } catch {
              // Ignore corrupt metadata sidecar
            }
          }
          return {
            tleText: cachedText,
            satelliteCount: satCount,
            source: 'cache',
            updatedAt,
          };
        }
      } catch {
        // Fall through to bundled TLE
      }
    }

    return bundledFallback;
  }

  private persistDiskCache(tleText: string, updatedAt: string): void {
    if (!this.cacheFilePath || !this.cacheMetaPath) return;
    try {
      mkdirSync(dirname(this.cacheFilePath), { recursive: true });
      writeFileSync(this.cacheFilePath, tleText, 'utf8');
      writeFileSync(this.cacheMetaPath, JSON.stringify({ updatedAt }), 'utf8');
    } catch {
      // Non-fatal: keep serving from in-memory cache
    }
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

  public getSnapshot(): TleSnapshot {
    return this.snapshot;
  }

  public getBundledSnapshot(): TleSnapshot {
    return this.bundledSnapshot;
  }

  public setUpstreamEnabled(enabled: boolean): void {
    this.enableUpstream = enabled;
    if (!enabled) {
      this.stop();
    }
  }

  public async refresh(force = false): Promise<TleSnapshot> {
    if (!this.enableUpstream || !this.fetchFn) {
      return this.snapshot;
    }

    // Deduplicate concurrent calls (e.g. startup pull + incoming GET /api/satellites/tle)
    // so callers await the live TLE result instead of receiving stale bundled fallback.
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    const nowMs = this.now();
    // Strict minimum polling interval guard to protect CelesTrak from burst requests
    if (
      !force &&
      this.lastUpstreamAttemptMs !== null &&
      nowMs - this.lastUpstreamAttemptMs < this.minIntervalMs
    ) {
      return this.snapshot;
    }

    this.lastUpstreamAttemptMs = nowMs;

    const fetchFn = this.fetchFn;
    const task = (async (): Promise<TleSnapshot> => {
      try {
        const response = await fetchFn(this.url);
        if (!response.ok) {
          throw new Error(`CelesTrak HTTP ${response.status}`);
        }
        const text = await response.text();
        const satCount = countTleSatellites(text);
        if (satCount <= 0) {
          throw new Error('CelesTrak returned zero valid TLE records');
        }

        const updatedAt = new Date(nowMs).toISOString();
        this.snapshot = {
          tleText: text,
          satelliteCount: satCount,
          source: 'live',
          updatedAt,
        };
        this.persistDiskCache(text, updatedAt);
      } catch {
        // Keep existing snapshot; downgrade 'live' source to 'cache' if we had previously fetched live data
        if (this.snapshot.source === 'live') {
          this.snapshot = {
            ...this.snapshot,
            source: 'cache',
          };
        }
      }

      return this.snapshot;
    })();

    this.refreshInFlight = task;
    try {
      return await task;
    } finally {
      if (this.refreshInFlight === task) {
        this.refreshInFlight = null;
      }
    }
  }

  public start(intervalMs: number = this.minIntervalMs): void {
    this.stop();
    if (!this.enableUpstream) return;
    const safeInterval = Math.max(this.minIntervalMs, intervalMs);
    this.refreshTimer = setInterval(() => {
      void this.refresh();
    }, safeInterval);
    if (typeof this.refreshTimer.unref === 'function') {
      this.refreshTimer.unref();
    }
  }

  public stop(): void {
    if (this.refreshTimer !== null) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }
}
