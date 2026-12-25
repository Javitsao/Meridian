import type { ServerMode } from '@meridian/shared';

export interface ServerConfig {
  host: string;
  port: number;
  mode: ServerMode;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3001;
const DECIMAL_PORT_PATTERN = /^\d+$/;

export function normalizeServerMode(raw: unknown): ServerMode {
  if (typeof raw !== 'string') return 'replay';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'live' || normalized === 'replay' || normalized === 'hybrid') {
    return normalized;
  }
  // 'auto' (SPEC default) resolves to 'replay' when no live upstream collectors/keys are active.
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

export function normalizeServerConfig(
  overrides: Partial<ServerConfig> | null | undefined,
  base: ServerConfig,
): ServerConfig {
  const safe = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    host: safe.host !== undefined ? normalizeHost(safe.host) : base.host,
    port: safe.port !== undefined ? normalizePort(safe.port) : base.port,
    mode: safe.mode !== undefined ? normalizeServerMode(safe.mode) : base.mode,
  };
}

export function loadConfig(env?: NodeJS.ProcessEnv | null): ServerConfig {
  const safeEnv = env ?? process.env;
  return {
    host: normalizeHost(safeEnv.HOST),
    port: normalizePort(safeEnv.PORT),
    mode: normalizeServerMode(safeEnv.MERIDIAN_MODE),
  };
}
