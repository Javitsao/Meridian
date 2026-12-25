import { resolve } from 'node:path';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import {
  BINARY_PROTOCOL_VERSION,
  MAX_UINT32,
  encodeTelemetryFrame,
  type BinaryEntityRecord,
  type EarthquakesResponse,
  type EntityIndexResponse,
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
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

const HTTP_STATUS_LABELS: Record<number, string> = {
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  413: 'Payload Too Large',
  414: 'URI Too Long',
  415: 'Unsupported Media Type',
  426: 'Upgrade Required',
  500: 'Internal Server Error',
};

const KNOWN_ROUTE_ALLOWED_METHODS: ReadonlyArray<{
  match: (pathname: string) => boolean;
  allow: string;
  hint?: string;
}> = [
  { match: (p) => p === '/', allow: 'GET' },
  { match: (p) => p === '/api/health', allow: 'GET' },
  { match: (p) => p === '/api/satellites/tle', allow: 'GET' },
  { match: (p) => p === '/api/earthquakes', allow: 'GET' },
  { match: (p) => p === '/api/entities/index', allow: 'GET' },
  { match: (p) => /^\/api\/entities\/[^/]+\/[^/]+$/.test(p), allow: 'GET' },
  { match: (p) => p === '/api/replay/status', allow: 'GET' },
  {
    match: (p) => p === '/api/replay/mode',
    allow: 'POST',
    hint: 'Use POST with "Content-Type: application/json" and body { "mode": "live" | "replay" | "hybrid" }.',
  },
  { match: (p) => p === '/ws/telemetry', allow: 'GET' },
];

const UNSUPPORTED_MEDIA_TYPE_MESSAGE =
  'Unsupported Content-Type. Set header "Content-Type: application/json" with body { "mode": "live" | "replay" | "hybrid" }.';

function isOriginAllowed(origin: string | undefined, extraAllowedOrigins: readonly string[]): boolean {
  if (origin === undefined) return true; // Same-origin / CLI / server-to-server requests without Origin header
  const trimmed = origin.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    // Reject explicit port 0 (URL parser normalizes valid ports 1..65535 and throws for > 65535)
    if (parsed.port === '0' || /:0(?:$|[/?#])/.test(trimmed)) return false;
    if (parsed.username || parsed.password) return false;
    const hostname = parsed.hostname.toLowerCase();
    if (LOOPBACK_HOSTNAMES.has(hostname)) return true;
    return extraAllowedOrigins.includes(parsed.origin);
  } catch {
    return false;
  }
}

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
    routerOptions: {
      ignoreTrailingSlash: true,
    },
    frameworkErrors: (err, _request, reply) => {
      const code = (err as { code?: string }).code;
      if (code === 'FST_ERR_MAX_PARAM_LENGTH') {
        return sendApiError(
          reply,
          414,
          'Path parameter exceeds maximum allowed length (100 characters).',
        );
      }
      if (code === 'FST_ERR_BAD_URL') {
        return sendApiError(reply, 400, 'Malformed URL path encoding.');
      }
      const statusCode =
        typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
          ? err.statusCode
          : 500;
      return sendApiError(reply, statusCode, err.message ?? 'Internal Server Error');
    },
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      callback(null, isOriginAllowed(origin, config.corsOrigins));
    },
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
    const fastifyErr = err as { statusCode?: number; code?: string; message?: string };
    if (fastifyErr.code === 'FST_ERR_MAX_PARAM_LENGTH') {
      return sendApiError(
        reply,
        414,
        'Path parameter exceeds maximum allowed length (100 characters).',
      );
    }
    if (fastifyErr.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || fastifyErr.statusCode === 415) {
      return sendApiError(reply, 415, UNSUPPORTED_MEDIA_TYPE_MESSAGE);
    }
    const statusCode =
      typeof fastifyErr.statusCode === 'number' &&
      fastifyErr.statusCode >= 400 &&
      fastifyErr.statusCode < 600
        ? fastifyErr.statusCode
        : 500;
    return sendApiError(reply, statusCode, fastifyErr.message ?? 'Internal Server Error');
  });

  app.setNotFoundHandler((request, reply) => {
    const rawPath = request.url.split('?')[0] ?? '/';
    const normalizedPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
    const knownRoute = KNOWN_ROUTE_ALLOWED_METHODS.find((r) => r.match(normalizedPath));
    if (knownRoute && request.method.toUpperCase() !== knownRoute.allow) {
      reply.header('Allow', knownRoute.allow);
      const detail = knownRoute.hint
        ? ` ${knownRoute.hint}`
        : ` Allowed method: ${knownRoute.allow}.`;
      return sendApiError(
        reply,
        405,
        `Method ${request.method} not allowed for ${normalizedPath}.${detail}`,
      );
    }

    const safeUrl = sanitizeErrorMessage(request.url);
    return sendApiError(
      reply,
      404,
      `Route ${request.method}:${safeUrl} not found. See GET / for available endpoints.`,
    );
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

  let lastReplayFlightUpdateIso: string = new Date(now()).toISOString();
  let lastReplayShipUpdateIso: string = new Date(now()).toISOString();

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
    const nowMs = now();
    const cache = layer === 'flights' ? flightCache : shipCache;
    const isUsingReplay =
      activeServerMode === 'replay' ||
      (activeServerMode === 'hybrid' && cache.activeCount(nowMs) === 0);

    if (isUsingReplay) {
      const nowIso = new Date(nowMs).toISOString();
      if (layer === 'flights') {
        lastReplayFlightUpdateIso = nowIso;
      } else {
        lastReplayShipUpdateIso = nowIso;
      }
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
      entityIndex: '/api/entities/index',
      entityMetadata: '/api/entities/:layer/:id',
      earthquakes: '/api/earthquakes',
      replayStatus: '/api/replay/status',
      replayMode: '/api/replay/mode',
      websocket: '/ws/telemetry',
    },
    methods: {
      health: 'GET',
      satellitesTle: 'GET',
      entityIndex: 'GET',
      entityMetadata: 'GET',
      earthquakes: 'GET',
      replayStatus: 'GET',
      replayMode: 'POST',
      websocket: 'WS',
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
          : (openSky.getStatus().updatedAt ?? lastReplayFlightUpdateIso),
        ships: isLiveOnly
          ? aisStream.getStatus().updatedAt
          : (aisStream.getStatus().updatedAt ?? lastReplayShipUpdateIso),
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

  app.get('/api/entities/index', async (_request, reply): Promise<EntityIndexResponse> => {
    const nowMs = now();
    const resolveLayerMeta = (layer: TelemetryLayer): EntityMetadata[] => {
      const cache = layer === 'flights' ? flightCache : shipCache;
      if (activeServerMode === 'replay') {
        return replayManager.getAllEntityMetadata(layer);
      }
      const liveValues = cache.values(nowMs);
      if (activeServerMode === 'hybrid' && liveValues.length === 0) {
        return replayManager.getAllEntityMetadata(layer);
      }
      return liveValues;
    };

    const isLiveOnly = activeServerMode === 'live';
    const flightsUpdatedIso = isLiveOnly
      ? openSky.getStatus().updatedAt
      : (openSky.getStatus().updatedAt ?? lastReplayFlightUpdateIso);
    const shipsUpdatedIso = isLiveOnly
      ? aisStream.getStatus().updatedAt
      : (aisStream.getStatus().updatedAt ?? lastReplayShipUpdateIso);

    let latestUpdatedIso: string | null = null;
    if (flightsUpdatedIso && shipsUpdatedIso) {
      latestUpdatedIso =
        Date.parse(flightsUpdatedIso) >= Date.parse(shipsUpdatedIso)
          ? flightsUpdatedIso
          : shipsUpdatedIso;
    } else {
      latestUpdatedIso = flightsUpdatedIso ?? shipsUpdatedIso ?? null;
    }

    const hasLiveEntities = flightCache.activeCount(nowMs) > 0 || shipCache.activeCount(nowMs) > 0;
    const source =
      activeServerMode === 'live'
        ? 'live'
        : activeServerMode === 'hybrid' && hasLiveEntities
          ? 'live'
          : 'fallback';

    reply.header('X-Meridian-Source', source);
    if (latestUpdatedIso) {
      reply.header('X-Meridian-Updated-At', latestUpdatedIso);
    }

    return {
      flights: resolveLayerMeta('flights').map((m) => ({
        entityId: m.entityId,
        callsign: m.callsign,
        name: m.name,
      })),
      ships: resolveLayerMeta('ships').map((m) => ({
        entityId: m.entityId,
        callsign: m.callsign,
        name: m.name,
      })),
    };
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
          'Invalid entity ID. Expected canonical unsigned 32-bit decimal integer (0..4294967295). Look up active IDs via GET /api/entities/index.',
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
        return sendApiError(
          reply,
          404,
          `Entity ${entityId} not found in layer "${layer}". Look up active IDs via GET /api/entities/index.`,
        );
      }

      return metadata;
    },
  );

  app.get('/api/earthquakes', async (_request, reply): Promise<EarthquakesResponse> => {
    const snap = await usgs.refresh();
    reply
      .header('X-Meridian-Source', snap.source)
      .header('X-Meridian-Updated-At', snap.updatedAt);
    return snap;
  });

  app.get('/api/replay/status', async (): Promise<ReplayStatusResponse> => {
    return {
      ...replayManager.getStatus(),
      serverMode: activeServerMode,
    };
  });

  app.post<{ Body: { mode?: unknown } }>('/api/replay/mode', async (request, reply) => {
    const originHeader = request.headers.origin;
    if (originHeader !== undefined && !isOriginAllowed(originHeader, config.corsOrigins)) {
      return sendApiError(reply, 403, 'Cross-origin mode changes are forbidden for this Origin.');
    }

    const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
    if (!contentType.includes('application/json')) {
      return sendApiError(reply, 415, UNSUPPORTED_MEDIA_TYPE_MESSAGE);
    }

    const body = request.body;
    const requestedMode =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as { mode?: unknown }).mode
        : undefined;
    if (requestedMode !== 'live' && requestedMode !== 'replay' && requestedMode !== 'hybrid') {
      return sendApiError(
        reply,
        400,
        'Invalid replay mode. Body must be { "mode": "live" | "replay" | "hybrid" }.',
      );
    }

    const modeChanged = activeServerMode !== requestedMode;
    activeServerMode = requestedMode;
    const nextReplayMode: ReplayMode = requestedMode === 'live' ? 'live' : 'replay';
    const updatedStatus = replayManager.setMode(nextReplayMode);
    // Keep recording enabled in both 'live' and 'hybrid' modes (after setMode which disables it for 'replay')
    replayManager.setRecording(requestedMode !== 'replay');
    const finalStatus: ReplayStatusResponse = {
      ...updatedStatus,
      recording: replayManager.isRecording(),
      serverMode: activeServerMode,
    };

    if (requestedMode === 'replay' || requestedMode === 'hybrid') {
      const switchIso = new Date(now()).toISOString();
      lastReplayFlightUpdateIso = switchIso;
      lastReplayShipUpdateIso = switchIso;
    }

    // Push immediate status & snapshot update when mode transitions
    if (modeChanged && connectedClients.size > 0) {
      broadcastToAll(JSON.stringify(buildStatusMessage()));
      broadcastToAll(buildLayerBinaryFrame('flights', false));
      broadcastToAll(buildLayerBinaryFrame('ships', false));
    }

    return finalStatus;
  });

  // --- Binary WebSocket Telemetry Endpoint (SPEC Section 4.2) ---

  app.route({
    method: 'GET',
    url: '/ws/telemetry',
    handler: (_request, reply) => {
      reply.header('Upgrade', 'websocket');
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
