import type { ServerMode } from '@meridian/shared';

export interface ServerConfig {
  host: string;
  port: number;
  mode: ServerMode;
}

function parseMode(raw: string | undefined): ServerMode {
  if (raw === 'live' || raw === 'replay' || raw === 'hybrid') {
    return raw;
  }
  return 'replay';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsedPort = Number(env.PORT ?? '3001');
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3001;

  return {
    host: env.HOST ?? '127.0.0.1',
    port,
    mode: parseMode(env.MERIDIAN_MODE),
  };
}
