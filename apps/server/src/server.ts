import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import type { HealthResponse, WsStatusMessage } from '@meridian/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { loadConfig, normalizeServerConfig, type ServerConfig } from './config.js';

export interface BuildServerOptions {
  config?: Partial<ServerConfig>;
  logger?: boolean;
}

export async function buildServer(
  options?: BuildServerOptions | null,
): Promise<FastifyInstance> {
  const safeOptions = options ?? {};
  const baseConfig = loadConfig();
  const config = normalizeServerConfig(safeOptions.config, baseConfig);

  const startedAtMs = Date.now();
  const app = Fastify({
    logger: safeOptions.logger ?? false,
  });

  await app.register(cors, { origin: true });
  await app.register(websocket);

  const counts = {
    satellites: 0,
    flights: 0,
    ships: 0,
    earthquakes: 0,
  };

  app.get('/', async () => ({
    service: 'meridian-server',
    status: 'ok',
    mode: config.mode,
    health: '/api/health',
    websocket: '/ws/telemetry',
  }));

  app.get('/api/health', async (): Promise<HealthResponse> => {
    return {
      status: 'ok',
      mode: config.mode,
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      counts: { ...counts },
      lastUpdated: {
        satellites: null,
        flights: null,
        ships: null,
        earthquakes: null,
      },
    };
  });

  app.get('/ws/telemetry', { websocket: true }, (socket) => {
    const statusMsg: WsStatusMessage = {
      type: 'status',
      mode: config.mode,
      counts: { ...counts },
      serverTimeMs: Date.now(),
    };
    socket.send(JSON.stringify(statusMsg));
  });

  return app;
}
