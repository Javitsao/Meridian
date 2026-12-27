import { existsSync, statSync } from 'node:fs';
import { isIP } from 'node:net';
import {
  DEFAULT_FLIGHT_TTL_MS,
  DEFAULT_HISTORY_MAX_DURATION_MS,
  DEFAULT_SHIP_TTL_MS,
  type ServerMode,
} from '@meridian/shared';
import { DEFAULT_CELESTRAK_MIN_INTERVAL_MS } from './collectors/celestrak.js';
import { DEFAULT_OPENSKY_MIN_INTERVAL_MS, type BoundingBox } from './collectors/opensky.js';
import { DEFAULT_OPENWATERS_MIN_INTERVAL_MS } from './collectors/openwaters.js';
import { DEFAULT_USGS_MIN_INTERVAL_MS } from './collectors/usgs.js';

export interface ServerConfig {
  host: string;
  port: number;
  mode: ServerMode;
  aisStreamApiKey?: string;
  openWatersApiKey?: string;
  airlabsApiKey?: string;
  openSkyUsername?: string;
  openSkyPassword?: string;
  openSkyBbox: BoundingBox | null;
  flightTtlMs: number;
  shipTtlMs: number;
  celestrakMinIntervalMs: number;
  openSkyMinIntervalMs: number;
  openWatersMinIntervalMs: number;
  usgsMinIntervalMs: number;
  flightBroadcastIntervalMs: number;
  shipBroadcastIntervalMs: number;
  historyMaxDurationMs: number;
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
  if (trimmed.length === 0) return DEFAULT_HOST;
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    if (isIP(inner) === 6) return inner;
  }
  return trimmed;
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
  const openWatersApiKey =
    safe.openWatersApiKey !== undefined
      ? normalizeOptionalString(safe.openWatersApiKey)
      : base.openWatersApiKey;
  const airlabsApiKey =
    safe.airlabsApiKey !== undefined
      ? normalizeOptionalString(safe.airlabsApiKey)
      : base.airlabsApiKey;
  const openSkyUsername =
    safe.openSkyUsername !== undefined
      ? normalizeOptionalString(safe.openSkyUsername)
      : base.openSkyUsername;
  const openSkyPassword =
    safe.openSkyPassword !== undefined
      ? normalizeOptionalString(safe.openSkyPassword)
      : base.openSkyPassword;
  const hasLiveCredentials = Boolean(
    aisStreamApiKey || openWatersApiKey || (openSkyUsername && openSkyPassword),
  );

  return {
    host: safe.host !== undefined ? normalizeHost(safe.host) : base.host,
    port: safe.port !== undefined ? normalizePort(safe.port) : base.port,
    mode:
      safe.mode !== undefined
        ? normalizeServerMode(safe.mode, { hasLiveCredentials })
        : base.mode,
    aisStreamApiKey,
    openWatersApiKey,
    airlabsApiKey,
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
    openWatersMinIntervalMs:
      safe.openWatersMinIntervalMs !== undefined
        ? normalizePositiveInt(safe.openWatersMinIntervalMs, base.openWatersMinIntervalMs, 1000)
        : base.openWatersMinIntervalMs,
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
    historyMaxDurationMs:
      safe.historyMaxDurationMs !== undefined
        ? normalizePositiveInt(safe.historyMaxDurationMs, base.historyMaxDurationMs, 10_000)
        : base.historyMaxDurationMs,
    cacheDir:
      safe.cacheDir !== undefined ? normalizeOptionalString(safe.cacheDir) : base.cacheDir,
    corsOrigins:
      safe.corsOrigins !== undefined ? normalizeCorsOrigins(safe.corsOrigins) : base.corsOrigins,
  };
}

export function loadConfig(env?: NodeJS.ProcessEnv | null): ServerConfig {
  const safeEnv = env ?? process.env;
  const aisStreamApiKey = normalizeOptionalString(safeEnv.AISSTREAM_API_KEY);
  const openWatersApiKey = normalizeOptionalString(safeEnv.OPENWATERS_API_KEY);
  const airlabsApiKey = normalizeOptionalString(safeEnv.AIRLABS_API_KEY);
  const openSkyUsername = normalizeOptionalString(safeEnv.OPENSKY_USERNAME);
  const openSkyPassword = normalizeOptionalString(safeEnv.OPENSKY_PASSWORD);
  const hasLiveCredentials = Boolean(
    aisStreamApiKey || openWatersApiKey || (openSkyUsername && openSkyPassword),
  );

  return {
    host: normalizeHost(safeEnv.HOST),
    port: normalizePort(safeEnv.PORT),
    mode: normalizeServerMode(safeEnv.MERIDIAN_MODE, { hasLiveCredentials }),
    aisStreamApiKey,
    openWatersApiKey,
    airlabsApiKey,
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
    openWatersMinIntervalMs: normalizePositiveInt(
      safeEnv.OPENWATERS_MIN_INTERVAL_MS,
      DEFAULT_OPENWATERS_MIN_INTERVAL_MS,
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
    historyMaxDurationMs: normalizePositiveInt(
      safeEnv.MERIDIAN_HISTORY_MAX_DURATION_MS,
      DEFAULT_HISTORY_MAX_DURATION_MS,
      10_000,
    ),
    cacheDir: normalizeOptionalString(safeEnv.MERIDIAN_CACHE_DIR),
    corsOrigins: normalizeCorsOrigins(safeEnv.MERIDIAN_CORS_ORIGINS),
  };
}

export interface ConfigDiagnostic {
  envVar: string;
  value: string;
  message: string;
  fatal: boolean;
}

const VALID_SERVER_MODES = new Set(['replay', 'live', 'hybrid', 'auto']);

/**
 * Inspect raw environment variables for CLI startup validation & structured warnings
 * without changing `loadConfig()`'s safe fallback behavior for programmatic/test callers.
 */
export function inspectEnvConfig(env: NodeJS.ProcessEnv = process.env): ConfigDiagnostic[] {
  const diagnostics: ConfigDiagnostic[] = [];

  const rawPort = env.PORT?.trim();
  if (rawPort) {
    if (!DECIMAL_PORT_PATTERN.test(rawPort)) {
      diagnostics.push({
        envVar: 'PORT',
        value: rawPort,
        message: `Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`,
        fatal: true,
      });
    } else {
      const parsed = Number.parseInt(rawPort, 10);
      if (parsed < 0 || parsed > 65535) {
        diagnostics.push({
          envVar: 'PORT',
          value: rawPort,
          message: `Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`,
          fatal: true,
        });
      }
    }
  }

  const rawMode = env.MERIDIAN_MODE?.trim();
  if (rawMode && !VALID_SERVER_MODES.has(rawMode.toLowerCase())) {
    diagnostics.push({
      envVar: 'MERIDIAN_MODE',
      value: rawMode,
      message: `Invalid MERIDIAN_MODE "${rawMode}". Expected one of: replay | live | hybrid | auto.`,
      fatal: true,
    });
  }

  const rawBbox = env.OPENSKY_BBOX?.trim();
  if (rawBbox && parseOpenSkyBbox(rawBbox) === null) {
    diagnostics.push({
      envVar: 'OPENSKY_BBOX',
      value: rawBbox,
      message: `Ignoring invalid OPENSKY_BBOX "${rawBbox}". Expected "lamin,lomin,lamax,lomax" with lamin < lamax and lomin < lomax.`,
      fatal: false,
    });
  }

  const numericChecks: ReadonlyArray<{ name: string; min: number }> = [
    { name: 'FLIGHT_TTL_MS', min: 50 },
    { name: 'SHIP_TTL_MS', min: 50 },
    { name: 'CELESTRAK_MIN_INTERVAL_MS', min: 1000 },
    { name: 'OPENSKY_MIN_INTERVAL_MS', min: 1000 },
    { name: 'OPENWATERS_MIN_INTERVAL_MS', min: 1000 },
    { name: 'USGS_MIN_INTERVAL_MS', min: 1000 },
    { name: 'FLIGHT_BROADCAST_INTERVAL_MS', min: 50 },
    { name: 'SHIP_BROADCAST_INTERVAL_MS', min: 50 },
    { name: 'MERIDIAN_HISTORY_MAX_DURATION_MS', min: 10_000 },
  ];
  for (const { name, min } of numericChecks) {
    const rawVal = env[name]?.trim();
    if (!rawVal) continue;
    if (!DECIMAL_PORT_PATTERN.test(rawVal)) {
      diagnostics.push({
        envVar: name,
        value: rawVal,
        message: `Ignoring invalid ${name} "${rawVal}" (expected positive integer >= ${min} ms); using default.`,
        fatal: false,
      });
    } else {
      const parsed = Number.parseInt(rawVal, 10);
      if (parsed <= 0 || parsed > MAX_SAFE_TIMER_MS) {
        diagnostics.push({
          envVar: name,
          value: rawVal,
          message: `Ignoring out-of-range ${name} "${rawVal}" (expected 1..${MAX_SAFE_TIMER_MS} ms); using default.`,
          fatal: false,
        });
      }
    }
  }

  const rawCors = env.MERIDIAN_CORS_ORIGINS?.trim();
  if (rawCors) {
    const rawEntries = rawCors
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const validEntries = new Set(normalizeCorsOrigins(rawCors));
    for (const entry of rawEntries) {
      let canonical: string | null = null;
      try {
        const u = new URL(entry);
        if ((u.protocol === 'http:' || u.protocol === 'https:') && u.port !== '0') {
          canonical = u.origin;
        }
      } catch {
        canonical = null;
      }
      if (!canonical || !validEntries.has(canonical)) {
        diagnostics.push({
          envVar: 'MERIDIAN_CORS_ORIGINS',
          value: entry,
          message: `Ignoring invalid CORS origin "${entry}" (expected http:// or https:// origin).`,
          fatal: false,
        });
      }
    }
  }

  const rawCacheDir = env.MERIDIAN_CACHE_DIR?.trim();
  if (rawCacheDir) {
    try {
      if (existsSync(rawCacheDir) && !statSync(rawCacheDir).isDirectory()) {
        diagnostics.push({
          envVar: 'MERIDIAN_CACHE_DIR',
          value: rawCacheDir,
          message: `MERIDIAN_CACHE_DIR "${rawCacheDir}" exists and is not a directory; disk cache persistence will be skipped.`,
          fatal: false,
        });
      }
    } catch {
      diagnostics.push({
        envVar: 'MERIDIAN_CACHE_DIR',
        value: rawCacheDir,
        message: `Unable to inspect MERIDIAN_CACHE_DIR "${rawCacheDir}"; disk cache persistence may be skipped.`,
        fatal: false,
      });
    }
  }

  return diagnostics;
}
