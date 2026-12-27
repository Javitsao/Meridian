import { isIP } from 'node:net';
import type { GeoTimezoneResponse } from '@meridian/shared';
import type { FetchLike } from './types.js';

export const DEFAULT_GEOJS_URL = 'https://get.geojs.io/v1/ip/geo';
export const DEFAULT_IPWHOIS_URL = 'https://ipwho.is';
const DEFAULT_MAX_CACHE = 256;
const POSITIVE_TTL_MS = 30 * 60 * 1000;
const NEGATIVE_TTL_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 2_500;

export interface GeoTimezoneResolverOptions {
  enableUpstream?: boolean;
  geoJsBaseUrl?: string;
  ipWhoisBaseUrl?: string;
  maxCacheEntries?: number;
  timeoutMs?: number;
  fetchFn?: FetchLike;
  now?: () => number;
}

interface CachedGeoEntry {
  result: Omit<GeoTimezoneResponse, 'source'>;
  expiresAtMs: number;
}

function cleanStr(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== 'nil' && trimmed.toLowerCase() !== 'unknown'
    ? trimmed
    : undefined;
}

export function isValidIanaTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/**
 * Return true if `ip` is a public routable IPv4 or IPv6 address (not loopback,
 * RFC1918 private LAN, link-local, or ULA). Used to safely decide whether to
 * look up a specific client IP or the server's public egress IP (local dev).
 */
export function extractPublicClientIp(rawIp: string | undefined): string | null {
  if (typeof rawIp !== 'string') return null;
  let candidate = rawIp.trim();
  if (!candidate) return null;
  // Unwrap IPv4-mapped IPv6 addresses (e.g. "::ffff:127.0.0.1")
  if (candidate.toLowerCase().startsWith('::ffff:')) {
    candidate = candidate.slice(7);
  }
  const family = isIP(candidate);
  if (family === 4) {
    const parts = candidate.split('.').map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
    const [a, b] = parts as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return null;
    if (a === 169 && b === 254) return null;
    if (a === 172 && b >= 16 && b <= 31) return null;
    if (a === 192 && b === 168) return null;
    if (a === 100 && b >= 64 && b <= 127) return null; // CGNAT
    if (a >= 224) return null; // multicast/reserved
    return candidate;
  }
  if (family === 6) {
    const lower = candidate.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd')
    ) {
      return null;
    }
    return candidate;
  }
  return null;
}

export function parseGeoJsPayload(payload: unknown): Omit<GeoTimezoneResponse, 'source'> | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const tz = cleanStr(obj.timezone);
  if (!isValidIanaTimeZone(tz)) return null;
  return {
    timeZone: tz,
    city: cleanStr(obj.city),
    country: cleanStr(obj.country),
    countryCode: cleanStr(obj.country_code)?.toUpperCase(),
  };
}

export function parseIpWhoisPayload(payload: unknown): Omit<GeoTimezoneResponse, 'source'> | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  if (obj.success === false) return null;
  const tzObj =
    obj.timezone && typeof obj.timezone === 'object'
      ? (obj.timezone as Record<string, unknown>)
      : null;
  const tz = cleanStr(tzObj?.id);
  if (!isValidIanaTimeZone(tz)) return null;
  return {
    timeZone: tz,
    city: cleanStr(obj.city),
    country: cleanStr(obj.country),
    countryCode: cleanStr(obj.country_code)?.toUpperCase(),
  };
}

/**
 * Zero-API-key IP-to-IANA-timezone resolver (GeoJS primary, ipwho.is fallback)
 * with positive/negative LRU caching, single-flight dedup, strict offline guard,
 * and timeout protection.
 */
export class GeoTimezoneResolver {
  private upstreamEnabled: boolean;
  private readonly geoJsBaseUrl: string;
  private readonly ipWhoisBaseUrl: string;
  private readonly maxCacheEntries: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchLike | null;
  private readonly now: () => number;

  private readonly positiveCache = new Map<string, CachedGeoEntry>();
  private readonly negativeCache = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<GeoTimezoneResponse>>();

  constructor(options: GeoTimezoneResolverOptions = {}) {
    this.upstreamEnabled = options.enableUpstream ?? false;
    this.geoJsBaseUrl = (options.geoJsBaseUrl ?? DEFAULT_GEOJS_URL).replace(/\/+$/, '');
    this.ipWhoisBaseUrl = (options.ipWhoisBaseUrl ?? DEFAULT_IPWHOIS_URL).replace(/\/+$/, '');
    this.maxCacheEntries = Math.max(16, options.maxCacheEntries ?? DEFAULT_MAX_CACHE);
    this.timeoutMs = Math.max(300, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
    this.now = options.now ?? (() => Date.now());
    this.fetchFn =
      options.fetchFn ??
      (typeof globalThis.fetch === 'function' ? (globalThis.fetch as unknown as FetchLike) : null);
  }

  public setUpstreamEnabled(enabled: boolean): void {
    this.upstreamEnabled = enabled;
  }

  public async resolve(rawClientIp?: string): Promise<GeoTimezoneResponse> {
    if (!this.upstreamEnabled || !this.fetchFn) {
      return { source: 'fallback', timeZone: null };
    }

    const publicIp = extractPublicClientIp(rawClientIp);
    const cacheKey = publicIp ?? 'self';
    const nowMs = this.now();

    const cached = this.positiveCache.get(cacheKey);
    if (cached) {
      if (nowMs < cached.expiresAtMs) {
        return { source: 'cache', ...cached.result };
      }
      this.positiveCache.delete(cacheKey);
    }

    const negExp = this.negativeCache.get(cacheKey);
    if (negExp !== undefined) {
      if (nowMs < negExp) {
        return { source: 'fallback', timeZone: null };
      }
      this.negativeCache.delete(cacheKey);
    }

    const existing = this.inFlight.get(cacheKey);
    if (existing) {
      return existing;
    }

    const task = this.fetchUpstreamTimezone(publicIp, cacheKey);
    this.inFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  private async fetchJsonWithTimeout(url: string): Promise<unknown | null> {
    if (!this.fetchFn) return null;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    try {
      const res = await this.fetchFn(url, {
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private recordPositive(key: string, result: Omit<GeoTimezoneResponse, 'source'>): void {
    if (this.positiveCache.size >= this.maxCacheEntries) {
      const oldest = this.positiveCache.keys().next().value;
      if (oldest !== undefined) this.positiveCache.delete(oldest);
    }
    this.positiveCache.set(key, {
      result,
      expiresAtMs: this.now() + POSITIVE_TTL_MS,
    });
  }

  private recordNegative(key: string): void {
    if (this.negativeCache.size >= this.maxCacheEntries) {
      const oldest = this.negativeCache.keys().next().value;
      if (oldest !== undefined) this.negativeCache.delete(oldest);
    }
    this.negativeCache.set(key, this.now() + NEGATIVE_TTL_MS);
  }

  private async fetchUpstreamTimezone(
    publicIp: string | null,
    cacheKey: string,
  ): Promise<GeoTimezoneResponse> {
    const geoJsUrl = publicIp
      ? `${this.geoJsBaseUrl}/${encodeURIComponent(publicIp)}.json`
      : `${this.geoJsBaseUrl}.json`;
    const primaryJson = await this.fetchJsonWithTimeout(geoJsUrl);
    const primaryParsed = parseGeoJsPayload(primaryJson);
    if (primaryParsed) {
      this.recordPositive(cacheKey, primaryParsed);
      return { source: 'ip', ...primaryParsed };
    }

    const ipWhoisUrl = publicIp
      ? `${this.ipWhoisBaseUrl}/${encodeURIComponent(publicIp)}`
      : `${this.ipWhoisBaseUrl}/`;
    const secondaryJson = await this.fetchJsonWithTimeout(ipWhoisUrl);
    const secondaryParsed = parseIpWhoisPayload(secondaryJson);
    if (secondaryParsed) {
      this.recordPositive(cacheKey, secondaryParsed);
      return { source: 'ip', ...secondaryParsed };
    }

    this.recordNegative(cacheKey);
    return { source: 'fallback', timeZone: null };
  }
}
