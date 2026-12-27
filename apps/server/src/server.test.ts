import {
  BINARY_PROTOCOL_VERSION,
  decodeTelemetryFrame,
  type EarthquakesResponse,
  type EntityMetadata,
  type EntityMetadataResponse,
  type HealthResponse,
  type ReplayStatusResponse,
  type TelemetryFrame,
  type WsStatusMessage,
} from '@meridian/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityCache } from './cache/entityCache.js';
import type { FetchLike } from './collectors/types.js';
import { inspectEnvConfig, loadConfig } from './config.js';
import { ReplayManager } from './replay/replayManager.js';
import { buildServer } from './server.js';

describe('Meridian server REST endpoints, TTL eviction & binary WebSocket (AC-03, AC-09, AC-10, AC-11)', () => {
  let app: FastifyInstance | null = null;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  it('boots offline with zero credentials and serves /api/health, /api/satellites/tle, /api/earthquakes, and /api/entities/:layer/:id (AC-03, AC-09)', async () => {
    app = await buildServer({ autoStartLoops: false });

    const rootRes = await app.inject({ method: 'GET', url: '/' });
    expect(rootRes.statusCode).toBe(200);
    expect(rootRes.json<{ service: string; health: string }>()).toMatchObject({
      service: 'meridian-server',
      health: '/api/health',
    });

    const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
    expect(healthRes.statusCode).toBe(200);
    const health = healthRes.json<HealthResponse>();
    expect(health.status).toBe('ok');
    expect(health.mode).toBe('replay');
    expect(typeof health.uptimeSec).toBe('number');
    expect(health.counts.satellites).toBeGreaterThan(0);
    expect(health.counts.flights).toBeGreaterThan(0);
    expect(health.counts.ships).toBeGreaterThan(0);
    expect(health.counts.earthquakes).toBeGreaterThan(0);
    expect(health.lastUpdated.satellites).toBeTruthy();

    // TLE endpoint returns text/plain with required X-Meridian-Source and X-Meridian-Updated-At headers
    const tleRes = await app.inject({ method: 'GET', url: '/api/satellites/tle' });
    expect(tleRes.statusCode).toBe(200);
    expect(tleRes.headers['content-type']).toContain('text/plain');
    expect(['live', 'cache', 'fallback']).toContain(tleRes.headers['x-meridian-source']);
    expect(typeof tleRes.headers['x-meridian-updated-at']).toBe('string');
    expect(tleRes.body).toContain('25544');

    // Earthquakes endpoint returns fallback events offline with short Cache-Control
    const eqRes = await app.inject({ method: 'GET', url: '/api/earthquakes' });
    expect(eqRes.statusCode).toBe(200);
    expect(eqRes.headers['cache-control']).toBe('public, max-age=60');
    const eqBody = eqRes.json<EarthquakesResponse>();
    expect(eqBody.source).toBe('fallback');
    expect(typeof eqBody.updatedAt).toBe('string');
    expect(eqBody.events.length).toBeGreaterThanOrEqual(5);
    expect(typeof eqBody.events[0]!.magnitude).toBe('number');

    // Entity metadata index for Phase 3 callsign/vessel search
    const indexRes = await app.inject({ method: 'GET', url: '/api/entities/index' });
    expect(indexRes.statusCode).toBe(200);
    const indexBody = indexRes.json<{
      flights: Array<{ entityId: number; callsign: string }>;
      ships: Array<{ entityId: number; callsign: string; name?: string }>;
    }>();
    expect(indexBody.flights.length).toBeGreaterThan(0);
    expect(indexBody.ships.some((s) => s.entityId === 987_654_321)).toBe(true);

    // Entity metadata lookup for bundled flight & 9-digit ship MMSI
    const shipRes = await app.inject({ method: 'GET', url: '/api/entities/ships/987654321' });
    expect(shipRes.statusCode).toBe(200);
    const shipMeta = shipRes.json<EntityMetadataResponse>();
    expect(shipMeta.id).toBe(987_654_321);
    expect(shipMeta.entityId).toBe(987_654_321);
    expect(shipMeta.layer).toBe('ships');
    expect(typeof shipMeta.callsign).toBe('string');

    const flightRes = await app.inject({
      method: 'GET',
      url: `/api/entities/flights/${0x899001}`,
    });
    expect(flightRes.statusCode).toBe(200);
    expect(flightRes.json<EntityMetadataResponse>().layer).toBe('flights');

    // Invalid params -> 400; unknown entity -> 404
    expect((await app.inject({ method: 'GET', url: '/api/entities/satellites/25544' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/entities/flights/not-a-number' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/entities/flights/4294967296' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/entities/ships/999999999' })).statusCode).toBe(404);
  });

  it('enforces collector rate-limit guards and falls back cleanly when upstream endpoints fail (AC-09)', async () => {
    let nowMs = 1_766_700_000_000;
    const failingFetch = vi.fn<FetchLike>().mockRejectedValue(new Error('Upstream unreachable'));

    app = await buildServer({
      config: { mode: 'live' },
      enableUpstream: true,
      autoStartLoops: false,
      fetchFn: failingFetch,
      now: () => nowMs,
    });

    // Rapid burst requests to /api/satellites/tle and /api/earthquakes must each trigger at most 1 upstream attempt
    for (let i = 0; i < 4; i++) {
      const tleRes = await app.inject({ method: 'GET', url: '/api/satellites/tle' });
      expect(tleRes.statusCode).toBe(200);
      expect(tleRes.headers['x-meridian-source']).toBe('fallback');
      expect(tleRes.body).toContain('25544');

      const eqRes = await app.inject({ method: 'GET', url: '/api/earthquakes' });
      expect(eqRes.statusCode).toBe(200);
      expect(eqRes.json<EarthquakesResponse>().source).toBe('fallback');
      expect(eqRes.json<EarthquakesResponse>().events.length).toBeGreaterThan(0);

      nowMs += 1000;
    }

    // 1 attempt for CelesTrak + 1 attempt for USGS despite 4 burst requests each
    expect(failingFetch).toHaveBeenCalledTimes(2);
  });

  it('returns 404 on /api/entities/:layer/:id once EntityCache TTL expires (AC-10)', async () => {
    let nowMs = 1_766_700_000_000;
    const flightCache = new EntityCache<EntityMetadata>({
      ttlMs: 60_000,
      now: () => nowMs,
    });
    flightCache.upsert(
      0xabcdef,
      {
        id: 0xabcdef,
        entityId: 0xabcdef,
        layer: 'flights',
        callsign: 'CAL008',
        originCountry: 'Taiwan',
        category: 'Heavy',
        lat: 25.033,
        lon: 121.5654,
        alt: 11_000,
        heading: 60,
        speed: 250,
        lastSeenMs: nowMs,
      },
      nowMs,
    );

    app = await buildServer({
      config: { mode: 'live' },
      enableUpstream: false,
      autoStartLoops: false,
      flightCache,
      now: () => nowMs,
    });

    // Available before TTL
    const okRes = await app.inject({ method: 'GET', url: `/api/entities/flights/${0xabcdef}` });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json<EntityMetadataResponse>().callsign).toBe('CAL008');

    // Evicted after 60s TTL -> 404
    nowMs += 60_000;
    expect(flightCache.sweep(nowMs)).toBe(1);
    const expiredRes = await app.inject({ method: 'GET', url: `/api/entities/flights/${0xabcdef}` });
    expect(expiredRes.statusCode).toBe(404);
  });

  it('delivers immediate binary FLIGHTS & SHIPS frames plus JSON status on WS /ws/telemetry and supports replay mode toggle (AC-11)', async () => {
    const baseMs = Date.UTC(2026, 11, 26, 2, 0, 0);
    const replayManager = new ReplayManager({ initialMode: 'replay' });
    // Record a deterministic 2-frame sequence to verify exact playback through WS
    replayManager.recordFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: baseMs,
      entities: [
        { entityId: 0x899010, lat: 25.033, lon: 121.5654, alt: 10_500, heading: 55, speed: 245 },
      ],
    });
    replayManager.recordFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: baseMs + 10_000,
      entities: [
        { entityId: 0x899010, lat: 25.15, lon: 121.72, alt: 10_500, heading: 55, speed: 245 },
      ],
    });
    replayManager.recordFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'ships',
      timestampMs: baseMs,
      entities: [
        { entityId: 987_654_321, lat: 24.1, lon: 119.8, alt: 0, heading: 30, speed: 9.2 },
      ],
    });

    app = await buildServer({
      config: { mode: 'replay', flightBroadcastIntervalMs: 60_000, shipBroadcastIntervalMs: 60_000 },
      autoStartLoops: false,
      replayManager,
    });
    await app.ready();

    // Verify GET /api/replay/status & POST /api/replay/mode toggle
    const initialStatusRes = await app.inject({ method: 'GET', url: '/api/replay/status' });
    expect(initialStatusRes.statusCode).toBe(200);
    expect(initialStatusRes.json<ReplayStatusResponse>()).toMatchObject({
      mode: 'replay',
      frameCount: 3,
    });

    const invalidModeRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'invalid' },
    });
    expect(invalidModeRes.statusCode).toBe(400);

    // Connect over WebSocket via Fastify injectWS and collect initial status + binary frames
    const statuses: WsStatusMessage[] = [];
    const binaryFrames: TelemetryFrame[] = [];

    let resolveInitialBatch!: () => void;
    const initialBatchReady = new Promise<void>((resolve) => {
      resolveInitialBatch = resolve;
    });

    const ws = await app.injectWS('/ws/telemetry', undefined, {
      onInit(socket) {
        socket.on('message', (data: unknown, isBinary: boolean) => {
          if (isBinary) {
            const buf = Buffer.isBuffer(data)
              ? data
              : Array.isArray(data)
                ? Buffer.concat(data as Uint8Array[])
                : Buffer.from(data as ArrayBuffer);
            binaryFrames.push(decodeTelemetryFrame(buf));
          } else {
            statuses.push(JSON.parse(String(data)) as WsStatusMessage);
          }

          const hasFlights = binaryFrames.some((f) => f.layer === 'flights');
          const hasShips = binaryFrames.some((f) => f.layer === 'ships');
          if (statuses.length >= 1 && hasFlights && hasShips) {
            resolveInitialBatch();
          }
        });
      },
    });

    await Promise.race([
      initialBatchReady,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timed out waiting for initial WS telemetry batch')), 2000),
      ),
    ]);

    expect(statuses[0]).toMatchObject({
      type: 'status',
      mode: 'replay',
    });
    const flightFrame = binaryFrames.find((f) => f.layer === 'flights')!;
    const shipFrame = binaryFrames.find((f) => f.layer === 'ships')!;
    expect(flightFrame.entities).toHaveLength(1);
    expect(flightFrame.entities[0]!.entityId).toBe(0x899010);
    expect(flightFrame.entities[0]!.lat).toBeCloseTo(25.033, 4);
    expect(shipFrame.entities).toHaveLength(1);
    expect(shipFrame.entities[0]!.entityId).toBe(987_654_321);

    // Toggle replay mode -> live -> replay via POST /api/replay/mode and confirm recording/upstreamEnabled flags
    const toLiveRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'live' },
    });
    expect(toLiveRes.statusCode).toBe(200);
    expect(toLiveRes.json<ReplayStatusResponse>()).toMatchObject({
      mode: 'live',
      serverMode: 'live',
      upstreamEnabled: false,
      recording: false,
    });

    const backToReplayRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'replay' },
    });
    expect(backToReplayRes.statusCode).toBe(200);
    expect(backToReplayRes.json<ReplayStatusResponse>()).toMatchObject({
      mode: 'replay',
      serverMode: 'replay',
      upstreamEnabled: false,
      recording: false,
    });

    ws.close();
  });

  it('enforces UAT hardening: wall-clock replay lastSeenMs, uniform error envelope, 415 on text/plain, 426 on HTTP WS, 4KB WS upload cap, and sub-50ms interval clamping', async () => {
    let nowMs = Date.UTC(2026, 11, 25, 22, 30, 0);
    app = await buildServer({
      config: { mode: 'replay', flightBroadcastIntervalMs: 25, shipBroadcastIntervalMs: 15 },
      autoStartLoops: false,
      now: () => nowMs,
    });
    await app.ready();

    // 1. Initial replay lastSeenMs equals server clock (never hardcoded future timestamp)
    const initialShipRes = await app.inject({ method: 'GET', url: '/api/entities/ships/987654321' });
    expect(initialShipRes.statusCode).toBe(200);
    expect(initialShipRes.json<EntityMetadataResponse>().lastSeenMs).toBe(nowMs);

    // After switching live -> replay at a later time, lastSeenMs advances monotonically
    nowMs += 5_000;
    await app.inject({ method: 'POST', url: '/api/replay/mode', payload: { mode: 'live' } });
    await app.inject({ method: 'POST', url: '/api/replay/mode', payload: { mode: 'replay' } });
    const afterSwitchRes = await app.inject({ method: 'GET', url: '/api/entities/ships/987654321' });
    expect(afterSwitchRes.json<EntityMetadataResponse>().lastSeenMs).toBe(nowMs);

    // 2. Uniform { statusCode, error, message } error schema across custom & framework errors + canonical uint32 ID
    const leadingZeroRes = await app.inject({ method: 'GET', url: '/api/entities/ships/000987654321' });
    expect(leadingZeroRes.statusCode).toBe(400);
    expect(leadingZeroRes.json<{ statusCode: number; error: string; message: string }>()).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
    });

    // 3. Content-Type: text/plain on POST /api/replay/mode -> 415 Unsupported Media Type
    const textPlainRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      headers: { 'content-type': 'text/plain' },
      payload: JSON.stringify({ mode: 'replay' }),
    });
    expect(textPlainRes.statusCode).toBe(415);
    expect(textPlainRes.json<{ statusCode: number; error: string; message: string }>()).toMatchObject({
      statusCode: 415,
      error: 'Unsupported Media Type',
    });

    // 4. Plain HTTP GET /ws/telemetry -> 426 Upgrade Required
    const httpWsRes = await app.inject({ method: 'GET', url: '/ws/telemetry' });
    expect(httpWsRes.statusCode).toBe(426);
    expect(httpWsRes.json<{ statusCode: number; error: string; message: string }>()).toMatchObject({
      statusCode: 426,
      error: 'Upgrade Required',
    });

    // 5. Oversized client->server WS frame (> 4 KB) closes socket with 1009 (Message Too Big)
    let closeCode: number | null = null;
    const closedPromise = new Promise<void>((resolve) => {
      void app!.injectWS('/ws/telemetry', undefined, {
        onInit(socket) {
          socket.on('close', (code: number) => {
            closeCode = code;
            resolve();
          });
        },
        onOpen(socket) {
          socket.send(Buffer.alloc(16 * 1024, 0xaa), { binary: true });
        },
      });
    });

    await Promise.race([
      closedPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Expected oversized WS upload to close socket')), 1500),
      ),
    ]);
    expect(closeCode).toBe(1009);

    // 6. Sub-50ms broadcast intervals clamp cleanly to 50ms rather than silently jumping to 10s default
    expect(loadConfig({ FLIGHT_BROADCAST_INTERVAL_MS: '25', SHIP_BROADCAST_INTERVAL_MS: '10' })).toMatchObject({
      flightBroadcastIntervalMs: 50,
      shipBroadcastIntervalMs: 50,
    });
  });

  it('sanitizes env config and buildServer overrides against blank HOST, invalid modes, hex ports, and null args', async () => {
    expect(
      loadConfig({
        HOST: '',
        PORT: '0',
        MERIDIAN_MODE: 'LIVE',
        OPENSKY_BBOX: '20,115,30,130',
        FLIGHT_TTL_MS: '45000',
      }),
    ).toMatchObject({
      host: '127.0.0.1',
      port: 0,
      mode: 'live',
      openSkyBbox: { lamin: 20, lomin: 115, lamax: 30, lomax: 130 },
      flightTtlMs: 45_000,
    });
    expect(
      loadConfig({
        HOST: '   ',
        PORT: '0x1F90',
        MERIDIAN_MODE: 'auto',
        OPENSKY_BBOX: '95,0,-10,200',
      }),
    ).toMatchObject({
      host: '127.0.0.1',
      port: 3001,
      mode: 'replay',
      openSkyBbox: null,
    });
    expect(loadConfig(null).host).toBe('127.0.0.1');

    app = await buildServer({
      autoStartLoops: false,
      config: { host: '   ', port: -1, mode: 'INVALID' as unknown as 'replay' },
    });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json<HealthResponse>().mode).toBe('replay');

    await app.close();
    app = await buildServer(null);
    expect((await app.inject('/api/health')).statusCode).toBe(200);
  });

  it('enforces Phase 3 UAT hardening: GET / discovery, trailing slash, 405 methods, 415/400 JSON parity, 414 sanitization, CORS restriction, and live/replay lastUpdated isolation', async () => {
    let nowMs = Date.UTC(2026, 11, 25, 22, 30, 0);
    app = await buildServer({
      config: { mode: 'replay', flightBroadcastIntervalMs: 50, shipBroadcastIntervalMs: 50 },
      autoStartLoops: true,
      now: () => nowMs,
    });
    await app.ready();

    // 1. Root discovery advertises /api/entities/index & HTTP methods
    const rootRes = await app.inject({ method: 'GET', url: '/' });
    expect(rootRes.statusCode).toBe(200);
    const rootJson = rootRes.json<{
      endpoints: Record<string, string>;
      methods: Record<string, string>;
    }>();
    expect(rootJson.endpoints.entityIndex).toBe('/api/entities/index');
    expect(rootJson.methods.replayMode).toBe('POST');

    // 2. Trailing slash on /api/entities/index/ resolves cleanly to 200 (not 400 Invalid layer)
    const trailingRes = await app.inject({ method: 'GET', url: '/api/entities/index/' });
    expect(trailingRes.statusCode).toBe(200);
    expect(trailingRes.headers['x-meridian-source']).toBe('fallback');
    expect(trailingRes.json<{ flights: unknown[] }>().flights.length).toBeGreaterThan(0);

    // 3. Wrong HTTP methods on known routes return 405 Method Not Allowed with Allow header
    const getReplayMode = await app.inject({ method: 'GET', url: '/api/replay/mode' });
    expect(getReplayMode.statusCode).toBe(405);
    expect(getReplayMode.headers.allow).toBe('POST');
    expect(getReplayMode.json<{ message: string }>().message).toContain('Use POST');

    const postIndex = await app.inject({ method: 'POST', url: '/api/entities/index' });
    expect(postIndex.statusCode).toBe(405);
    expect(postIndex.headers.allow).toBe('GET');

    // 4. Missing Content-Type & form-urlencoded return actionable 415; valid JSON primitive returns 400
    const formPost = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: JSON.stringify({ mode: 'replay' }),
    });
    expect(formPost.statusCode).toBe(415);
    expect(formPost.json<{ message: string }>().message).toContain('Content-Type: application/json');

    const jsonStringBody = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify('live'),
    });
    expect(jsonStringBody.statusCode).toBe(400);
    expect(jsonStringBody.json<{ message: string }>().message).toContain('Invalid replay mode');

    // 5. Oversized path parameter (> 100 chars) returns clean 414 URI Too Long without echoing input
    const longId = '9'.repeat(250);
    const oversizedRes = await app.inject({
      method: 'GET',
      url: `/api/entities/flights/${longId}`,
    });
    expect(oversizedRes.statusCode).toBe(414);
    expect(oversizedRes.json<{ error: string; message: string }>()).toMatchObject({
      error: 'URI Too Long',
    });
    expect(oversizedRes.body).not.toContain(longId);

    // 6. CORS allows localhost/127.0.0.1 and rejects untrusted origins & Origin: null on state mutations
    const localCors = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'http://127.0.0.1:5173' },
    });
    expect(localCors.headers['access-control-allow-origin']).toBe('http://127.0.0.1:5173');

    const evilPost = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      headers: { origin: 'http://evil.example.com', 'content-type': 'application/json' },
      payload: JSON.stringify({ mode: 'live' }),
    });
    expect(evilPost.statusCode).toBe(403);
    expect(evilPost.headers['access-control-allow-origin']).toBeUndefined();

    const nullOriginPost = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      headers: { origin: 'null', 'content-type': 'application/json' },
      payload: JSON.stringify({ mode: 'live' }),
    });
    expect(nullOriginPost.statusCode).toBe(403);

    // 7. Plain HTTP GET /ws/telemetry includes Upgrade: websocket header on 426
    const ws426 = await app.inject({ method: 'GET', url: '/ws/telemetry' });
    expect(ws426.statusCode).toBe(426);
    expect(ws426.headers.upgrade).toBe('websocket');

    // 8. Empty LIVE-mode ticks never leak into REPLAY health.lastUpdated, and switching back syncs timestamps
    const initialHealth = (await app.inject({ method: 'GET', url: '/api/health' })).json<HealthResponse>();
    expect(initialHealth.lastUpdated.flights).toBe(new Date(nowMs).toISOString());

    await app.inject({ method: 'POST', url: '/api/replay/mode', payload: { mode: 'live' } });
    nowMs += 5_000;
    await new Promise((r) => setTimeout(r, 80)); // let 50ms timers tick while in empty live mode
    const liveHealth = (await app.inject({ method: 'GET', url: '/api/health' })).json<HealthResponse>();
    expect(liveHealth.lastUpdated.flights).toBeNull();
    expect(liveHealth.lastUpdated.ships).toBeNull();

    nowMs += 2_000;
    const switchBackIso = new Date(nowMs).toISOString();
    await app.inject({ method: 'POST', url: '/api/replay/mode', payload: { mode: 'replay' } });
    const replayHealth = (await app.inject({ method: 'GET', url: '/api/health' })).json<HealthResponse>();
    expect(replayHealth.lastUpdated.flights).toBe(switchBackIso);
    expect(replayHealth.lastUpdated.ships).toBe(switchBackIso);
  });

  it('enforces Phase 4 UAT hardening: 32-bit timer overflow cap, auto mode with live keys, hybrid replay toggle, /api/entities/index freshness header, and strict Origin validation', async () => {
    // 1. Timer/interval env vars > 2^31 - 1 fall back to defaults instead of overflowing setInterval to 1 ms
    expect(
      loadConfig({
        FLIGHT_BROADCAST_INTERVAL_MS: '2147483648',
        SHIP_BROADCAST_INTERVAL_MS: '99999999999999999999',
        CELESTRAK_MIN_INTERVAL_MS: '2147483648',
        OPENSKY_MIN_INTERVAL_MS: '2147483648',
        USGS_MIN_INTERVAL_MS: '2147483648',
      }),
    ).toMatchObject({
      flightBroadcastIntervalMs: 10_000,
      shipBroadcastIntervalMs: 5_000,
      celestrakMinIntervalMs: 7_200_000,
      openSkyMinIntervalMs: 10_000,
      usgsMinIntervalMs: 300_000,
    });

    // 2. MERIDIAN_MODE=auto resolves to 'hybrid' when live credentials are configured, 'replay' otherwise
    expect(loadConfig({ MERIDIAN_MODE: 'auto', AISSTREAM_API_KEY: 'test-ais-key' }).mode).toBe(
      'hybrid',
    );
    expect(
      loadConfig({
        MERIDIAN_MODE: 'auto',
        OPENSKY_USERNAME: 'pilot',
        OPENSKY_PASSWORD: 'secret',
      }).mode,
    ).toBe('hybrid');
    expect(loadConfig({ MERIDIAN_MODE: 'auto' }).mode).toBe('replay');

    // 3. CORS origin allowlist canonicalizes casing and strips invalid entries like '*'
    expect(
      loadConfig({
        MERIDIAN_CORS_ORIGINS: 'HTTPS://MERIDIAN.EXAMPLE.COM/, *, not-a-url, ftp://bad.host',
      }).corsOrigins,
    ).toEqual(['https://meridian.example.com']);

    let nowMs = Date.UTC(2026, 11, 26, 4, 0, 0);
    app = await buildServer({
      config: {
        mode: 'hybrid',
        corsOrigins: ['HTTPS://MERIDIAN.EXAMPLE.COM'],
      },
      enableUpstream: false,
      autoStartLoops: false,
      now: () => nowMs,
    });
    await app.ready();

    // 4. /api/entities/index X-Meridian-Updated-At stays pinned to actual telemetry freshness, not request wall clock
    const idx1 = await app.inject({ method: 'GET', url: '/api/entities/index' });
    expect(idx1.statusCode).toBe(200);
    const updated1 = idx1.headers['x-meridian-updated-at'];
    expect(updated1).toBe(new Date(nowMs).toISOString());

    nowMs += 30_000;
    const idx2 = await app.inject({ method: 'GET', url: '/api/entities/index' });
    expect(idx2.headers['x-meridian-updated-at']).toBe(updated1);

    // 5. /api/replay/status exposes serverMode matching /api/health and POST /api/replay/mode supports restoring 'hybrid'
    const hybridStatus = (
      await app.inject({ method: 'GET', url: '/api/replay/status' })
    ).json<ReplayStatusResponse>();
    expect(hybridStatus.serverMode).toBe('hybrid');

    const toLive = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'live' },
    });
    expect(toLive.statusCode).toBe(200);
    expect(toLive.json<ReplayStatusResponse>()).toMatchObject({
      mode: 'live',
      serverMode: 'live',
      upstreamEnabled: false,
      recording: false,
    });

    // In offline 'live' mode with zero updates, /api/entities/index omits fake X-Meridian-Updated-At
    const emptyLiveIdx = await app.inject({ method: 'GET', url: '/api/entities/index' });
    expect(emptyLiveIdx.statusCode).toBe(200);
    expect(emptyLiveIdx.headers['x-meridian-updated-at']).toBeUndefined();

    const backToHybrid = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'hybrid' },
    });
    expect(backToHybrid.statusCode).toBe(200);
    expect(backToHybrid.json<ReplayStatusResponse>()).toMatchObject({
      mode: 'replay',
      serverMode: 'hybrid',
      streamSource: 'replay',
      upstreamEnabled: false,
      recording: false,
    });
    expect(
      (await app.inject({ method: 'GET', url: '/api/health' })).json<HealthResponse>().mode,
    ).toBe('hybrid');

    // 6. Strict Origin validation rejects invalid loopback ports (>65535, :0) and empty Origin: "" while matching canonical custom origin
    for (const badOrigin of [
      'http://localhost:99999',
      'http://127.0.0.1:99999',
      'http://localhost:0',
      '',
    ]) {
      const blocked = await app.inject({
        method: 'POST',
        url: '/api/replay/mode',
        headers: { origin: badOrigin, 'content-type': 'application/json' },
        payload: JSON.stringify({ mode: 'replay' }),
      });
      expect(blocked.statusCode, `Origin "${badOrigin}" should be rejected`).toBe(403);
    }

    const allowedCustom = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      headers: { origin: 'https://meridian.example.com', 'content-type': 'application/json' },
      payload: JSON.stringify({ mode: 'replay' }),
    });
    expect(allowedCustom.statusCode).toBe(200);
  });

  it('dynamically activates upstream collectors when POST /api/replay/mode receives enableUpstream: true and validates invalid boolean flag', async () => {
    const fetchMock = vi.fn<FetchLike>(async (url) => {
      if (url.includes('celestrak')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            'ISS (ZARYA)\n1 25544U 98067A   26360.00000000  .00001200  00000-0  10000-4 0  9995\n2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49815350000018\n',
          json: async () => ({}),
        };
      }
      if (url.includes('earthquake.usgs.gov')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            features: [
              {
                id: 'live-eq-1',
                geometry: { coordinates: [121.6, 24.0, 15] },
                properties: { mag: 5.2, place: 'Hualien', time: 1_766_700_000_000 },
              },
            ],
          }),
        };
      }
      if (url.includes('ais.openwaters.io')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [121.74, 25.15] },
                properties: { mmsi: 416004579, name: 'EVER FORWARD', flag: 'TW', kind: 'vessel', type: 70, sog: 12 },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          states: [['899001', 'EVA101  ', 'Taiwan', 0, 1_766_700_000, 121.5, 25.0, 10500, false, 240, 45]],
        }),
      };
    });

    // Starts in offline replay mode -> zero upstream calls on boot
    let nowMs = 1_766_700_000_000;
    app = await buildServer({
      config: {
        mode: 'replay',
        celestrakMinIntervalMs: 1000,
        usgsMinIntervalMs: 1000,
        openSkyMinIntervalMs: 1000,
        openWatersMinIntervalMs: 1000,
      },
      autoStartLoops: false,
      fetchFn: fetchMock,
      now: () => nowMs,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Non-boolean enableUpstream rejected cleanly with 400
    const badFlagRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'hybrid', enableUpstream: 'yes' },
    });
    expect(badFlagRes.statusCode).toBe(400);

    // Switching to hybrid with enableUpstream: true triggers live CelesTrak, USGS, OpenSky & Open Waters fetches
    const liveSwitchRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'hybrid', enableUpstream: true },
    });
    expect(liveSwitchRes.statusCode).toBe(200);
    expect(liveSwitchRes.json<ReplayStatusResponse>()).toMatchObject({
      serverMode: 'hybrid',
      recording: true,
    });

    // Allow microtasks for non-blocking refresh promises to settle
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(4);

    const eqRes = await app.inject({ method: 'GET', url: '/api/earthquakes' });
    expect(eqRes.json<EarthquakesResponse>().source).toBe('live');
    expect(eqRes.json<EarthquakesResponse>().events[0]!.id).toBe('live-eq-1');

    // Explicitly passing enableUpstream: false in hybrid mode stops further upstream fetches even after minIntervalMs elapses
    const disableUpstreamRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'hybrid', enableUpstream: false },
    });
    expect(disableUpstreamRes.statusCode).toBe(200);
    expect(disableUpstreamRes.json<ReplayStatusResponse>().serverMode).toBe('hybrid');

    nowMs += 60_000;
    await app.inject({ method: 'GET', url: '/api/satellites/tle' });
    await app.inject({ method: 'GET', url: '/api/earthquakes' });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Re-enabling then switching back to replay disables upstream cleanly as well
    await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'hybrid', enableUpstream: true },
    });
    await new Promise((r) => setTimeout(r, 20));
    const callsAfterReenable = fetchMock.mock.calls.length;
    expect(callsAfterReenable).toBeGreaterThan(4);

    const replaySwitchRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'replay' },
    });
    expect(replaySwitchRes.statusCode).toBe(200);
    expect(replaySwitchRes.json<ReplayStatusResponse>()).toMatchObject({
      serverMode: 'replay',
      upstreamEnabled: false,
      recording: false,
    });

    // Switching back to replay restores bundled offline fixtures (does not leak live counts)
    const restoredHealth = (await app.inject({ method: 'GET', url: '/api/health' })).json<HealthResponse>();
    expect(restoredHealth.mode).toBe('replay');
    expect(restoredHealth.upstreamEnabled).toBe(false);
    expect(restoredHealth.counts.satellites).toBeGreaterThanOrEqual(2500);

    const restoredEq = (await app.inject({ method: 'GET', url: '/api/earthquakes' })).json<EarthquakesResponse>();
    expect(restoredEq.source).toBe('fallback');
    expect(restoredEq.events.length).toBeGreaterThanOrEqual(5);

    nowMs += 60_000;
    await app.inject({ method: 'GET', url: '/api/satellites/tle' });
    await app.inject({ method: 'GET', url: '/api/earthquakes' });
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterReenable);
  });

  it('enforces Round 1 UAT hardening: WS Origin allowlist (403 CSWSH), initial snapshot timestamp preservation, strict replay/mode schema, TLE ETag 304, and fatal MERIDIAN_MODE', async () => {
    const badPort = inspectEnvConfig({ PORT: 'abc' });
    expect(badPort.some((d) => d.envVar === 'PORT' && d.fatal)).toBe(true);

    const overflowPort = inspectEnvConfig({ PORT: '99999' });
    expect(overflowPort.some((d) => d.envVar === 'PORT' && d.fatal)).toBe(true);

    const badMode = inspectEnvConfig({ MERIDIAN_MODE: 'bogus' });
    expect(badMode.some((d) => d.envVar === 'MERIDIAN_MODE' && d.fatal)).toBe(true);

    const warnings = inspectEnvConfig({
      PORT: '3001',
      MERIDIAN_MODE: 'replay',
      OPENSKY_BBOX: '50,10,10,20',
      FLIGHT_TTL_MS: '-100',
      MERIDIAN_CORS_ORIGINS: 'not-a-url,https://valid.example.com',
    });
    expect(warnings.some((d) => d.fatal)).toBe(false);
    expect(warnings.map((d) => d.envVar)).toEqual(
      expect.arrayContaining(['OPENSKY_BBOX', 'FLIGHT_TTL_MS', 'MERIDIAN_CORS_ORIGINS']),
    );
    expect(loadConfig({ HOST: '[::1]' }).host).toBe('::1');

    let nowMs = Date.UTC(2026, 11, 26, 6, 0, 0);
    app = await buildServer({
      config: { mode: 'replay', corsOrigins: ['https://allowed.example.com'] },
      autoStartLoops: false,
      now: () => nowMs,
    });
    await app.ready();

    // 1. Unknown fields rejected with 400 on POST /api/replay/mode
    const unknownKeyRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'replay', evilExtra: true },
    });
    expect(unknownKeyRes.statusCode).toBe(400);
    expect(unknownKeyRes.json<{ message: string }>().message).toContain('Unknown field');

    // 2. GET / exposes binaryProtocol & upstreamEnabled
    const rootJson = (await app.inject({ method: 'GET', url: '/' })).json<{
      upstreamEnabled: boolean;
      binaryProtocol: { magic: string; headerBytes: number; recordBytes: number };
    }>();
    expect(rootJson.upstreamEnabled).toBe(false);
    expect(rootJson.binaryProtocol).toMatchObject({
      magic: '0x4D52',
      headerBytes: 16,
      recordBytes: 24,
    });

    // 3. GET /api/satellites/tle returns ETag + Cache-Control and honors If-None-Match -> 304
    const tle1 = await app.inject({ method: 'GET', url: '/api/satellites/tle' });
    expect(tle1.statusCode).toBe(200);
    expect(tle1.headers['cache-control']).toContain('max-age');
    const etag = String(tle1.headers.etag ?? '');
    expect(etag.length).toBeGreaterThan(0);

    const tle304 = await app.inject({
      method: 'GET',
      url: '/api/satellites/tle',
      headers: { 'if-none-match': etag },
    });
    expect(tle304.statusCode).toBe(304);

    const tleWildcard304 = await app.inject({
      method: 'GET',
      url: '/api/satellites/tle',
      headers: { 'if-none-match': '*' },
    });
    expect(tleWildcard304.statusCode).toBe(304);

    // 4. Disallowed Origin on /ws/telemetry is rejected with 403 before upgrade (CSWSH protection)
    const wsEvilOrigin = await app.inject({
      method: 'GET',
      url: '/ws/telemetry',
      headers: { origin: 'https://evil.example.com' },
    });
    expect(wsEvilOrigin.statusCode).toBe(403);

    const wsNullOrigin = await app.inject({
      method: 'GET',
      url: '/ws/telemetry',
      headers: { origin: 'null' },
    });
    expect(wsNullOrigin.statusCode).toBe(403);

    // 5. Initial WS snapshot preserves original capture timestamp instead of stamping connect-time Date.now()
    const initialCaptureMs = nowMs;
    nowMs += 3_500;
    const frames: TelemetryFrame[] = [];
    let gotFlight!: () => void;
    const flightReady = new Promise<void>((resolve) => {
      gotFlight = resolve;
    });
    const ws = await app.injectWS('/ws/telemetry', { headers: { origin: 'https://allowed.example.com' } }, {
      onInit(socket) {
        socket.on('message', (data: unknown, isBinary: boolean) => {
          if (!isBinary) return;
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          const decoded = decodeTelemetryFrame(buf);
          frames.push(decoded);
          if (decoded.layer === 'flights') gotFlight();
        });
      },
    });
    await flightReady;
    const initialFlightFrame = frames.find((f) => f.layer === 'flights')!;
    expect(initialFlightFrame.timestampMs).toBe(initialCaptureMs);
    ws.close();
  });

  it('serves Open Waters AIS live vessels with zero API key and exposes /api/history/* & /api/earthquakes?at=... endpoints', async () => {
    const nowMs = Date.UTC(2026, 11, 26, 12, 0, 0);
    const histMs = Date.UTC(2024, 3, 3, 6, 0, 0);
    const replayMgr = new ReplayManager({ initialMode: 'live', recording: true, now: () => nowMs });
    replayMgr.recordFrame(
      {
        version: BINARY_PROTOCOL_VERSION,
        layer: 'ships',
        timestampMs: nowMs - 60_000,
        entities: [
          {
            entityId: 416004579,
            lat: 25.15,
            lon: 121.74,
            alt: 0,
            heading: 180,
            speed: 7.2,
          },
        ],
      },
      [
        {
          id: 416004579,
          entityId: 416004579,
          layer: 'ships',
          callsign: 'BKSG',
          name: 'EVER FORWARD',
          originCountry: 'Taiwan',
          category: 'Cargo',
          lat: 25.15,
          lon: 121.74,
          alt: 0,
          heading: 180,
          speed: 7.2,
          lastSeenMs: nowMs - 60_000,
        },
      ],
    );

    const mockFetch = vi.fn<FetchLike>(async (url) => {
      if (url.includes('ais.openwaters.io')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [121.74, 25.15] },
                properties: {
                  mmsi: 416004579,
                  name: 'EVER FORWARD',
                  callsign: 'BKSG',
                  flag: 'TW',
                  kind: 'vessel',
                  type: 70,
                  sog: 12.0,
                  heading: 180,
                },
              },
            ],
          }),
        };
      }
      if (url.includes('fdsnws/event/1/query')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            type: 'FeatureCollection',
            features: [
              {
                id: 'us7000m9g4',
                geometry: { type: 'Point', coordinates: [121.56, 23.81, 34.8] },
                properties: { mag: 7.4, place: 'Hualien, Taiwan', time: histMs - 3_600_000 },
              },
            ],
          }),
        };
      }
      return {
        ok: false,
        status: 404,
        text: async () => '',
        json: async () => ({}),
      };
    });

    app = await buildServer({
      config: { mode: 'hybrid' },
      enableUpstream: true,
      autoStartLoops: false,
      replayManager: replayMgr,
      fetchFn: mockFetch,
      now: () => nowMs,
    });

    // 1. /api/history/status reports real recorded frame range
    const histStatusRes = await app.inject({ method: 'GET', url: '/api/history/status' });
    expect(histStatusRes.statusCode).toBe(200);
    const histStatus = histStatusRes.json<{
      hasRecordedHistory: boolean;
      shipFrameCount: number;
      earliestMs: number;
    }>();
    expect(histStatus.hasRecordedHistory).toBe(true);
    expect(histStatus.shipFrameCount).toBe(1);
    expect(histStatus.earliestMs).toBe(nowMs - 60_000);

    // 2. /api/history/snapshot at recorded timestamp returns real recorded ship & no fake flight
    const snapNearRes = await app.inject({
      method: 'GET',
      url: `/api/history/snapshot?at=${nowMs - 55_000}`,
    });
    expect(snapNearRes.statusCode).toBe(200);
    const snapNear = snapNearRes.json<{
      flights: { available: boolean; entities: unknown[] };
      ships: { available: boolean; entities: Array<{ entityId: number }> };
    }>();
    expect(snapNear.flights.available).toBe(false);
    expect(snapNear.flights.entities).toHaveLength(0);
    expect(snapNear.ships.available).toBe(true);
    expect(snapNear.ships.entities[0]!.entityId).toBe(416004579);

    // 3. /api/history/snapshot at 2024-04-03 returns live historical USGS earthquake and honest empty flights/ships
    const snapOldRes = await app.inject({
      method: 'GET',
      url: `/api/history/snapshot?at=${histMs}`,
    });
    expect(snapOldRes.statusCode).toBe(200);
    const snapOld = snapOldRes.json<{
      flights: { available: boolean };
      ships: { available: boolean };
      earthquakes: { source: string; events: Array<{ id: string; magnitude: number }> };
    }>();
    expect(snapOld.flights.available).toBe(false);
    expect(snapOld.ships.available).toBe(false);
    expect(snapOld.earthquakes.source).toBe('live');
    expect(snapOld.earthquakes.events[0]!.id).toBe('us7000m9g4');

    // 4. /api/earthquakes?at=... queries historical earthquakes directly and rejects invalid params with 400
    const eqHistRes = await app.inject({ method: 'GET', url: `/api/earthquakes?at=${histMs}` });
    expect(eqHistRes.statusCode).toBe(200);
    expect(eqHistRes.json<{ events: Array<{ magnitude: number }> }>().events[0]!.magnitude).toBe(7.4);

    expect((await app.inject({ method: 'GET', url: '/api/history/snapshot' })).statusCode).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/api/history/snapshot?at=not-a-date' })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/api/earthquakes?at=bogus' })).statusCode,
    ).toBe(400);

    // 5. /api/entities/ships/416004579 requires explicit ?includeHistory=true when absent from live cache
    // (preserving strict AC-10 404 eviction contract while supporting historical inspection)
    const histEntityRes = await app.inject({
      method: 'GET',
      url: '/api/entities/ships/416004579?includeHistory=true',
    });
    expect(histEntityRes.statusCode).toBe(200);
    expect(histEntityRes.json<EntityMetadataResponse>().name).toBe('EVER FORWARD');

    // AC-10 regression check: live entity recorded in replayManager MUST return 404 after TTL eviction on default route
    let ttlNowMs = Date.UTC(2026, 11, 26, 14, 0, 0);
    const liveCache = new EntityCache<EntityMetadata>({ ttlMs: 60_000, now: () => ttlNowMs });
    const liveMeta: EntityMetadata = {
      id: 0xabcdef,
      entityId: 0xabcdef,
      layer: 'flights',
      callsign: 'CAL008',
      originCountry: 'Taiwan',
      category: 'Heavy',
      lat: 25.033,
      lon: 121.5654,
      alt: 11_000,
      heading: 60,
      speed: 250,
      lastSeenMs: ttlNowMs,
    };
    liveCache.upsert(0xabcdef, liveMeta, ttlNowMs);
    const liveRecorder = new ReplayManager({ initialMode: 'live', recording: true, now: () => ttlNowMs });
    liveRecorder.recordFrame(
      {
        version: BINARY_PROTOCOL_VERSION,
        layer: 'flights',
        timestampMs: ttlNowMs,
        entities: [
          {
            entityId: 0xabcdef,
            lat: 25.033,
            lon: 121.5654,
            alt: 11_000,
            heading: 60,
            speed: 250,
          },
        ],
      },
      [liveMeta],
    );
    const liveApp = await buildServer({
      config: { mode: 'live' },
      enableUpstream: false,
      autoStartLoops: false,
      flightCache: liveCache,
      replayManager: liveRecorder,
      now: () => ttlNowMs,
    });
    try {
      expect((await liveApp.inject({ method: 'GET', url: `/api/entities/flights/${0xabcdef}` })).statusCode).toBe(200);
      ttlNowMs += 60_000;
      expect(liveCache.sweep(ttlNowMs)).toBe(1);
      expect((await liveApp.inject({ method: 'GET', url: `/api/entities/flights/${0xabcdef}` })).statusCode).toBe(404);
      expect(
        (await liveApp.inject({ method: 'GET', url: `/api/entities/flights/${0xabcdef}?includeHistory=true` }))
          .statusCode,
      ).toBe(200);
    } finally {
      await liveApp.close();
    }

    // 6. /api/entities/:layer/:id/track returns chronological waypoints & rejects invalid layer/ID with 400
    const trackRes = await app.inject({ method: 'GET', url: '/api/entities/ships/416004579/track' });
    expect(trackRes.statusCode).toBe(200);
    const trackBody = trackRes.json<{
      layer: string;
      entityId: number;
      points: Array<{ lat: number; lon: number; timestampMs: number }>;
    }>();
    expect(trackBody.layer).toBe('ships');
    expect(trackBody.entityId).toBe(416004579);
    expect(trackBody.points.length).toBeGreaterThanOrEqual(1);
    expect(
      (await app.inject({ method: 'GET', url: '/api/entities/satellites/25544/track' })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/api/entities/flights/bad-id/track' })).statusCode,
    ).toBe(400);

    // 7. /api/cables/:id validates slug and returns fallback when upstream cable is unavailable
    expect((await app.inject({ method: 'GET', url: '/api/cables/INVALID_SLUG!' })).statusCode).toBe(
      400,
    );
    const cableFallback = await app.inject({ method: 'GET', url: '/api/cables/trans-pacific-express' });
    expect(cableFallback.statusCode).toBe(200);
    expect(cableFallback.json<{ id: string; available: boolean }>().available).toBe(false);
  });

  it('proxies and caches TeleGeography submarine cable detail metadata on GET /api/cables/:id', async () => {
    const cableFetch = vi.fn<FetchLike>(async () => ({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        id: 'apg',
        name: 'Asia Pacific Gateway (APG)',
        length: '10,400 km',
        owners: 'Chunghwa Telecom, NTT, Meta',
        rfs: '2016 October',
        is_planned: false,
        landing_points: [
          { id: 'toucheng-taiwan', name: 'Toucheng, Taiwan', country: 'Taiwan' },
          { id: 'shina-japan', name: 'Shima, Japan', country: 'Japan' },
        ],
      }),
    }));

    app = await buildServer({
      config: { mode: 'hybrid' },
      enableUpstream: true,
      autoStartLoops: false,
      fetchFn: cableFetch,
    });

    const first = await app.inject({ method: 'GET', url: '/api/cables/apg' });
    expect(first.statusCode).toBe(200);
    const body1 = first.json<{
      available: boolean;
      name: string;
      lengthLabel: string;
      owners: string;
      landingPoints: Array<{ name: string; country: string }>;
    }>();
    expect(body1.available).toBe(true);
    expect(body1.name).toBe('Asia Pacific Gateway (APG)');
    expect(body1.lengthLabel).toBe('10,400 km');
    expect(body1.landingPoints).toHaveLength(2);
    expect(cableFetch).toHaveBeenCalledTimes(1);

    // Second request hits in-memory cache without re-querying TeleGeography
    const second = await app.inject({ method: 'GET', url: '/api/cables/apg' });
    expect(second.statusCode).toBe(200);
    expect(second.headers['x-meridian-source']).toBe('cache');
    expect(second.headers['cache-control']).toContain('max-age=3600');
    expect(cableFetch).toHaveBeenCalledTimes(1);
  });

  it('enforces UAT hardening: duplicate/invalid query params, strict calendar dates, negative cable cache, consistent hybrid mode & idempotency, and gzip/br compression', async () => {
    const { gunzipSync } = await import('node:zlib');
    const nowMs = Date.UTC(2026, 11, 26, 12, 0, 0);
    const liveFlights = new EntityCache<EntityMetadata>({ ttlMs: 60_000, now: () => nowMs });
    const replayMgr = new ReplayManager({ initialMode: 'live', recording: true, now: () => nowMs });

    // Populate 120 flights to exceed 2 KiB compression threshold on /api/history/snapshot
    const entities = Array.from({ length: 120 }, (_, i) => ({
      entityId: 0x899000 + i,
      lat: 25.033 + i * 0.01,
      lon: 121.565 + i * 0.01,
      alt: 10_500 + i * 10,
      heading: 45,
      speed: 240,
    }));
    const metas: EntityMetadata[] = entities.map((e, i) => ({
      id: e.entityId,
      entityId: e.entityId,
      layer: 'flights',
      callsign: `EVA${100 + i}`,
      originCountry: 'Taiwan',
      category: 'Heavy',
      lat: e.lat,
      lon: e.lon,
      alt: e.alt,
      heading: e.heading,
      speed: e.speed,
      lastSeenMs: nowMs,
    }));
    liveFlights.upsert(metas[0]!.entityId, metas[0]!, nowMs);
    replayMgr.recordFrame(
      { version: BINARY_PROTOCOL_VERSION, layer: 'flights', timestampMs: nowMs - 30_000, entities },
      metas,
    );

    const mockFetch = vi.fn<FetchLike>(async (url) => {
      if (url.includes('submarinecablemap.com')) {
        return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({ type: 'FeatureCollection', features: [] }),
      };
    });

    app = await buildServer({
      config: { mode: 'hybrid' },
      enableUpstream: true,
      autoStartLoops: false,
      flightCache: liveFlights,
      replayManager: replayMgr,
      fetchFn: mockFetch,
      now: () => nowMs,
    });

    // 1. Duplicate or invalid ?includeHistory returns 400 (never 500 TypeError)
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/entities/flights/${0x899000}?includeHistory=true&includeHistory=false`,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/entities/flights/${0x899000}?includeHistory=invalid`,
        })
      ).statusCode,
    ).toBe(400);

    // 2. Consistent hybrid/live status + idempotent POST /api/replay/mode does not inflate frameCount
    const status1 = (await app.inject({ method: 'GET', url: '/api/replay/status' })).json<ReplayStatusResponse>();
    expect(status1).toMatchObject({
      mode: 'live',
      serverMode: 'hybrid',
      streamSource: 'live',
      upstreamEnabled: true,
      recording: true,
    });
    const noopPost = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'hybrid', enableUpstream: true },
    });
    expect(noopPost.statusCode).toBe(200);
    const noopBody = noopPost.json<ReplayStatusResponse>();
    expect(noopBody.mode).toBe('live');
    expect(noopBody.frameCount).toBe(status1.frameCount);

    // 3. Negative caching on unknown cable slugs & strict lowercase hyphen validation
    expect((await app.inject({ method: 'GET', url: '/api/cables/trailing-dash-' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/cables/double--dash' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/cables/UPPER' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/cables/Test-Cable' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/earthquakes?at=1700000000000.5' })).statusCode).toBe(400);
    const neg1 = await app.inject({ method: 'GET', url: '/api/cables/does-not-exist-uat' });
    expect(neg1.statusCode).toBe(200);
    expect(neg1.json<{ available: boolean }>().available).toBe(false);
    const cableCallsAfterFirst = mockFetch.mock.calls.filter(([u]) => u.includes('submarinecablemap')).length;
    expect(cableCallsAfterFirst).toBe(1);
    const neg2 = await app.inject({ method: 'GET', url: '/api/cables/does-not-exist-uat' });
    expect(neg2.statusCode).toBe(200);
    expect(neg2.headers['x-meridian-source']).toBe('cache');
    expect(neg2.headers['cache-control']).toContain('max-age=300');
    expect(mockFetch.mock.calls.filter(([u]) => u.includes('submarinecablemap')).length).toBe(1);

    // 4. Strict windowHours without at, nonexistent calendar dates, future timestamps, empty params -> 400
    expect((await app.inject({ method: 'GET', url: '/api/earthquakes?windowHours=0' })).statusCode).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/api/earthquakes?windowHours=1&windowHours=2' })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/api/history/snapshot?at=2026-02-29T00:00:00Z' })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/api/history/snapshot?at=2026-02-30T00:00:00Z' })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: `/api/history/snapshot?at=${nowMs + 48 * 3600 * 1000}` })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: `/api/history/snapshot?at=${nowMs - 30_000}&maxDriftMs=` })).statusCode,
    ).toBe(400);

    // 5. Gzip compression + optional includeIndex=false shrink /api/history/snapshot dramatically
    const rawSnap = await app.inject({
      method: 'GET',
      url: `/api/history/snapshot?at=${nowMs - 30_000}`,
    });
    expect(rawSnap.statusCode).toBe(200);
    expect(rawSnap.headers.vary).toContain('Accept-Encoding');

    const gzipSnap = await app.inject({
      method: 'GET',
      url: `/api/history/snapshot?at=${nowMs - 30_000}`,
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(gzipSnap.statusCode).toBe(200);
    expect(gzipSnap.headers['content-encoding']).toBe('gzip');
    expect(gzipSnap.rawPayload.byteLength).toBeLessThan(rawSnap.rawPayload.byteLength * 0.4);
    const decodedSnap = JSON.parse(gunzipSync(gzipSnap.rawPayload).toString('utf8')) as {
      flights: { entities: unknown[]; index: unknown[] };
    };
    expect(decodedSnap.flights.entities).toHaveLength(120);
    expect(decodedSnap.flights.index).toHaveLength(120);

    const noIndexSnap = await app.inject({
      method: 'GET',
      url: `/api/history/snapshot?at=${nowMs - 30_000}&includeIndex=false`,
    });
    expect(noIndexSnap.statusCode).toBe(200);
    expect(noIndexSnap.json<{ flights: { index: unknown[] } }>().flights.index).toHaveLength(0);

    // 6. Bundled replay track emits ONLY elapsed frames up to current cursor (no future loop jump) & includes X-Meridian-Source
    await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'replay' },
    });
    const replayMetaRes = await app.inject({
      method: 'GET',
      url: `/api/entities/flights/${0x899001}`,
    });
    const replayMeta = replayMetaRes.json<{ lat: number; lon: number; alt: number; lastSeenMs: number }>();
    const replayTrackRes = await app.inject({
      method: 'GET',
      url: `/api/entities/flights/${0x899001}/track`,
    });
    expect(replayTrackRes.statusCode).toBe(200);
    expect(replayTrackRes.headers['x-meridian-source']).toBe('replay');
    const replayTrack = replayTrackRes.json<{
      source: string;
      points: Array<{ timestampMs: number; lat: number; lon: number; alt: number }>;
    }>();
    expect(replayTrack.source).toBe('replay');
    expect(replayTrack.points.length).toBeGreaterThanOrEqual(1);
    const lastPt = replayTrack.points[replayTrack.points.length - 1]!;
    expect(Math.abs(lastPt.timestampMs - replayMeta.lastSeenMs)).toBeLessThanOrEqual(1_000);
    expect(Math.abs(lastPt.lat - replayMeta.lat)).toBeLessThan(0.01);
    expect(Math.abs(lastPt.alt - replayMeta.alt)).toBeLessThan(1);
  });

  it('enriches flight metadata with offline ICAO airline/model & on-demand ADSBDB lookup without extending EntityCache TTL (AC-10)', async () => {
    let nowMs = 1_766_700_000_000;
    const flightCache = new EntityCache<EntityMetadata>({
      ttlMs: 60_000,
      now: () => nowMs,
    });
    flightCache.upsert(
      0x8990e6,
      {
        id: 0x8990e6,
        entityId: 0x8990e6,
        layer: 'flights',
        callsign: 'EVA198',
        originCountry: 'Taiwan',
        category: 'Heavy',
        lat: 25.08,
        lon: 121.23,
        alt: 10_668,
        heading: 55,
        speed: 250,
        lastSeenMs: nowMs,
      },
      nowMs,
    );

    const adsbdbFetch = vi.fn<FetchLike>(async (url) => {
      if (url.includes('adsbdb.com')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            response: {
              aircraft: {
                type: '777 35EER',
                icao_type: 'B77W',
                manufacturer: 'Boeing',
                registration: 'B-16725',
                registered_owner: 'EVA Air',
                registered_owner_operator_flag_code: 'EVA',
              },
              flightroute: {
                callsign_iata: 'BR198',
                airline: { name: 'EVA Air', icao: 'EVA', iata: 'BR' },
                origin: {
                  iata_code: 'TPE',
                  icao_code: 'RCTP',
                  municipality: 'Taipei',
                  latitude: 25.0777,
                  longitude: 121.2328,
                },
                destination: {
                  iata_code: 'NRT',
                  icao_code: 'RJAA',
                  municipality: 'Tokyo',
                  latitude: 35.7647,
                  longitude: 140.3864,
                },
              },
            },
          }),
        };
      }
      if (url.includes('airlabs.co')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            response: {
              flight_icao: 'EVA198',
              status: 'en-route',
              dep_terminal: '2',
              dep_gate: 'C8',
              dep_time_utc: '2025-12-25 17:00',
              dep_actual_utc: '2025-12-25 17:12',
              dep_delayed: 12,
              arr_terminal: '1',
              arr_gate: '45',
              arr_time_utc: '2025-12-25 19:50',
              arr_estimated_utc: '2025-12-25 20:02',
              arr_delayed: 12,
            },
          }),
        };
      }
      return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    });

    app = await buildServer({
      config: { mode: 'live', airlabsApiKey: 'test_airlabs_key' },
      enableUpstream: true,
      autoStartLoops: false,
      flightCache,
      fetchFn: adsbdbFetch,
      now: () => nowMs,
    });

    // First lookup triggers ADSBDB + optional AirLabs schedule enrichment
    const res1 = await app.inject({ method: 'GET', url: `/api/entities/flights/${0x8990e6}` });
    expect(res1.statusCode).toBe(200);
    const meta1 = res1.json<EntityMetadataResponse>();
    expect(meta1.airline).toBe('EVA Air');
    expect(meta1.airlineIcao).toBe('EVA');
    expect(meta1.flightNumber).toBe('BR198');
    expect(meta1.aircraftType).toBe('B77W');
    expect(meta1.aircraftModel).toBe('Boeing 777-35EER');
    expect(meta1.registration).toBe('B-16725');
    expect(meta1.routeOrigin?.iata).toBe('TPE');
    expect(meta1.routeOrigin?.terminal).toBe('2');
    expect(meta1.routeOrigin?.gate).toBe('C8');
    expect(meta1.routeDestination?.iata).toBe('NRT');
    expect(meta1.flightSchedule?.source).toBe('airlabs');
    expect(meta1.flightSchedule?.arrivalDelayMin).toBe(12);
    expect(meta1.flightSchedule?.totalDistanceKm).toBeGreaterThan(2000);
    expect(adsbdbFetch).toHaveBeenCalledTimes(2);

    // Repeat lookup at +30s hits enricher positive caches (0 new upstream fetches) and MUST NOT refresh EntityCache TTL
    nowMs += 30_000;
    const res2 = await app.inject({ method: 'GET', url: `/api/entities/flights/${0x8990e6}` });
    expect(res2.statusCode).toBe(200);
    expect(res2.json<EntityMetadataResponse>().registration).toBe('B-16725');
    expect(adsbdbFetch).toHaveBeenCalledTimes(2);

    // Advancing another 30s (total 60s since initial upsert) MUST still evict flight from cache (AC-10)
    nowMs += 30_000;
    expect(flightCache.sweep(nowMs)).toBe(1);
    const expiredRes = await app.inject({ method: 'GET', url: `/api/entities/flights/${0x8990e6}` });
    expect(expiredRes.statusCode).toBe(404);
  });

  it('serves GET /api/geo/timezone offline with zero network calls and resolves/caches IP timezone when upstream is enabled', async () => {
    const geoFetch = vi.fn<FetchLike>(async (url) => {
      if (url.includes('get.geojs.io')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            timezone: 'Asia/Taipei',
            city: 'Taipei',
            country: 'Taiwan',
            country_code: 'TW',
          }),
        };
      }
      return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    });

    // Offline replay mode: 0 upstream calls, 200 fallback
    app = await buildServer({
      config: { mode: 'replay' },
      enableUpstream: false,
      autoStartLoops: false,
      fetchFn: geoFetch,
    });
    const offlineRes = await app.inject({ method: 'GET', url: '/api/geo/timezone' });
    expect(offlineRes.statusCode).toBe(200);
    expect(offlineRes.headers['x-meridian-source']).toBe('fallback');
    expect(offlineRes.json<{ source: string; timeZone: string | null }>()).toEqual({
      source: 'fallback',
      timeZone: null,
    });
    expect(geoFetch).not.toHaveBeenCalled();

    const postRes = await app.inject({ method: 'POST', url: '/api/geo/timezone' });
    expect(postRes.statusCode).toBe(405);
    expect(postRes.headers.allow).toBe('GET');

    await app.close();

    // Live mode with upstream enabled: resolves via GeoJS & caches second request
    app = await buildServer({
      config: { mode: 'live' },
      enableUpstream: true,
      autoStartLoops: false,
      fetchFn: geoFetch,
    });
    const liveRes1 = await app.inject({ method: 'GET', url: '/api/geo/timezone' });
    expect(liveRes1.statusCode).toBe(200);
    expect(liveRes1.headers['x-meridian-source']).toBe('live');
    expect(liveRes1.json<{ source: string; timeZone: string; city: string }>()).toMatchObject({
      source: 'ip',
      timeZone: 'Asia/Taipei',
      city: 'Taipei',
    });
    expect(geoFetch).toHaveBeenCalledTimes(1);

    const liveRes2 = await app.inject({ method: 'GET', url: '/api/geo/timezone' });
    expect(liveRes2.statusCode).toBe(200);
    expect(liveRes2.headers['x-meridian-source']).toBe('cache');
    expect(liveRes2.json<{ source: string; timeZone: string }>().source).toBe('cache');
    expect(geoFetch).toHaveBeenCalledTimes(1);
  });
});
