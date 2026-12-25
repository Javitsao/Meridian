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
import { loadConfig } from './config.js';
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

    // Earthquakes endpoint returns fallback events offline
    const eqRes = await app.inject({ method: 'GET', url: '/api/earthquakes' });
    expect(eqRes.statusCode).toBe(200);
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

    // Toggle replay mode -> live -> replay via POST /api/replay/mode and confirm recording flag + live WS update
    const toLiveRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'live' },
    });
    expect(toLiveRes.statusCode).toBe(200);
    expect(toLiveRes.json<ReplayStatusResponse>()).toMatchObject({
      mode: 'live',
      recording: true,
    });

    const backToReplayRes = await app.inject({
      method: 'POST',
      url: '/api/replay/mode',
      payload: { mode: 'replay' },
    });
    expect(backToReplayRes.statusCode).toBe(200);
    expect(backToReplayRes.json<ReplayStatusResponse>()).toMatchObject({
      mode: 'replay',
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
      recording: true,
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
      recording: true,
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
});
