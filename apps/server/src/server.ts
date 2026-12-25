import { resolve } from 'node:path';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import {
  BINARY_PROTOCOL_VERSION,
  MAX_UINT32,
  encodeTelemetryFrame,
  type BinaryEntityRecord,
  type EarthquakesResponse,
  type EntityMetadata,
  type EntityMetadataResponse,
  type HealthResponse,
  type ReplayMode,
  type ReplayStatusResponse,
  type ServerMode,
  type TelemetryLayer,
  type WsStatusMessage,
} from '@meridian/shared';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { WebSocket as WsSocket } from '@fastify/websocket';
import { EntityCache } from './cache/entityCache.js';
import { AisStreamCollector } from './collectors/aisstream.js';
import { CelesTrakCollector } from './collectors/celestrak.js';
import { OpenSkyCollector } from './collectors/opensky.js';
import type { ClientWebSocketFactory, FetchLike } from './collectors/types.js';
import { UsgsCollector } from './collectors/usgs.js';
import { loadConfig, normalizeServerConfig, type ServerConfig } from './config.js';
import { ReplayManager } from './replay/replayManager.js';

export interface BuildServerOptions {
  config?: Partial<ServerConfig>;
  logger?: boolean;
  /** Controllable clock for deterministic TTL/rate-guard tests. */
  now?: () => number;
  /** Explicitly toggle live upstream HTTP/WS polling (defaults to true only in live/hybrid mode). */
  enableUpstream?: boolean;
  /** Enable background broadcast & cache sweep timers (default true). */
  autoStartLoops?: boolean;
  /** Optional injected fetch adapter for testing upstream collectors offline. */
  fetchFn?: FetchLike;
  /** Optional injected WebSocket factory for testing AISStream offline. */
  webSocketFactory?: ClientWebSocketFactory;
  /** Optional pre-configured caches/managers for integration tests. */
  flightCache?: EntityCache<EntityMetadata>;
  shipCache?: EntityCache<EntityMetadata>;
  replayManager?: ReplayManager;
  celestrakCollector?: CelesTrakCollector;
  openSkyCollector?: OpenSkyCollector;
  aisStreamCollector?: AisStreamCollector;
  usgsCollector?: UsgsCollector;
}

const UINT32_CANONICAL_PATTERN = /^(0|[1-9]\d{0,9})$/;
const MAX_WS_CLIENT_PAYLOAD_BYTES = 4096;
const MAX_ERROR_MESSAGE_LENGTH = 256;

const HTTP_STATUS_LABELS: Record<number, string> = {
  400: 'Bad Request',
  404: 'Not Found',
  413: 'Payload Too Large',
  414: 'URI Too Long',
  415: 'Unsupported Media Type',
  426: 'Upgrade Required',
  500: 'Internal Server Error',
};

function sanitizeErrorMessage(raw: unknown): string {
  const text = typeof raw === 'string' && raw.length > 0 ? raw : 'Request failed';
  return text.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${text.slice(0, MAX_ERROR_MESSAGE_LENGTH)}...`
    : text;
}

function sendApiError(reply: FastifyReply, statusCode: number, message: string) {
  return reply.code(statusCode).send({
    statusCode,
    error: HTTP_STATUS_LABELS[statusCode] ?? 'Error',
    message: sanitizeErrorMessage(message),
  });
}

function parseTelemetryLayer(raw: unknown): TelemetryLayer | null {
  if (raw === 'flights' || raw === 'ships') return raw;
  return null;
}

function parseUint32Id(raw: unknown): number | null {
  if (typeof raw !== 'string' || !UINT32_CANONICAL_PATTERN.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_UINT32) return null;
  return parsed;
}

function toBinaryRecord(meta: EntityMetadata): BinaryEntityRecord {
  return {
    entityId: meta.entityId,
    lat: meta.lat,
    lon: meta.lon,
    alt: meta.alt,
    heading: meta.heading,
    speed: meta.speed,
  };
}

function mergeEntityMetadata(existing: EntityMetadata, incoming: EntityMetadata): EntityMetadata {
  return {
    ...incoming,
    id: incoming.entityId,
    name: incoming.name ?? existing.name,
    originCountry: incoming.originCountry ?? existing.originCountry,
    category: incoming.category ?? existing.category,
  };
}

export async function buildServer(
  options?: BuildServerOptions | null,
): Promise<FastifyInstance> {
  const safeOptions = options ?? {};
  const baseConfig = loadConfig();
  const config = normalizeServerConfig(safeOptions.config, baseConfig);
  const now = safeOptions.now ?? (() => Date.now());
  const enableUpstream =
    safeOptions.enableUpstream ?? (config.mode === 'live' || config.mode === 'hybrid');
  const autoStartLoops = safeOptions.autoStartLoops ?? true;

  const startedAtMs = now();
  const app = Fastify({
    logger: safeOptions.logger ?? false,
  });

  await app.register(cors, {
    origin: true,
    exposedHeaders: ['X-Meridian-Source', 'X-Meridian-Updated-At'],
  });
  await app.register(websocket, {
    options: {
      maxPayload: MAX_WS_CLIENT_PAYLOAD_BYTES,
    },
    preClose(done) {
      const server = this.websocketServer;
      if (server?.clients) {
        for (const client of server.clients) {
          try {
            client.terminate();
          } catch {
            // Ignore teardown errors
          }
        }
      }
      server.close(() => done());
    },
  });

  app.setErrorHandler((err, _request, reply) => {
    const fastifyErr = err as { statusCode?: number; message?: string };
    const statusCode =
      typeof fastifyErr.statusCode === 'number' &&
      fastifyErr.statusCode >= 400 &&
      fastifyErr.statusCode < 600
        ? fastifyErr.statusCode
        : 500;
    return sendApiError(reply, statusCode, fastifyErr.message ?? 'Internal Server Error');
  });

  app.setNotFoundHandler((request, reply) => {
    const safeUrl = sanitizeErrorMessage(request.url);
    return sendApiError(reply, 404, `Route ${request.method}:${safeUrl} not found.`);
  });

  const flightCache =
    safeOptions.flightCache ??
    new EntityCache<EntityMetadata>({
      ttlMs: config.flightTtlMs,
      now,
      merge: mergeEntityMetadata,
    });

  const shipCache =
    safeOptions.shipCache ??
    new EntityCache<EntityMetadata>({
      ttlMs: config.shipTtlMs,
      now,
      merge: mergeEntityMetadata,
    });

  const initialReplayMode: ReplayMode = config.mode === 'live' ? 'live' : 'replay';
  const replayManager =
    safeOptions.replayManager ??
    new ReplayManager({
      initialMode: initialReplayMode,
      recording: enableUpstream,
      now,
    });

  let activeServerMode: ServerMode = config.mode;

  const celestrak =
    safeOptions.celestrakCollector ??
    new CelesTrakCollector({
      minIntervalMs: config.celestrakMinIntervalMs,
      enableUpstream,
      cacheDir: config.cacheDir,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  const openSky =
    safeOptions.openSkyCollector ??
    new OpenSkyCollector({
      cache: flightCache,
      minIntervalMs: config.openSkyMinIntervalMs,
      enableUpstream,
      username: config.openSkyUsername,
      password: config.openSkyPassword,
      bbox: config.openSkyBbox,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  const aisStream =
    safeOptions.aisStreamCollector ??
    new AisStreamCollector({
      cache: shipCache,
      apiKey: config.aisStreamApiKey,
      enableUpstream,
      webSocketFactory: safeOptions.webSocketFactory,
      now,
    });

  const usgs =
    safeOptions.usgsCollector ??
    new UsgsCollector({
      minIntervalMs: config.usgsMinIntervalMs,
      enableUpstream,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  let lastFlightBroadcastIso: string | null = new Date(now()).toISOString();
  let lastShipBroadcastIso: string | null = new Date(now()).toISOString();

  const connectedClients = new Set<WsSocket>();

  function getActiveCounts() {
    const nowMs = now();
    const useReplay = activeServerMode === 'replay';
    const liveFlightCount = flightCache.activeCount(nowMs);
    const liveShipCount = shipCache.activeCount(nowMs);

    const flights = useReplay
      ? replayManager.getCurrentEntityCount('flights')
      : activeServerMode === 'hybrid' && liveFlightCount === 0
        ? replayManager.getCurrentEntityCount('flights')
        : liveFlightCount;

    const ships = useReplay
      ? replayManager.getCurrentEntityCount('ships')
      : activeServerMode === 'hybrid' && liveShipCount === 0
        ? replayManager.getCurrentEntityCount('ships')
        : liveShipCount;

    return {
      satellites: celestrak.getSnapshot().satelliteCount,
      flights,
      ships,
      earthquakes: usgs.getSnapshot().events.length,
    };
  }

  function buildStatusMessage(): WsStatusMessage {
    return {
      type: 'status',
      mode: activeServerMode,
      counts: getActiveCounts(),
      serverTimeMs: now(),
    };
  }

  function buildLayerBinaryFrame(layer: TelemetryLayer, advanceReplay: boolean): Buffer {
    const nowMs = now();
    const cache = layer === 'flights' ? flightCache : shipCache;

    if (activeServerMode === 'replay') {
      const bytes = advanceReplay
        ? replayManager.advanceFrameBinary(layer, nowMs)
        : replayManager.getCurrentFrameBinary(layer, nowMs);
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    const liveEntities = cache.values(nowMs);
    if (activeServerMode === 'hybrid' && liveEntities.length === 0) {
      const bytes = advanceReplay
        ? replayManager.advanceFrameBinary(layer, nowMs)
        : replayManager.getCurrentFrameBinary(layer, nowMs);
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    const frame = {
      version: BINARY_PROTOCOL_VERSION,
      layer,
      timestampMs: nowMs,
      entities: liveEntities.map(toBinaryRecord),
    };
    const encoded = encodeTelemetryFrame(frame);
    if (replayManager.isRecording() && liveEntities.length > 0) {
      replayManager.recordFrame(encoded, liveEntities);
    }
    return Buffer.from(encoded);
  }

  function sendSafe(socket: WsSocket, payload: string | Buffer): void {
    if (socket.readyState === socket.OPEN) {
      try {
        socket.send(payload);
      } catch {
        connectedClients.delete(socket);
      }
    }
  }

  function broadcastToAll(payload: string | Buffer): void {
    for (const client of connectedClients) {
      if (client.readyState !== client.OPEN) {
        connectedClients.delete(client);
        continue;
      }
      sendSafe(client, payload);
    }
  }

  function broadcastLayer(layer: TelemetryLayer): void {
    const nowIso = new Date(now()).toISOString();
    if (layer === 'flights') {
      lastFlightBroadcastIso = nowIso;
    } else {
      lastShipBroadcastIso = nowIso;
    }
    if (connectedClients.size === 0) return;
    const frameBuf = buildLayerBinaryFrame(layer, true);
    broadcastToAll(frameBuf);
  }

  // --- REST API Endpoints (SPEC Section 4.2) ---

  app.get('/', async () => ({
    service: 'meridian-server',
    status: 'ok',
    mode: activeServerMode,
    health: '/api/health',
    websocket: '/ws/telemetry',
    endpoints: {
      health: '/api/health',
      satellitesTle: '/api/satellites/tle',
      entityMetadata: '/api/entities/:layer/:id',
      earthquakes: '/api/earthquakes',
      replayStatus: '/api/replay/status',
      replayMode: '/api/replay/mode',
    },
  }));

  app.get('/api/health', async (): Promise<HealthResponse> => {
    const tleSnap = celestrak.getSnapshot();
    const eqSnap = usgs.getSnapshot();
    const isLiveOnly = activeServerMode === 'live';
    return {
      status: 'ok',
      mode: activeServerMode,
      uptimeSec: Math.max(0, Math.floor((now() - startedAtMs) / 1000)),
      counts: getActiveCounts(),
      lastUpdated: {
        satellites: tleSnap.updatedAt,
        flights: isLiveOnly
          ? openSky.getStatus().updatedAt
          : (openSky.getStatus().updatedAt ?? lastFlightBroadcastIso),
        ships: isLiveOnly
          ? aisStream.getStatus().updatedAt
          : (aisStream.getStatus().updatedAt ?? lastShipBroadcastIso),
        earthquakes: eqSnap.updatedAt,
      },
    };
  });

  app.get('/api/satellites/tle', async (_request, reply) => {
    const snap = await celestrak.refresh();
    reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('X-Meridian-Source', snap.source)
      .header('X-Meridian-Updated-At', snap.updatedAt);
    return snap.tleText;
  });

  app.get<{ Params: { layer: string; id: string } }>(
    '/api/entities/:layer/:id',
    async (request, reply) => {
      const layer = parseTelemetryLayer(request.params.layer);
      if (!layer) {
        return sendApiError(reply, 400, 'Invalid telemetry layer. Expected "flights" or "ships".');
      }

      const entityId = parseUint32Id(request.params.id);
      if (entityId === null) {
        return sendApiError(
          reply,
          400,
          'Invalid entity ID. Expected canonical unsigned 32-bit decimal integer (0..4294967295).',
        );
      }

      const nowMs = now();
      const cache = layer === 'flights' ? flightCache : shipCache;
      let metadata: EntityMetadataResponse | undefined;

      if (activeServerMode === 'replay') {
        metadata = replayManager.getEntityMetadata(layer, entityId);
      } else if (activeServerMode === 'live') {
        const liveItem = cache.get(entityId, nowMs);
        if (liveItem) {
          metadata = { ...liveItem, id: liveItem.entityId };
        }
      } else {
        // hybrid mode: live cache first, replay fallback when live cache is empty
        const liveItem = cache.get(entityId, nowMs);
        if (liveItem) {
          metadata = { ...liveItem, id: liveItem.entityId };
        } else if (cache.activeCount(nowMs) === 0) {
          metadata = replayManager.getEntityMetadata(layer, entityId);
        }
      }

      if (!metadata) {
        return sendApiError(reply, 404, `Entity ${entityId} not found in layer "${layer}".`);
      }

      return metadata;
    },
  );

  app.get('/api/earthquakes', async (): Promise<EarthquakesResponse> => {
    return usgs.refresh();
  });

  app.get('/api/replay/status', async (): Promise<ReplayStatusResponse> => {
    return replayManager.getStatus();
  });

  app.post<{ Body: { mode?: unknown } }>('/api/replay/mode', async (request, reply) => {
    const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
    if (
      typeof request.body === 'string' ||
      (contentType.length > 0 && !contentType.includes('application/json'))
    ) {
      return sendApiError(
        reply,
        415,
        'Unsupported Content-Type. Set header "Content-Type: application/json" with body { "mode": "live" | "replay" }.',
      );
    }

    const body = request.body;
    const requestedMode =
      body && typeof body === 'object' ? (body as { mode?: unknown }).mode : undefined;
    if (requestedMode !== 'live' && requestedMode !== 'replay') {
      return sendApiError(
        reply,
        400,
        'Invalid replay mode. Body must be { "mode": "live" | "replay" }.',
      );
    }

    const modeChanged = activeServerMode !== requestedMode;
    activeServerMode = requestedMode;
    replayManager.setRecording(requestedMode === 'live');
    const updatedStatus = replayManager.setMode(requestedMode);

    // Push immediate status & snapshot update when mode transitions
    if (modeChanged && connectedClients.size > 0) {
      broadcastToAll(JSON.stringify(buildStatusMessage()));
      broadcastToAll(buildLayerBinaryFrame('flights', false));
      broadcastToAll(buildLayerBinaryFrame('ships', false));
    }

    return updatedStatus;
  });

  // --- Binary WebSocket Telemetry Endpoint (SPEC Section 4.2) ---

  app.route({
    method: 'GET',
    url: '/ws/telemetry',
    handler: (_request, reply) => {
      return sendApiError(
        reply,
        426,
        'WebSocket upgrade required. Connect via ws://<host>/ws/telemetry.',
      );
    },
    wsHandler: (socket) => {
      connectedClients.add(socket);

      socket.on('close', () => {
        connectedClients.delete(socket);
      });
      socket.on('error', () => {
        connectedClients.delete(socket);
      });

      // Immediately push status envelope + latest binary snapshots for flights & ships
      sendSafe(socket, JSON.stringify(buildStatusMessage()));
      sendSafe(socket, buildLayerBinaryFrame('flights', false));
      sendSafe(socket, buildLayerBinaryFrame('ships', false));
    },
  });

  // --- Background Timers & Clean Teardown ---

  let flightBroadcastTimer: ReturnType<typeof setInterval> | null = null;
  let shipBroadcastTimer: ReturnType<typeof setInterval> | null = null;

  if (autoStartLoops) {
    const sweepIntervalMs = Math.min(30_000, Math.max(1000, Math.floor(config.flightTtlMs / 2)));
    flightCache.startSweepTimer(sweepIntervalMs);
    shipCache.startSweepTimer(Math.min(60_000, Math.max(1000, Math.floor(config.shipTtlMs / 4))));

    if (enableUpstream) {
      celestrak.start(config.celestrakMinIntervalMs);
      openSky.start(config.openSkyMinIntervalMs);
      aisStream.start();
      usgs.start(config.usgsMinIntervalMs);
    }

    flightBroadcastTimer = setInterval(() => {
      if (activeServerMode !== 'replay' && enableUpstream) {
        void openSky.refresh().then(() => broadcastLayer('flights'));
      } else {
        broadcastLayer('flights');
      }
    }, config.flightBroadcastIntervalMs);
    if (typeof flightBroadcastTimer.unref === 'function') {
      flightBroadcastTimer.unref();
    }

    shipBroadcastTimer = setInterval(() => {
      broadcastLayer('ships');
    }, config.shipBroadcastIntervalMs);
    if (typeof shipBroadcastTimer.unref === 'function') {
      shipBroadcastTimer.unref();
    }
  }

  app.addHook('onClose', async () => {
    if (flightBroadcastTimer !== null) {
      clearInterval(flightBroadcastTimer);
      flightBroadcastTimer = null;
    }
    if (shipBroadcastTimer !== null) {
      clearInterval(shipBroadcastTimer);
      shipBroadcastTimer = null;
    }
    flightCache.stopSweepTimer();
    shipCache.stopSweepTimer();
    celestrak.stop();
    openSky.stop();
    aisStream.stop();
    usgs.stop();

    if (config.cacheDir && replayManager.hasRecordedFrames()) {
      try {
        replayManager.saveToFile(resolve(config.cacheDir, 'replay-rolling.mrrp'));
      } catch {
        // Non-fatal persistence failure on shutdown
      }
    }

    for (const client of connectedClients) {
      try {
        client.terminate();
      } catch {
        // Ignore teardown errors
      }
    }
    connectedClients.clear();
  });

  return app;
}
