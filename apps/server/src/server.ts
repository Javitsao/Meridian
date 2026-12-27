import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import {
  BINARY_PROTOCOL_VERSION,
  DEFAULT_HISTORY_MAX_DRIFT_MS,
  MAX_UINT32,
  encodeTelemetryFrame,
  type BinaryEntityRecord,
  type EarthquakesResponse,
  type EntityIndexResponse,
  type EntityMetadata,
  type EntityMetadataResponse,
  type EntityTrackPoint,
  type EntityTrackResponse,
  type GeoTimezoneResponse,
  type HealthResponse,
  type HistoricalEarthquakesResponse,
  type HistorySnapshotResponse,
  type HistoryStatusResponse,
  type ReplayMode,
  type ReplayStatusResponse,
  type ServerMode,
  type SubmarineCableDetailResponse,
  type SubmarineCableLandingPoint,
  type TelemetryLayer,
  type WsStatusMessage,
} from '@meridian/shared';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { WebSocket as WsSocket } from '@fastify/websocket';
import { EntityCache } from './cache/entityCache.js';
import { AircraftEnricher } from './collectors/aircraftEnricher.js';
import { AisStreamCollector } from './collectors/aisstream.js';
import { CelesTrakCollector } from './collectors/celestrak.js';
import { GeoTimezoneResolver } from './collectors/geoTimezone.js';
import { OpenSkyCollector } from './collectors/opensky.js';
import { OpenWatersCollector } from './collectors/openwaters.js';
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
  openWatersCollector?: OpenWatersCollector;
  aisStreamCollector?: AisStreamCollector;
  usgsCollector?: UsgsCollector;
  aircraftEnricher?: AircraftEnricher;
  geoTimezoneResolver?: GeoTimezoneResolver;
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
  { match: (p) => p === '/api/geo/timezone', allow: 'GET' },
  { match: (p) => p === '/api/satellites/tle', allow: 'GET' },
  { match: (p) => p === '/api/earthquakes', allow: 'GET' },
  { match: (p) => p === '/api/entities/index', allow: 'GET' },
  { match: (p) => /^\/api\/entities\/[^/]+\/[^/]+\/track$/.test(p), allow: 'GET' },
  { match: (p) => /^\/api\/entities\/[^/]+\/[^/]+$/.test(p), allow: 'GET' },
  { match: (p) => /^\/api\/cables\/[^/]+$/.test(p), allow: 'GET' },
  { match: (p) => p === '/api/history/status', allow: 'GET' },
  { match: (p) => p === '/api/history/snapshot', allow: 'GET' },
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

const MAX_HISTORICAL_FUTURE_SKEW_MS = 5 * 60 * 1000;
const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const COMPRESS_MIN_BYTES = 2048;

function daysInUtcMonth(year: number, month: number): number {
  if (month === 2) {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return isLeap ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function parseEpochMsParam(raw: unknown, nowMs: number): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let parsed: number;
  if (/^-?\d+$/.test(trimmed)) {
    parsed = Number(trimmed);
  } else if (/^-?\d+\.\d+$/.test(trimmed)) {
    return null;
  } else {
    // Reject nonexistent ISO-8601 calendar dates (e.g. 2026-02-29, 2026-02-30) that Date.parse silently rolls over
    const isoDatePrefix = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(trimmed);
    if (isoDatePrefix) {
      const year = Number.parseInt(isoDatePrefix[1]!, 10);
      const month = Number.parseInt(isoDatePrefix[2]!, 10);
      const day = Number.parseInt(isoDatePrefix[3]!, 10);
      if (month < 1 || month > 12 || day < 1 || day > daysInUtcMonth(year, month)) {
        return null;
      }
    }
    parsed = Date.parse(trimmed);
  }
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > nowMs + MAX_HISTORICAL_FUTURE_SKEW_MS) {
    return null;
  }
  return Math.round(parsed);
}

function parseBoundedIntParam(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^(0|[1-9]\d*)$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function parseOptionalBooleanParam(
  raw: unknown,
  defaultValue = false,
): { ok: true; value: boolean } | { ok: false } {
  if (raw === undefined) return { ok: true, value: defaultValue };
  if (typeof raw !== 'string') return { ok: false };
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return { ok: true, value: true };
  if (normalized === 'false' || normalized === '0') return { ok: true, value: false };
  return { ok: false };
}

function negotiateCompressionEncoding(acceptEncodingHeader: unknown): 'br' | 'gzip' | null {
  if (typeof acceptEncodingHeader !== 'string' || acceptEncodingHeader.trim().length === 0) {
    return null;
  }
  let brQ = 0;
  let gzipQ = 0;
  for (const part of acceptEncodingHeader.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';');
    if (!rawName) continue;
    let q = 1;
    for (const p of params) {
      const m = /^q\s*=\s*([0-9.]+)$/.exec(p.trim());
      if (m) {
        const parsedQ = Number(m[1]);
        if (Number.isFinite(parsedQ)) q = parsedQ;
      }
    }
    if (rawName === 'br') brQ = Math.max(brQ, q);
    else if (rawName === 'gzip') gzipQ = Math.max(gzipQ, q);
  }
  if (brQ <= 0 && gzipQ <= 0) return null;
  return brQ >= gzipQ ? 'br' : 'gzip';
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
    verticalRateMs: incoming.verticalRateMs ?? existing.verticalRateMs,
    baroAltitudeM: incoming.baroAltitudeM ?? existing.baroAltitudeM,
    geoAltitudeM: incoming.geoAltitudeM ?? existing.geoAltitudeM,
    squawk: incoming.squawk ?? existing.squawk,
    onGround: incoming.onGround ?? existing.onGround,
    aircraftType: incoming.aircraftType ?? existing.aircraftType,
    aircraftModel: incoming.aircraftModel ?? existing.aircraftModel,
    registration: incoming.registration ?? existing.registration,
    airline: incoming.airline ?? existing.airline,
    airlineIcao: incoming.airlineIcao ?? existing.airlineIcao,
    airlineIata: incoming.airlineIata ?? existing.airlineIata,
    flightNumber: incoming.flightNumber ?? existing.flightNumber,
    routeOrigin: incoming.routeOrigin ?? existing.routeOrigin,
    routeDestination: incoming.routeDestination ?? existing.routeDestination,
    destination: incoming.destination ?? existing.destination,
    draughtM: incoming.draughtM ?? existing.draughtM,
    lengthM: incoming.lengthM ?? existing.lengthM,
    beamM: incoming.beamM ?? existing.beamM,
    navStatus: incoming.navStatus ?? existing.navStatus,
  };
}

const CABLE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_CABLE_SLUG_LENGTH = 100;
const MAX_CABLE_DETAIL_CACHE = 256;
const MAX_CABLE_NEGATIVE_CACHE = 512;
const CABLE_NEGATIVE_404_TTL_MS = 10 * 60 * 1000;
const CABLE_NEGATIVE_ERR_TTL_MS = 60 * 1000;

export async function buildServer(
  options?: BuildServerOptions | null,
): Promise<FastifyInstance> {
  const safeOptions = options ?? {};
  const baseConfig = loadConfig();
  const config = normalizeServerConfig(safeOptions.config, baseConfig);
  const now = safeOptions.now ?? (() => Date.now());
  const upstreamLockedOff = safeOptions.enableUpstream === false;
  let upstreamActive =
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

  // Zero-dependency HTTP response compression (br / gzip) for large JSON/text payloads (e.g. /api/history/snapshot, /api/satellites/tle)
  app.addHook('onSend', async (request, reply, payload) => {
    if (
      payload === null ||
      payload === undefined ||
      reply.statusCode < 200 ||
      reply.statusCode === 204 ||
      reply.statusCode === 304 ||
      reply.getHeader('content-encoding')
    ) {
      return payload;
    }
    const contentType = String(reply.getHeader('content-type') ?? '').toLowerCase();
    if (!contentType.includes('application/json') && !contentType.startsWith('text/')) {
      return payload;
    }
    const rawBuf =
      typeof payload === 'string'
        ? Buffer.from(payload, 'utf8')
        : Buffer.isBuffer(payload)
          ? payload
          : null;
    if (!rawBuf || rawBuf.byteLength < COMPRESS_MIN_BYTES) {
      return payload;
    }

    const existingVary = String(reply.getHeader('vary') ?? '');
    if (!existingVary.toLowerCase().includes('accept-encoding')) {
      reply.header('Vary', existingVary ? `${existingVary}, Accept-Encoding` : 'Accept-Encoding');
    }

    const encoding = negotiateCompressionEncoding(request.headers['accept-encoding']);
    if (!encoding) return payload;

    const compressed =
      encoding === 'br'
        ? await brotliCompressAsync(rawBuf, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
          })
        : await gzipAsync(rawBuf, { level: 6 });

    reply.header('Content-Encoding', encoding);
    reply.removeHeader('content-length');
    return compressed;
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
      maxDurationMs: config.historyMaxDurationMs,
      recording: upstreamActive,
      now,
    });

  if (config.cacheDir && !safeOptions.replayManager) {
    const archivePath = resolve(config.cacheDir, 'replay-rolling.mrrp');
    const metaPath = resolve(config.cacheDir, 'replay-metadata.json');
    if (existsSync(archivePath)) {
      try {
        replayManager.loadFromFile(archivePath);
        replayManager.loadMetadataFromFile(metaPath);
        if (config.mode === 'replay') {
          replayManager.setPlaybackSource('bundled');
        }
      } catch {
        // Non-fatal startup archive load failure
      }
    }
  }

  let activeServerMode: ServerMode = config.mode;

  const celestrak =
    safeOptions.celestrakCollector ??
    new CelesTrakCollector({
      minIntervalMs: config.celestrakMinIntervalMs,
      enableUpstream: upstreamActive,
      cacheDir: config.cacheDir,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  const openSky =
    safeOptions.openSkyCollector ??
    new OpenSkyCollector({
      cache: flightCache,
      minIntervalMs: config.openSkyMinIntervalMs,
      enableUpstream: upstreamActive,
      username: config.openSkyUsername,
      password: config.openSkyPassword,
      bbox: config.openSkyBbox,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  const openWaters =
    safeOptions.openWatersCollector ??
    new OpenWatersCollector({
      cache: shipCache,
      apiKey: config.openWatersApiKey,
      minIntervalMs: config.openWatersMinIntervalMs,
      enableUpstream: upstreamActive,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  const aisStream =
    safeOptions.aisStreamCollector ??
    new AisStreamCollector({
      cache: shipCache,
      apiKey: config.aisStreamApiKey,
      enableUpstream: upstreamActive,
      webSocketFactory: safeOptions.webSocketFactory,
      now,
    });

  const usgs =
    safeOptions.usgsCollector ??
    new UsgsCollector({
      minIntervalMs: config.usgsMinIntervalMs,
      enableUpstream: upstreamActive,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  const aircraftEnricher =
    safeOptions.aircraftEnricher ??
    new AircraftEnricher({
      enableUpstream: upstreamActive,
      airlabsApiKey: config.airlabsApiKey,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  const geoTimezone =
    safeOptions.geoTimezoneResolver ??
    new GeoTimezoneResolver({
      enableUpstream: upstreamActive,
      fetchFn: safeOptions.fetchFn,
      now,
    });

  let lastReplayFlightUpdateMs: number = startedAtMs;
  let lastReplayShipUpdateMs: number = startedAtMs;
  let lastReplayFlightUpdateIso: string = new Date(startedAtMs).toISOString();
  let lastReplayShipUpdateIso: string = new Date(startedAtMs).toISOString();
  let historyDirtySinceSave = false;
  const cableDetailCache = new Map<string, SubmarineCableDetailResponse>();
  const cableNegativeCache = new Map<string, number>();
  const cableInFlight = new Map<string, Promise<SubmarineCableDetailResponse>>();
  const cableFetchFn: FetchLike | null =
    safeOptions.fetchFn ??
    (typeof globalThis.fetch === 'function' ? (globalThis.fetch as unknown as FetchLike) : null);

  const connectedClients = new Set<WsSocket>();

  function getLatestShipsUpdatedIso(): string | null {
    const owIso = openWaters.getStatus().updatedAt;
    const aisIso = aisStream.getStatus().updatedAt;
    if (owIso && aisIso) {
      return Date.parse(owIso) >= Date.parse(aisIso) ? owIso : aisIso;
    }
    return owIso ?? aisIso ?? null;
  }

  function persistHistoryArchive(): void {
    if (!config.cacheDir || !replayManager.hasRecordedFrames() || !historyDirtySinceSave) return;
    try {
      replayManager.saveToFile(resolve(config.cacheDir, 'replay-rolling.mrrp'));
      replayManager.saveMetadataToFile(resolve(config.cacheDir, 'replay-metadata.json'));
      historyDirtySinceSave = false;
    } catch {
      // Non-fatal persistence failure
    }
  }

  function getActiveTleSnapshot() {
    return activeServerMode === 'replay'
      ? celestrak.getBundledSnapshot()
      : celestrak.getSnapshot();
  }

  function getActiveEarthquakeSnapshot() {
    return activeServerMode === 'replay'
      ? usgs.getBundledSnapshot()
      : usgs.getSnapshot();
  }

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
      satellites: getActiveTleSnapshot().satelliteCount,
      flights,
      ships,
      earthquakes: getActiveEarthquakeSnapshot().events.length,
    };
  }

  function resolveEffectiveStreamSource(nowMs: number): ReplayMode {
    if (activeServerMode === 'replay') return 'replay';
    if (activeServerMode === 'live') return 'live';
    const hasLive =
      flightCache.activeCount(nowMs) > 0 || shipCache.activeCount(nowMs) > 0;
    return hasLive ? 'live' : 'replay';
  }

  function buildStatusMessage(): WsStatusMessage {
    return {
      type: 'status',
      mode: activeServerMode,
      upstreamEnabled: upstreamActive,
      counts: getActiveCounts(),
      serverTimeMs: now(),
    };
  }

  function getLastLayerTimestampMs(layer: TelemetryLayer, fallbackMs: number): number {
    if (activeServerMode === 'replay') {
      return layer === 'flights' ? lastReplayFlightUpdateMs : lastReplayShipUpdateMs;
    }
    const statusIso =
      layer === 'flights' ? openSky.getStatus().updatedAt : getLatestShipsUpdatedIso();
    if (statusIso) {
      const parsed = Date.parse(statusIso);
      if (Number.isFinite(parsed)) return parsed;
    }
    if (activeServerMode === 'hybrid') {
      return layer === 'flights' ? lastReplayFlightUpdateMs : lastReplayShipUpdateMs;
    }
    return fallbackMs;
  }

  function buildLayerBinaryFrame(
    layer: TelemetryLayer,
    advanceReplay: boolean,
    recordIfLive = true,
  ): Buffer {
    const nowMs = now();
    const cache = layer === 'flights' ? flightCache : shipCache;
    const frameTimestampMs = advanceReplay ? nowMs : getLastLayerTimestampMs(layer, nowMs);

    if (activeServerMode === 'replay') {
      const bytes = advanceReplay
        ? replayManager.advanceFrameBinary(layer, nowMs)
        : replayManager.getCurrentFrameBinary(layer, frameTimestampMs);
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    const liveEntities = cache.values(nowMs);
    if (activeServerMode === 'hybrid' && liveEntities.length === 0) {
      const bytes = advanceReplay
        ? replayManager.advanceFrameBinary(layer, nowMs)
        : replayManager.getCurrentFrameBinary(layer, frameTimestampMs);
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    const liveFrameTs = advanceReplay ? nowMs : getLastLayerTimestampMs(layer, nowMs);
    const frame = {
      version: BINARY_PROTOCOL_VERSION,
      layer,
      timestampMs: liveFrameTs,
      entities: liveEntities.map(toBinaryRecord),
    };
    const encoded = encodeTelemetryFrame(frame);
    if (recordIfLive && replayManager.isRecording() && upstreamActive && liveEntities.length > 0) {
      replayManager.recordFrame(encoded, liveEntities);
      historyDirtySinceSave = true;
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
    const liveEntities = cache.values(nowMs);
    const isUsingReplay =
      activeServerMode === 'replay' ||
      (activeServerMode === 'hybrid' && liveEntities.length === 0);

    if (isUsingReplay) {
      const nowIso = new Date(nowMs).toISOString();
      if (layer === 'flights') {
        lastReplayFlightUpdateMs = nowMs;
        lastReplayFlightUpdateIso = nowIso;
      } else {
        lastReplayShipUpdateMs = nowMs;
        lastReplayShipUpdateIso = nowIso;
      }
    } else if (replayManager.isRecording() && upstreamActive && liveEntities.length > 0) {
      // Continuously record real live history even when zero WebSocket clients are connected
      const encoded = encodeTelemetryFrame({
        version: BINARY_PROTOCOL_VERSION,
        layer,
        timestampMs: nowMs,
        entities: liveEntities.map(toBinaryRecord),
      });
      replayManager.recordFrame(encoded, liveEntities);
      historyDirtySinceSave = true;
    }

    if (connectedClients.size === 0) return;
    const frameBuf = buildLayerBinaryFrame(layer, true, false);
    broadcastToAll(frameBuf);
  }

  // --- REST API Endpoints (SPEC Section 4.2) ---

  app.get('/', async () => ({
    service: 'meridian-server',
    status: 'ok',
    mode: activeServerMode,
    upstreamEnabled: upstreamActive,
    health: '/api/health',
    websocket: '/ws/telemetry',
    binaryProtocol: {
      magic: '0x4D52',
      version: BINARY_PROTOCOL_VERSION,
      endianness: 'little',
      headerBytes: 16,
      recordBytes: 24,
      layers: { flights: 1, ships: 2 },
    },
    endpoints: {
      health: '/api/health',
      geoTimezone: '/api/geo/timezone',
      satellitesTle: '/api/satellites/tle',
      entityIndex: '/api/entities/index',
      entityMetadata: '/api/entities/:layer/:id',
      entityTrack: '/api/entities/:layer/:id/track',
      cableDetail: '/api/cables/:id',
      earthquakes: '/api/earthquakes',
      historyStatus: '/api/history/status',
      historySnapshot: '/api/history/snapshot',
      replayStatus: '/api/replay/status',
      replayMode: '/api/replay/mode',
      websocket: '/ws/telemetry',
    },
    methods: {
      health: 'GET',
      geoTimezone: 'GET',
      satellitesTle: 'GET',
      entityIndex: 'GET',
      entityMetadata: 'GET',
      entityTrack: 'GET',
      cableDetail: 'GET',
      earthquakes: 'GET',
      historyStatus: 'GET',
      historySnapshot: 'GET',
      replayStatus: 'GET',
      replayMode: 'POST',
      websocket: 'WS',
    },
  }));

  app.get('/api/health', async (): Promise<HealthResponse> => {
    const tleSnap = getActiveTleSnapshot();
    const eqSnap = getActiveEarthquakeSnapshot();
    const isLiveOnly = activeServerMode === 'live';
    const isReplayOnly = activeServerMode === 'replay';
    return {
      status: 'ok',
      mode: activeServerMode,
      upstreamEnabled: upstreamActive,
      uptimeSec: Math.max(0, Math.floor((now() - startedAtMs) / 1000)),
      counts: getActiveCounts(),
      lastUpdated: {
        satellites: tleSnap.updatedAt,
        flights: isLiveOnly
          ? openSky.getStatus().updatedAt
          : isReplayOnly
            ? lastReplayFlightUpdateIso
            : (openSky.getStatus().updatedAt ?? lastReplayFlightUpdateIso),
        ships: isLiveOnly
          ? getLatestShipsUpdatedIso()
          : isReplayOnly
            ? lastReplayShipUpdateIso
            : (getLatestShipsUpdatedIso() ?? lastReplayShipUpdateIso),
        earthquakes: eqSnap.updatedAt,
      },
    };
  });

  app.get('/api/geo/timezone', async (request, reply): Promise<GeoTimezoneResponse> => {
    const xff = request.headers['x-forwarded-for'];
    const forwardedIp =
      typeof xff === 'string' ? xff.split(',')[0]?.trim() : Array.isArray(xff) ? xff[0]?.trim() : undefined;
    const rawIp = forwardedIp || request.ip;
    const result = await geoTimezone.resolve(rawIp);
    reply
      .header('X-Meridian-Source', result.source === 'ip' ? 'live' : result.source)
      .header(
        'Cache-Control',
        result.timeZone ? 'private, max-age=1800' : 'no-store',
      );
    return result;
  });

  app.get('/api/satellites/tle', async (request, reply) => {
    const snap =
      activeServerMode === 'replay'
        ? celestrak.getBundledSnapshot()
        : await celestrak.refresh();
    const etag = `"tle-${snap.source}-${snap.satelliteCount}-${createHash('sha1').update(snap.tleText).digest('hex').slice(0, 12)}"`;
    reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('X-Meridian-Source', snap.source)
      .header('X-Meridian-Updated-At', snap.updatedAt)
      .header('Cache-Control', 'public, max-age=60')
      .header('ETag', etag);

    const ifNoneMatch = request.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string') {
      const candidates = ifNoneMatch
        .split(',')
        .map((tag) => tag.trim().replace(/^W\//i, ''));
      if (candidates.includes('*') || candidates.includes(etag)) {
        return reply.code(304).send();
      }
    }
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
    const isReplayOnly = activeServerMode === 'replay';
    const flightsUpdatedIso = isLiveOnly
      ? openSky.getStatus().updatedAt
      : isReplayOnly
        ? lastReplayFlightUpdateIso
        : (openSky.getStatus().updatedAt ?? lastReplayFlightUpdateIso);
    const shipsUpdatedIso = isLiveOnly
      ? getLatestShipsUpdatedIso()
      : isReplayOnly
        ? lastReplayShipUpdateIso
        : (getLatestShipsUpdatedIso() ?? lastReplayShipUpdateIso);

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

  app.get<{
    Params: { layer: string; id: string };
    Querystring: { includeHistory?: string };
  }>(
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

      const parsedIncludeHistory = parseOptionalBooleanParam(request.query?.includeHistory, false);
      if (!parsedIncludeHistory.ok) {
        return sendApiError(
          reply,
          400,
          'Invalid "includeHistory" query parameter. Expected a single boolean value ("true" or "false").',
        );
      }
      const includeHistory = parsedIncludeHistory.value;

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

      // Only consult archived historical metadata when caller explicitly opts in (?includeHistory=true)
      // so expired live entities strictly return HTTP 404 per AC-10.
      if (!metadata && includeHistory) {
        metadata = replayManager.getRecordedEntityMetadata(layer, entityId);
      }

      if (!metadata) {
        return sendApiError(
          reply,
          404,
          `Entity ${entityId} not found in layer "${layer}". Look up active IDs via GET /api/entities/index (or pass ?includeHistory=true for archived historical records).`,
        );
      }

      if (layer === 'flights') {
        const enriched = await aircraftEnricher.enrichFlight(metadata);
        metadata = { ...enriched, id: enriched.entityId };
      }

      return metadata;
    },
  );

  app.get<{ Params: { layer: string; id: string } }>(
    '/api/entities/:layer/:id/track',
    async (request, reply): Promise<EntityTrackResponse> => {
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
      const liveItem = activeServerMode === 'replay' ? undefined : cache.get(entityId, nowMs);
      const useActiveBucket =
        activeServerMode === 'replay' ||
        (activeServerMode === 'hybrid' && cache.activeCount(nowMs) === 0);

      const tracked = replayManager.getEntityTrack(layer, entityId, {
        source: useActiveBucket ? 'active' : 'recorded',
        maxPoints: 120,
      });

      let points: EntityTrackPoint[] = [...tracked.points];
      let source: EntityTrackResponse['source'] = tracked.source;

      // Rebase static bundled replay track timestamps relative to current playback lastSeenMs
      // so live WS appends extend smoothly without stale multi-hour gaps or future jumps.
      if (source === 'replay' && points.length > 0) {
        const currentReplayMeta = replayManager.getEntityMetadata(layer, entityId);
        const targetEndMs = currentReplayMeta?.lastSeenMs ?? nowMs;
        const anchorMs = points[points.length - 1]!.timestampMs;
        const shiftMs = targetEndMs - anchorMs;
        if (Math.abs(shiftMs) > 0) {
          points = points.map((pt) => ({
            ...pt,
            timestampMs: pt.timestampMs + shiftMs,
          }));
        }
      }

      if (liveItem) {
        const lastPt = points[points.length - 1];
        if (
          !lastPt ||
          liveItem.lastSeenMs > lastPt.timestampMs ||
          Math.abs(liveItem.lat - lastPt.lat) > 1e-4 ||
          Math.abs(liveItem.lon - lastPt.lon) > 1e-4
        ) {
          points.push({
            timestampMs: Math.max(liveItem.lastSeenMs, (lastPt?.timestampMs ?? 0) + 1),
            lat: liveItem.lat,
            lon: liveItem.lon,
            alt: liveItem.alt,
            heading: liveItem.heading,
            speed: liveItem.speed,
          });
        }
        if (tracked.points.length === 0) {
          source = 'live';
        }
      }

      reply.header('X-Meridian-Source', source);
      return {
        layer,
        entityId,
        source,
        points,
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/cables/:id',
    async (request, reply): Promise<SubmarineCableDetailResponse> => {
      const cableId = typeof request.params.id === 'string' ? request.params.id : '';
      if (cableId.length > MAX_CABLE_SLUG_LENGTH || !CABLE_SLUG_PATTERN.test(cableId)) {
        return sendApiError(
          reply,
          400,
          'Invalid submarine cable ID slug. Expected lowercase alphanumeric segments separated by single hyphens.',
        );
      }

      const cached = cableDetailCache.get(cableId);
      if (cached) {
        reply
          .header('X-Meridian-Source', cached.source)
          .header('Cache-Control', 'public, max-age=3600');
        return cached;
      }

      const nowMs = now();
      const negExpiry = cableNegativeCache.get(cableId);
      if (negExpiry !== undefined) {
        if (nowMs < negExpiry) {
          reply
            .header('X-Meridian-Source', 'cache')
            .header('Cache-Control', 'public, max-age=300');
          return {
            id: cableId,
            available: false,
            source: 'cache',
          };
        }
        cableNegativeCache.delete(cableId);
      }

      if (upstreamActive && cableFetchFn) {
        const existingInFlight = cableInFlight.get(cableId);
        if (existingInFlight) {
          const shared = await existingInFlight;
          reply
            .header('X-Meridian-Source', shared.source)
            .header(
              'Cache-Control',
              shared.available ? 'public, max-age=3600' : 'public, max-age=300',
            );
          return shared;
        }

        const recordNegative = (ttlMs: number) => {
          if (cableNegativeCache.size >= MAX_CABLE_NEGATIVE_CACHE) {
            const oldest = cableNegativeCache.keys().next().value;
            if (oldest !== undefined) cableNegativeCache.delete(oldest);
          }
          cableNegativeCache.set(cableId, now() + ttlMs);
        };

        const fetchTask: Promise<SubmarineCableDetailResponse> = (async () => {
          try {
            const response = await cableFetchFn(
              `https://www.submarinecablemap.com/api/v3/cable/${encodeURIComponent(cableId)}.json`,
              { headers: { Accept: 'application/json' } },
            );
            if (response.ok) {
              const raw = (await response.json()) as {
                name?: unknown;
                length?: unknown;
                owners?: unknown;
                suppliers?: unknown;
                rfs?: unknown;
                is_planned?: unknown;
                url?: unknown;
                notes?: unknown;
                landing_points?: unknown;
              };
              const landingPoints: SubmarineCableLandingPoint[] = Array.isArray(raw.landing_points)
                ? raw.landing_points
                    .filter((lp): lp is { id?: unknown; name?: unknown; country?: unknown } =>
                      Boolean(lp && typeof lp === 'object'),
                    )
                    .map((lp, idx) => ({
                      id: typeof lp.id === 'string' ? lp.id : `lp-${idx}`,
                      name: typeof lp.name === 'string' ? lp.name : 'Unknown',
                      country: typeof lp.country === 'string' ? lp.country : '',
                    }))
                : [];

              const detail: SubmarineCableDetailResponse = {
                id: cableId,
                available: true,
                source: 'live',
                name: typeof raw.name === 'string' ? raw.name : undefined,
                lengthLabel: typeof raw.length === 'string' ? raw.length : undefined,
                owners: typeof raw.owners === 'string' ? raw.owners : undefined,
                suppliers: typeof raw.suppliers === 'string' ? raw.suppliers : undefined,
                rfs: typeof raw.rfs === 'string' ? raw.rfs : undefined,
                isPlanned: typeof raw.is_planned === 'boolean' ? raw.is_planned : undefined,
                landingPoints: landingPoints.length > 0 ? landingPoints : undefined,
                url: typeof raw.url === 'string' ? raw.url : undefined,
                notes: typeof raw.notes === 'string' ? raw.notes : undefined,
              };

              if (cableDetailCache.size >= MAX_CABLE_DETAIL_CACHE) {
                const oldest = cableDetailCache.keys().next().value;
                if (oldest !== undefined) cableDetailCache.delete(oldest);
              }
              cableDetailCache.set(cableId, { ...detail, source: 'cache' });
              return detail;
            }
            // Negatively cache upstream 404/410/400 so unknown slugs never amplify upstream traffic
            recordNegative(
              response.status === 404 || response.status === 410
                ? CABLE_NEGATIVE_404_TTL_MS
                : CABLE_NEGATIVE_ERR_TTL_MS,
            );
          } catch {
            recordNegative(CABLE_NEGATIVE_ERR_TTL_MS);
          }
          return {
            id: cableId,
            available: false,
            source: 'fallback',
          };
        })();

        cableInFlight.set(cableId, fetchTask);
        try {
          const result = await fetchTask;
          reply
            .header('X-Meridian-Source', result.source)
            .header(
              'Cache-Control',
              result.available ? 'public, max-age=3600' : 'public, max-age=300',
            );
          return result;
        } finally {
          cableInFlight.delete(cableId);
        }
      }

      reply
        .header('X-Meridian-Source', 'fallback')
        .header('Cache-Control', 'public, max-age=60');
      return {
        id: cableId,
        available: false,
        source: 'fallback',
      };
    },
  );

  app.get<{ Querystring: { at?: string; windowHours?: string } }>(
    '/api/earthquakes',
    async (request, reply): Promise<EarthquakesResponse | HistoricalEarthquakesResponse> => {
      if (request.query?.at === undefined && request.query?.windowHours !== undefined) {
        return sendApiError(
          reply,
          400,
          'Query parameter "windowHours" requires "at" timestamp (epoch ms or ISO-8601 UTC string).',
        );
      }

      if (request.query?.at !== undefined) {
        const atMs = parseEpochMsParam(request.query.at, now());
        if (atMs === null) {
          return sendApiError(
            reply,
            400,
            'Invalid "at" timestamp. Expected valid epoch milliseconds or ISO-8601 UTC date (not in the future).',
          );
        }
        const windowHours = parseBoundedIntParam(request.query.windowHours, 24, 1, 168);
        if (windowHours === null) {
          return sendApiError(
            reply,
            400,
            'Invalid "windowHours". Expected integer between 1 and 168.',
          );
        }
        const hist = await usgs.fetchHistorical(atMs, windowHours);
        reply
          .header('X-Meridian-Source', hist.source)
          .header('X-Meridian-Updated-At', hist.updatedAt)
          .header('Cache-Control', 'public, max-age=300');
        return hist;
      }

      const snap =
        activeServerMode === 'replay'
          ? usgs.getBundledSnapshot()
          : await usgs.refresh();
      reply
        .header('X-Meridian-Source', snap.source)
        .header('X-Meridian-Updated-At', snap.updatedAt)
        .header('Cache-Control', 'public, max-age=60');
      return snap;
    },
  );

  app.get('/api/history/status', async (): Promise<HistoryStatusResponse> => {
    const status = replayManager.getHistoryStatus();
    return {
      ...status,
      recording: replayManager.isRecording() && upstreamActive,
    };
  });

  app.get<{
    Querystring: { at?: string; maxDriftMs?: string; windowHours?: string; includeIndex?: string };
  }>(
    '/api/history/snapshot',
    async (request, reply): Promise<HistorySnapshotResponse> => {
      const atMs = parseEpochMsParam(request.query?.at, now());
      if (atMs === null) {
        return sendApiError(
          reply,
          400,
          'Missing or invalid "at" timestamp query parameter (expected valid epoch ms or ISO-8601 UTC date, not in the future).',
        );
      }

      const maxDriftMs = parseBoundedIntParam(
        request.query?.maxDriftMs,
        DEFAULT_HISTORY_MAX_DRIFT_MS,
        1_000,
        3_600_000,
      );
      if (maxDriftMs === null) {
        return sendApiError(
          reply,
          400,
          'Invalid "maxDriftMs" query parameter. Expected integer between 1000 and 3600000.',
        );
      }

      const windowHours = parseBoundedIntParam(request.query?.windowHours, 24, 1, 168);
      if (windowHours === null) {
        return sendApiError(
          reply,
          400,
          'Invalid "windowHours" query parameter. Expected integer between 1 and 168.',
        );
      }

      const parsedIncludeIndex = parseOptionalBooleanParam(request.query?.includeIndex, true);
      if (!parsedIncludeIndex.ok) {
        return sendApiError(
          reply,
          400,
          'Invalid "includeIndex" query parameter. Expected a single boolean value ("true" or "false").',
        );
      }
      const includeIndex = parsedIncludeIndex.value;

      const flights = replayManager.getHistoricalLayerSnapshot('flights', atMs, maxDriftMs, {
        includeIndex,
      });
      const ships = replayManager.getHistoricalLayerSnapshot('ships', atMs, maxDriftMs, {
        includeIndex,
      });
      const earthquakes = await usgs.fetchHistorical(atMs, windowHours);
      const histStatus = replayManager.getHistoryStatus();

      reply.header('Cache-Control', 'private, max-age=30');
      return {
        requestedMs: atMs,
        maxDriftMs,
        flights,
        ships,
        earthquakes,
        historyRange: {
          earliestMs: histStatus.earliestMs,
          latestMs: histStatus.latestMs,
        },
      };
    },
  );

  app.get('/api/replay/status', async (): Promise<ReplayStatusResponse> => {
    const nowMs = now();
    const streamSource = resolveEffectiveStreamSource(nowMs);
    return {
      ...replayManager.getStatus(),
      mode: streamSource,
      recording: replayManager.isRecording() && upstreamActive,
      serverMode: activeServerMode,
      streamSource,
      upstreamEnabled: upstreamActive,
    };
  });

  app.post<{ Body: { mode?: unknown; enableUpstream?: unknown } }>(
    '/api/replay/mode',
    async (request, reply) => {
      const originHeader = request.headers.origin;
      if (originHeader !== undefined && !isOriginAllowed(originHeader, config.corsOrigins)) {
        return sendApiError(reply, 403, 'Cross-origin mode changes are forbidden for this Origin.');
      }

      const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
      if (!contentType.includes('application/json')) {
        return sendApiError(reply, 415, UNSUPPORTED_MEDIA_TYPE_MESSAGE);
      }

      const body = request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendApiError(
          reply,
          400,
          'Invalid replay mode. Body must be { "mode": "live" | "replay" | "hybrid" }.',
        );
      }

      const allowedKeys = new Set(['mode', 'enableUpstream']);
      for (const key of Object.keys(body as Record<string, unknown>)) {
        if (!allowedKeys.has(key)) {
          return sendApiError(
            reply,
            400,
            `Unknown field "${key}" in request body. Allowed fields: "mode", "enableUpstream".`,
          );
        }
      }

      const requestedMode = (body as { mode?: unknown }).mode;
      if (requestedMode !== 'live' && requestedMode !== 'replay' && requestedMode !== 'hybrid') {
        return sendApiError(
          reply,
          400,
          'Invalid replay mode. Body must be { "mode": "live" | "replay" | "hybrid" }.',
        );
      }

      const requestedUpstream = (body as { enableUpstream?: unknown }).enableUpstream;
      if (requestedUpstream !== undefined && typeof requestedUpstream !== 'boolean') {
        return sendApiError(
          reply,
          400,
          'Invalid enableUpstream flag. Expected boolean when provided.',
        );
      }

      const modeChanged = activeServerMode !== requestedMode;
      const upstreamChanged =
        (requestedMode === 'replay' && upstreamActive) ||
        (requestedUpstream === false && upstreamActive) ||
        (requestedUpstream === true && !upstreamActive && !upstreamLockedOff);

      // Idempotent no-op when neither mode nor upstream state changes: prevents redundant refreshes/duplicate recorded frames
      if (!modeChanged && !upstreamChanged) {
        const nowMs = now();
        const streamSource = resolveEffectiveStreamSource(nowMs);
        return {
          ...replayManager.getStatus(),
          mode: streamSource,
          recording: replayManager.isRecording() && upstreamActive,
          serverMode: activeServerMode,
          streamSource,
          upstreamEnabled: upstreamActive,
        };
      }

      activeServerMode = requestedMode;

      if (requestedMode === 'replay' || requestedUpstream === false) {
        upstreamActive = false;
        celestrak.setUpstreamEnabled(false);
        openSky.setUpstreamEnabled(false);
        openWaters.setUpstreamEnabled(false);
        aisStream.setUpstreamEnabled(false);
        usgs.setUpstreamEnabled(false);
        aircraftEnricher.setUpstreamEnabled(false);
        geoTimezone.setUpstreamEnabled(false);
        if (requestedMode === 'replay') {
          // Keep recorded historical archive intact for /api/history/* while serving clean demo fixtures in replay mode
          replayManager.setPlaybackSource('bundled');
        }
      } else if (requestedUpstream === true && !upstreamLockedOff) {
        const wasUpstreamActive = upstreamActive;
        upstreamActive = true;
        replayManager.setPlaybackSource('auto');
        celestrak.setUpstreamEnabled(true);
        openSky.setUpstreamEnabled(true);
        openWaters.setUpstreamEnabled(true);
        aisStream.setUpstreamEnabled(true);
        usgs.setUpstreamEnabled(true);
        aircraftEnricher.setUpstreamEnabled(true);
        geoTimezone.setUpstreamEnabled(true);

        if (autoStartLoops && !wasUpstreamActive) {
          celestrak.start(config.celestrakMinIntervalMs);
          openSky.start(config.openSkyMinIntervalMs);
          openWaters.start(config.openWatersMinIntervalMs);
          aisStream.start();
          usgs.start(config.usgsMinIntervalMs);
        }

        // Kick off non-blocking immediate live fetches so UI upgrades smoothly from offline demo fixtures
        void celestrak.refresh().then(() => {
          if (connectedClients.size > 0 && activeServerMode !== 'replay') {
            broadcastToAll(JSON.stringify(buildStatusMessage()));
          }
        });
        void usgs.refresh().then(() => {
          if (connectedClients.size > 0 && activeServerMode !== 'replay') {
            broadcastToAll(JSON.stringify(buildStatusMessage()));
          }
        });
        void openSky.refresh().then(() => {
          if (activeServerMode !== 'replay') {
            if (connectedClients.size > 0) {
              broadcastToAll(JSON.stringify(buildStatusMessage()));
            }
            broadcastLayer('flights');
          }
        });
        void openWaters.refresh().then(() => {
          if (activeServerMode !== 'replay') {
            if (connectedClients.size > 0) {
              broadcastToAll(JSON.stringify(buildStatusMessage()));
            }
            broadcastLayer('ships');
          }
        });
      } else {
        replayManager.setPlaybackSource('auto');
      }

      const nextReplayMode: ReplayMode = requestedMode === 'live' ? 'live' : 'replay';
      const updatedStatus = replayManager.setMode(nextReplayMode);
      replayManager.setRecording(requestedMode !== 'replay' && upstreamActive);
      const nowMs = now();
      const streamSource = resolveEffectiveStreamSource(nowMs);
      const finalStatus: ReplayStatusResponse = {
        ...updatedStatus,
        mode: streamSource,
        recording: replayManager.isRecording() && upstreamActive,
        serverMode: activeServerMode,
        streamSource,
        upstreamEnabled: upstreamActive,
      };

      if (requestedMode === 'replay' || requestedMode === 'hybrid') {
        const switchIso = new Date(nowMs).toISOString();
        lastReplayFlightUpdateMs = nowMs;
        lastReplayShipUpdateMs = nowMs;
        lastReplayFlightUpdateIso = switchIso;
        lastReplayShipUpdateIso = switchIso;
      }

      // Push immediate status & snapshot update when mode or upstream transitions
      if ((modeChanged || upstreamChanged) && connectedClients.size > 0) {
        broadcastToAll(JSON.stringify(buildStatusMessage()));
        broadcastToAll(buildLayerBinaryFrame('flights', false, false));
        broadcastToAll(buildLayerBinaryFrame('ships', false, false));
      }

      return finalStatus;
    },
  );

  // --- Binary WebSocket Telemetry Endpoint (SPEC Section 4.2) ---

  app.route({
    method: 'GET',
    url: '/ws/telemetry',
    preValidation: async (request, reply) => {
      const originHeader = request.headers.origin;
      if (originHeader !== undefined && !isOriginAllowed(originHeader, config.corsOrigins)) {
        return sendApiError(
          reply,
          403,
          'Cross-origin WebSocket connections are forbidden for this Origin.',
        );
      }
    },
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
      sendSafe(socket, buildLayerBinaryFrame('flights', false, false));
      sendSafe(socket, buildLayerBinaryFrame('ships', false, false));
    },
  });

  // --- Background Timers & Clean Teardown ---

  let flightBroadcastTimer: ReturnType<typeof setInterval> | null = null;
  let shipBroadcastTimer: ReturnType<typeof setInterval> | null = null;
  let archiveFlushTimer: ReturnType<typeof setInterval> | null = null;

  if (autoStartLoops) {
    const sweepIntervalMs = Math.min(30_000, Math.max(1000, Math.floor(config.flightTtlMs / 2)));
    flightCache.startSweepTimer(sweepIntervalMs);
    shipCache.startSweepTimer(Math.min(60_000, Math.max(1000, Math.floor(config.shipTtlMs / 4))));

    if (upstreamActive) {
      celestrak.start(config.celestrakMinIntervalMs);
      openSky.start(config.openSkyMinIntervalMs);
      openWaters.start(config.openWatersMinIntervalMs);
      aisStream.start();
      usgs.start(config.usgsMinIntervalMs);

      // Immediate initial non-blocking live pulls when booting directly into live/hybrid mode
      void celestrak.refresh().then(() => {
        if (connectedClients.size > 0 && activeServerMode !== 'replay') {
          broadcastToAll(JSON.stringify(buildStatusMessage()));
        }
      });
      void usgs.refresh().then(() => {
        if (connectedClients.size > 0 && activeServerMode !== 'replay') {
          broadcastToAll(JSON.stringify(buildStatusMessage()));
        }
      });
      void openSky.refresh().then(() => {
        if (activeServerMode !== 'replay') {
          if (connectedClients.size > 0) {
            broadcastToAll(JSON.stringify(buildStatusMessage()));
          }
          broadcastLayer('flights');
        }
      });
      void openWaters.refresh().then(() => {
        if (activeServerMode !== 'replay') {
          if (connectedClients.size > 0) {
            broadcastToAll(JSON.stringify(buildStatusMessage()));
          }
          broadcastLayer('ships');
        }
      });
    }

    flightBroadcastTimer = setInterval(() => {
      if (activeServerMode !== 'replay' && upstreamActive) {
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

    if (config.cacheDir) {
      archiveFlushTimer = setInterval(() => {
        persistHistoryArchive();
      }, 120_000);
      if (typeof archiveFlushTimer.unref === 'function') {
        archiveFlushTimer.unref();
      }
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
    if (archiveFlushTimer !== null) {
      clearInterval(archiveFlushTimer);
      archiveFlushTimer = null;
    }
    flightCache.stopSweepTimer();
    shipCache.stopSweepTimer();
    celestrak.stop();
    openSky.stop();
    openWaters.stop();
    aisStream.stop();
    usgs.stop();

    if (config.cacheDir && replayManager.hasRecordedFrames()) {
      historyDirtySinceSave = true;
      persistHistoryArchive();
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
