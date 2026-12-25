import {
  DEFAULT_FLIGHT_TTL_MS,
  DEFAULT_SHIP_TTL_MS,
  type ServerMode,
} from '@meridian/shared';
import { DEFAULT_CELESTRAK_MIN_INTERVAL_MS } from './collectors/celestrak.js';
import { DEFAULT_OPENSKY_MIN_INTERVAL_MS, type BoundingBox } from './collectors/opensky.js';
import { DEFAULT_USGS_MIN_INTERVAL_MS } from './collectors/usgs.js';

export interface ServerConfig {
  host: string;
  port: number;
  mode: ServerMode;
  aisStreamApiKey?: string;
  openSkyUsername?: string;
  openSkyPassword?: string;
  openSkyBbox: BoundingBox | null;
  flightTtlMs: number;
  shipTtlMs: number;
  celestrakMinIntervalMs: number;
  openSkyMinIntervalMs: number;
  usgsMinIntervalMs: number;
  flightBroadcastIntervalMs: number;
  shipBroadcastIntervalMs: number;
  cacheDir?: string;
  corsOrigins: string[];
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3001;
const DEFAULT_FLIGHT_BROADCAST_MS = 10_000;
const DEFAULT_SHIP_BROADCAST_MS = 5_000;
/** Node.js signed 32-bit timer limit; values above this overflow setInterval/setTimeout to 1 ms. */
export const MAX_SAFE_TIMER_MS = 2_147_483_647;
const DECIMAL_PORT_PATTERN = /^\d+$/;

export function normalizeServerMode(
  raw: unknown,
  options?: { hasLiveCredentials?: boolean },
): ServerMode {
  if (typeof raw !== 'string') return 'replay';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'live' || normalized === 'replay' || normalized === 'hybrid') {
    return normalized;
  }
  if (normalized === 'auto') {
    return options?.hasLiveCredentials ? 'hybrid' : 'replay';
  }
  return 'replay';
}

export function normalizeHost(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_HOST;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_HOST;
}

export function normalizePort(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 0 && raw <= 65535 ? raw : DEFAULT_PORT;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!DECIMAL_PORT_PATTERN.test(trimmed)) return DEFAULT_PORT;
    const parsed = Number.parseInt(trimmed, 10);
    return parsed >= 0 && parsed <= 65535 ? parsed : DEFAULT_PORT;
  }
  return DEFAULT_PORT;
}

export function normalizePositiveInt(
  raw: unknown,
  fallback: number,
  min = 100,
  max = MAX_SAFE_TIMER_MS,
): number {
  const safeMax = Math.max(min, Math.min(max, MAX_SAFE_TIMER_MS));
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > safeMax) return fallback;
    return Math.max(min, Math.floor(raw));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!DECIMAL_PORT_PATTERN.test(trimmed)) return fallback;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > safeMax) return fallback;
    return Math.max(min, parsed);
  }
  return fallback;
}

function normalizeOptionalString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function canonicalizeHttpOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.port === '0') return null;
    if (parsed.origin === 'null') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function normalizeCorsOrigins(raw: unknown): string[] {
  const candidates = Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string')
    : typeof raw === 'string'
      ? raw.split(',')
      : [];

  const origins = new Set<string>();
  for (const item of candidates) {
    const canonical = canonicalizeHttpOrigin(item);
    if (canonical) {
      origins.add(canonical);
    }
  }
  return Array.from(origins);
}

export function parseOpenSkyBbox(raw: unknown): BoundingBox | null {
  if (raw && typeof raw === 'object') {
    const b = raw as Partial<BoundingBox>;
    if (
      typeof b.lamin === 'number' &&
      typeof b.lomin === 'number' &&
      typeof b.lamax === 'number' &&
      typeof b.lomax === 'number' &&
      Number.isFinite(b.lamin) &&
      Number.isFinite(b.lomin) &&
      Number.isFinite(b.lamax) &&
      Number.isFinite(b.lomax) &&
      b.lamin >= -90 &&
      b.lamax <= 90 &&
      b.lomin >= -180 &&
      b.lomax <= 180 &&
      b.lamin < b.lamax &&
      b.lomin < b.lomax
    ) {
      return { lamin: b.lamin, lomin: b.lomin, lamax: b.lamax, lomax: b.lomax };
    }
    return null;
  }

  if (typeof raw !== 'string') return null;
  const parts = raw
    .split(',')
    .map((p) => Number.parseFloat(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [lamin, lomin, lamax, lomax] = parts as [number, number, number, number];
  if (lamin < -90 || lamax > 90 || lomin < -180 || lomax > 180 || lamin >= lamax || lomin >= lomax) {
    return null;
  }
  return { lamin, lomin, lamax, lomax };
}

export function normalizeServerConfig(
  overrides: Partial<ServerConfig> | null | undefined,
  base: ServerConfig,
): ServerConfig {
  const safe = overrides && typeof overrides === 'object' ? overrides : {};
  const aisStreamApiKey =
    safe.aisStreamApiKey !== undefined
      ? normalizeOptionalString(safe.aisStreamApiKey)
      : base.aisStreamApiKey;
  const openSkyUsername =
    safe.openSkyUsername !== undefined
      ? normalizeOptionalString(safe.openSkyUsername)
      : base.openSkyUsername;
  const openSkyPassword =
    safe.openSkyPassword !== undefined
      ? normalizeOptionalString(safe.openSkyPassword)
      : base.openSkyPassword;
  const hasLiveCredentials = Boolean(aisStreamApiKey || (openSkyUsername && openSkyPassword));

  return {
    host: safe.host !== undefined ? normalizeHost(safe.host) : base.host,
    port: safe.port !== undefined ? normalizePort(safe.port) : base.port,
    mode:
      safe.mode !== undefined
        ? normalizeServerMode(safe.mode, { hasLiveCredentials })
        : base.mode,
    aisStreamApiKey,
    openSkyUsername,
    openSkyPassword,
    openSkyBbox:
      safe.openSkyBbox !== undefined ? parseOpenSkyBbox(safe.openSkyBbox) : base.openSkyBbox,
    flightTtlMs:
      safe.flightTtlMs !== undefined
        ? normalizePositiveInt(safe.flightTtlMs, base.flightTtlMs, 50)
        : base.flightTtlMs,
    shipTtlMs:
      safe.shipTtlMs !== undefined
        ? normalizePositiveInt(safe.shipTtlMs, base.shipTtlMs, 50)
        : base.shipTtlMs,
    celestrakMinIntervalMs:
      safe.celestrakMinIntervalMs !== undefined
        ? normalizePositiveInt(safe.celestrakMinIntervalMs, base.celestrakMinIntervalMs, 1000)
        : base.celestrakMinIntervalMs,
    openSkyMinIntervalMs:
      safe.openSkyMinIntervalMs !== undefined
        ? normalizePositiveInt(safe.openSkyMinIntervalMs, base.openSkyMinIntervalMs, 1000)
        : base.openSkyMinIntervalMs,
    usgsMinIntervalMs:
      safe.usgsMinIntervalMs !== undefined
        ? normalizePositiveInt(safe.usgsMinIntervalMs, base.usgsMinIntervalMs, 1000)
        : base.usgsMinIntervalMs,
    flightBroadcastIntervalMs:
      safe.flightBroadcastIntervalMs !== undefined
        ? normalizePositiveInt(safe.flightBroadcastIntervalMs, base.flightBroadcastIntervalMs, 50)
        : base.flightBroadcastIntervalMs,
    shipBroadcastIntervalMs:
      safe.shipBroadcastIntervalMs !== undefined
        ? normalizePositiveInt(safe.shipBroadcastIntervalMs, base.shipBroadcastIntervalMs, 50)
        : base.shipBroadcastIntervalMs,
    cacheDir:
      safe.cacheDir !== undefined ? normalizeOptionalString(safe.cacheDir) : base.cacheDir,
    corsOrigins:
      safe.corsOrigins !== undefined ? normalizeCorsOrigins(safe.corsOrigins) : base.corsOrigins,
  };
}

export function loadConfig(env?: NodeJS.ProcessEnv | null): ServerConfig {
  const safeEnv = env ?? process.env;
  const aisStreamApiKey = normalizeOptionalString(safeEnv.AISSTREAM_API_KEY);
  const openSkyUsername = normalizeOptionalString(safeEnv.OPENSKY_USERNAME);
  const openSkyPassword = normalizeOptionalString(safeEnv.OPENSKY_PASSWORD);
  const hasLiveCredentials = Boolean(aisStreamApiKey || (openSkyUsername && openSkyPassword));

  return {
    host: normalizeHost(safeEnv.HOST),
    port: normalizePort(safeEnv.PORT),
    mode: normalizeServerMode(safeEnv.MERIDIAN_MODE, { hasLiveCredentials }),
    aisStreamApiKey,
    openSkyUsername,
    openSkyPassword,
    openSkyBbox: parseOpenSkyBbox(safeEnv.OPENSKY_BBOX),
    flightTtlMs: normalizePositiveInt(safeEnv.FLIGHT_TTL_MS, DEFAULT_FLIGHT_TTL_MS, 50),
    shipTtlMs: normalizePositiveInt(safeEnv.SHIP_TTL_MS, DEFAULT_SHIP_TTL_MS, 50),
    celestrakMinIntervalMs: normalizePositiveInt(
      safeEnv.CELESTRAK_MIN_INTERVAL_MS,
      DEFAULT_CELESTRAK_MIN_INTERVAL_MS,
      1000,
    ),
    openSkyMinIntervalMs: normalizePositiveInt(
      safeEnv.OPENSKY_MIN_INTERVAL_MS,
      DEFAULT_OPENSKY_MIN_INTERVAL_MS,
      1000,
    ),
    usgsMinIntervalMs: normalizePositiveInt(
      safeEnv.USGS_MIN_INTERVAL_MS,
      DEFAULT_USGS_MIN_INTERVAL_MS,
      1000,
    ),
    flightBroadcastIntervalMs: normalizePositiveInt(
      safeEnv.FLIGHT_BROADCAST_INTERVAL_MS,
      DEFAULT_FLIGHT_BROADCAST_MS,
      50,
    ),
    shipBroadcastIntervalMs: normalizePositiveInt(
      safeEnv.SHIP_BROADCAST_INTERVAL_MS,
      DEFAULT_SHIP_BROADCAST_MS,
      50,
    ),
    cacheDir: normalizeOptionalString(safeEnv.MERIDIAN_CACHE_DIR),
    corsOrigins: normalizeCorsOrigins(safeEnv.MERIDIAN_CORS_ORIGINS),
  };
}
