import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EntityMetadata } from '@meridian/shared';
import { describe, expect, it, vi } from 'vitest';
import { EntityCache } from '../cache/entityCache.js';
import { INLINE_FALLBACK_TLE_TEXT } from '../data/fallbackFixtures.js';
import { AisStreamCollector } from './aisstream.js';
import {
  AircraftEnricher,
  applyOfflineFlightEnrichment,
  parseAdsbdbPayload,
  parseAirLabsFlightPayload,
  parseAirLabsUtcMs,
  parseHexdbPayload,
} from './aircraftEnricher.js';
import { CelesTrakCollector } from './celestrak.js';
import {
  GeoTimezoneResolver,
  extractPublicClientIp,
  isValidIanaTimeZone,
} from './geoTimezone.js';
import { OpenSkyCollector } from './opensky.js';
import {
  OPENWATERS_CORRIDORS,
  OpenWatersCollector,
  decodeAisShipType,
  resolveFlagCountryName,
} from './openwaters.js';
import type { ClientWebSocketLike, FetchLike } from './types.js';
import { UsgsCollector } from './usgs.js';

describe('Upstream telemetry collectors, rate-limit guards & fallbacks (AC-09)', () => {
  it('CelesTrakCollector enforces 2h minimum poll interval, persists disk cache, and falls back gracefully on upstream errors', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'meridian-celestrak-'));
    try {
      let nowMs = 1_766_700_000_000;
      const fetchMock = vi.fn<FetchLike>().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => INLINE_FALLBACK_TLE_TEXT,
        json: async () => ({}),
      });

      const collector = new CelesTrakCollector({
        enableUpstream: true,
        minIntervalMs: 7_200_000,
        cacheDir: tempDir,
        fetchFn: fetchMock,
        now: () => nowMs,
      });

      // First refresh succeeds and writes disk cache
      const first = await collector.refresh();
      expect(first.source).toBe('live');
      expect(first.satelliteCount).toBeGreaterThanOrEqual(5);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Immediate burst calls within 2h MUST NOT invoke upstream fetch
      nowMs += 60_000;
      await collector.refresh();
      nowMs += 3_600_000;
      await collector.refresh();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // After 2h interval elapses, upstream failure degrades cleanly to 'cache' without dropping data
      nowMs = 1_766_700_000_000 + 7_200_000;
      fetchMock.mockRejectedValueOnce(new Error('Network offline'));
      const degraded = await collector.refresh();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(degraded.source).toBe('cache');
      expect(degraded.satelliteCount).toBe(first.satelliteCount);

      // New collector instance pointing at same cacheDir loads persisted disk cache offline
      const reloaded = new CelesTrakCollector({
        enableUpstream: false,
        cacheDir: tempDir,
        now: () => nowMs,
      });
      expect(reloaded.getSnapshot().source).toBe('cache');
      expect(reloaded.getSnapshot().satelliteCount).toBe(first.satelliteCount);

      // Fresh disk cache (< 2h old) prevents redundant CelesTrak requests on restart (avoids IP 403)
      const restartFetch = vi.fn<FetchLike>().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => INLINE_FALLBACK_TLE_TEXT,
        json: async () => ({}),
      });
      const restartedFresh = new CelesTrakCollector({
        enableUpstream: true,
        minIntervalMs: 7_200_000,
        cacheDir: tempDir,
        fetchFn: restartFetch,
        now: () => 1_766_700_000_000 + 300_000, // 5 min after first successful fetch
      });
      const fromDisk = await restartedFresh.refresh();
      expect(fromDisk.source).toBe('cache');
      expect(fromDisk.satelliteCount).toBe(first.satelliteCount);
      expect(restartFetch).not.toHaveBeenCalled();

      // Concurrent refresh() calls share a single in-flight fetch so callers don't receive stale fallback
      let resolveSlowFetch!: () => void;
      const slowFetch = vi.fn<FetchLike>(
        () =>
          new Promise((resolvePromise) => {
            resolveSlowFetch = () =>
              resolvePromise({
                ok: true,
                status: 200,
                text: async () => INLINE_FALLBACK_TLE_TEXT,
                json: async () => ({}),
              });
          }),
      );
      const concurrentCollector = new CelesTrakCollector({
        enableUpstream: true,
        minIntervalMs: 7_200_000,
        fetchFn: slowFetch,
        now: () => nowMs,
      });
      const p1 = concurrentCollector.refresh();
      const p2 = concurrentCollector.refresh();
      resolveSlowFetch();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(slowFetch).toHaveBeenCalledTimes(1);
      expect(r1.source).toBe('live');
      expect(r2.source).toBe('live');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('OpenSkyCollector enforces 10s poll guard, parses state vectors, and degrades safely on HTTP 429/errors', async () => {
    let nowMs = 1_766_700_000_000;
    const cache = new EntityCache<EntityMetadata>({ ttlMs: 60_000, now: () => nowMs });
    const fetchMock = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        time: Math.floor(nowMs / 1000),
        states: [
          ['89900a', 'EVA012  ', 'Taiwan', 1766700000, 1766700000, 121.56, 25.03, 10668, false, 245.5, 58.2],
          ['bad-hex!', 'INVALID', 'Nowhere', 1766700000, 1766700000, 0, 0, 0, false, 0, 0],
        ],
      }),
    });

    const collector = new OpenSkyCollector({
      cache,
      enableUpstream: true,
      minIntervalMs: 10_000,
      bbox: { lamin: 20, lomin: 115, lamax: 30, lomax: 130 },
      fetchFn: fetchMock,
      now: () => nowMs,
    });

    const first = await collector.refresh();
    expect(first.source).toBe('live');
    expect(first.entities).toHaveLength(1);
    expect(first.entities[0]!.entityId).toBe(0x89900a);
    expect(first.entities[0]!.callsign).toBe('EVA012');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toContain('lamin=20');

    // Burst call 3 seconds later must be blocked by rate guard
    nowMs += 3_000;
    await collector.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 10s, upstream 429 rate-limit degrades cleanly to 'cache' keeping valid cached flight
    nowMs += 8_000;
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      text: async () => 'Too Many Requests',
      json: async () => ({}),
    });
    const after429 = await collector.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(after429.source).toBe('cache');
    expect(after429.entities).toHaveLength(1);
  });

  it('AisStreamCollector skips connection without API key and parses live AIS WS messages when configured', () => {
    const nowMs = 1_766_700_000_000;
    const cache = new EntityCache<EntityMetadata>({ ttlMs: 900_000, now: () => nowMs });

    const createdSockets: Array<{ sent: string[]; ws: ClientWebSocketLike }> = [];
    const wsFactory = vi.fn((_url: string): ClientWebSocketLike => {
      const sent: string[] = [];
      const ws: ClientWebSocketLike = {
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: (data: string) => sent.push(data),
        close: vi.fn(),
      };
      createdSockets.push({ sent, ws });
      return ws;
    });

    // Without API key -> zero upstream connections attempted
    const noKeyCollector = new AisStreamCollector({
      cache,
      enableUpstream: true,
      webSocketFactory: wsFactory,
      now: () => nowMs,
    });
    noKeyCollector.start();
    expect(wsFactory).not.toHaveBeenCalled();

    // With API key -> sends subscription and ingests 9-digit MMSI position reports
    const liveCollector = new AisStreamCollector({
      cache,
      apiKey: 'demo-key',
      enableUpstream: true,
      webSocketFactory: wsFactory,
      now: () => nowMs,
    });
    liveCollector.start();
    expect(wsFactory).toHaveBeenCalledTimes(1);

    const { ws, sent } = createdSockets[0]!;
    ws.onopen?.({});
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!).APIKey).toBe('demo-key');

    ws.onmessage?.({
      data: JSON.stringify({
        MessageType: 'PositionReport',
        MetaData: { MMSI: 987_654_321, ShipName: 'EVER GIVEN' },
        Message: {
          PositionReport: {
            UserID: 987_654_321,
            Latitude: 24.5,
            Longitude: 120.1,
            Sog: 18.0,
            Cog: 42.5,
            TrueHeading: 43,
          },
        },
      }),
    });

    const ship = cache.get(987_654_321);
    expect(ship).toBeDefined();
    expect(ship!.entityId).toBe(987_654_321);
    expect(ship!.name).toBe('EVER GIVEN');
    expect(ship!.speed).toBeCloseTo(18 * 0.514444, 1);
    expect(liveCollector.getStatus().source).toBe('live');

    liveCollector.stop();
    expect(ws.close).toHaveBeenCalledTimes(1);
  });

  it('UsgsCollector enforces 5-minute poll guard and falls back to bundled earthquakes when unreachable', async () => {
    let nowMs = 1_766_700_000_000;
    const fetchMock = vi.fn<FetchLike>().mockRejectedValueOnce(new Error('Offline'));

    const collector = new UsgsCollector({
      enableUpstream: true,
      minIntervalMs: 300_000,
      fetchFn: fetchMock,
      now: () => nowMs,
    });

    // Offline failure keeps fallback events cleanly
    const failed = await collector.refresh();
    expect(failed.source).toBe('fallback');
    expect(failed.events.length).toBeGreaterThanOrEqual(5);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Burst call within 5 minutes is blocked
    nowMs += 60_000;
    await collector.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 5 minutes, live GeoJSON succeeds
    nowMs = 1_766_700_000_000 + 300_000;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        type: 'FeatureCollection',
        features: [
          {
            id: 'us7000test',
            geometry: { type: 'Point', coordinates: [121.6, 23.9, 15.2] },
            properties: { mag: 5.7, place: 'Hualien, Taiwan', time: nowMs - 10_000 },
          },
        ],
      }),
    });

    const live = await collector.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(live.source).toBe('live');
    expect(live.events).toHaveLength(1);
    expect(live.events[0]!.id).toBe('us7000test');
    expect(live.events[0]!.magnitude).toBe(5.7);

    // Historical FDSNWS query fetches exact [T-24h, T] window and caches 5-min buckets
    const hualienMs = Date.UTC(2024, 3, 3, 6, 0, 0);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        type: 'FeatureCollection',
        features: [
          {
            id: 'us7000m9g4',
            geometry: { type: 'Point', coordinates: [121.56, 23.81, 34.8] },
            properties: { mag: 7.4, place: '18 km SSW of Hualien City, Taiwan', time: hualienMs - 21_600_000 },
          },
        ],
      }),
    });
    const hist1 = await collector.fetchHistorical(hualienMs, 24);
    expect(hist1.source).toBe('live');
    expect(hist1.events).toHaveLength(1);
    expect(hist1.events[0]!.magnitude).toBe(7.4);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]![0]).toContain('fdsnws/event/1/query');
    expect(fetchMock.mock.calls[2]![0]).toContain('starttime=2024-04-02T06%3A00%3A00.000Z');

    // Second query inside the same 5-minute bucket hits in-memory cache (no extra network call)
    const hist2 = await collector.fetchHistorical(hualienMs + 60_000, 24);
    expect(hist2.events).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Offline historical query filters cached events honestly without calling network
    collector.setUpstreamEnabled(false);
    const offlineHist = await collector.fetchHistorical(Date.UTC(2020, 0, 1, 0, 0, 0), 24);
    expect(offlineHist.events).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('OpenWatersCollector rotates <=100 sq deg corridors with zero API key, decodes AIS types/flags, and honors 429 Retry-After backoff', async () => {
    // Verify every configured corridor fits safely inside Open Waters anonymous 100 sq deg cap
    for (const c of OPENWATERS_CORRIDORS) {
      const area = (c.latMax - c.latMin) * (c.lonMax - c.lonMin);
      expect(area, `Corridor ${c.name} exceeds 100 sq deg`).toBeLessThanOrEqual(100);
      expect(c.latMin).toBeLessThan(c.latMax);
      expect(c.lonMin).toBeLessThan(c.lonMax);
    }

    expect(decodeAisShipType(70)).toBe('Cargo');
    expect(decodeAisShipType(80)).toBe('Tanker');
    expect(decodeAisShipType(60)).toBe('Passenger');
    expect(decodeAisShipType(30)).toBe('Fishing');
    expect(resolveFlagCountryName('TW')).toBe('Taiwan');
    expect(resolveFlagCountryName('JP')).toBe('Japan');

    let nowMs = 1_766_700_000_000;
    const cache = new EntityCache<EntityMetadata>({ ttlMs: 900_000, now: () => nowMs });
    const fetchMock = vi.fn<FetchLike>().mockResolvedValueOnce({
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
              sog: 14.0,
              cog: 185.2,
              heading: 186,
              seen: '2026-12-25T16:59:00Z',
            },
          },
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [121.0, 24.0] },
            properties: { mmsi: 994161001, name: 'BUOY', kind: 'aton' },
          },
        ],
      }),
    });

    const collector = new OpenWatersCollector({
      cache,
      enableUpstream: true,
      minIntervalMs: 4_000,
      apiKey: 'ow_optional_token',
      fetchFn: fetchMock,
      now: () => nowMs,
    });

    const first = await collector.refresh();
    expect(first.source).toBe('live');
    expect(first.entities).toHaveLength(1);
    expect(first.entities[0]!.entityId).toBe(416004579);
    expect(first.entities[0]!.name).toBe('EVER FORWARD');
    expect(first.entities[0]!.callsign).toBe('BKSG');
    expect(first.entities[0]!.originCountry).toBe('Taiwan');
    expect(first.entities[0]!.category).toBe('Cargo');
    expect(first.entities[0]!.speed).toBeCloseTo(14 * 0.514444, 2);

    // Check latMin,lonMin,latMax,lonMax bbox order and Bearer token
    const calledUrl = fetchMock.mock.calls[0]![0];
    expect(calledUrl).toContain('bbox=21%2C117%2C27%2C126');
    expect(calledUrl).toContain('kind=vessel');
    expect(fetchMock.mock.calls[0]![1]?.headers?.Authorization).toBe('Bearer ow_optional_token');

    // Burst call within 4s is blocked by rate guard
    nowMs += 2_000;
    await collector.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 4s, HTTP 429 triggers Retry-After backoff and preserves cached vessel
    nowMs += 3_000;
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: { get: (name) => (name.toLowerCase() === 'retry-after' ? '30' : null) },
      text: async () => 'Rate limited',
      json: async () => ({}),
    });
    const after429 = await collector.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(after429.source).toBe('cache');
    expect(after429.entities).toHaveLength(1);

    // Subsequent refresh within 30s Retry-After window is suppressed cleanly
    nowMs += 10_000;
    await collector.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('AircraftEnricher decodes airlines offline with zero I/O, caches ADSBDB primary + HexDB fallback, deduplicates concurrent lookups, and caches 404s', async () => {
    const nowMs = 1_766_700_000_000;
    const baseFlight: EntityMetadata = {
      id: 0x8990e6,
      entityId: 0x8990e6,
      layer: 'flights',
      callsign: 'EVA198',
      originCountry: 'Taiwan',
      category: 'Heavy',
      aircraftType: 'B77W',
      lat: 25.08,
      lon: 121.23,
      alt: 10_668,
      heading: 55,
      speed: 250,
      lastSeenMs: nowMs,
    };

    // 1. Offline pure decoding (0 network calls)
    const offlineOnly = applyOfflineFlightEnrichment(baseFlight);
    expect(offlineOnly.airline).toBe('EVA Air');
    expect(offlineOnly.airlineIcao).toBe('EVA');
    expect(offlineOnly.airlineIata).toBe('BR');
    expect(offlineOnly.flightNumber).toBe('BR198');
    expect(offlineOnly.aircraftModel).toBe('Boeing 777-300ER');

    const fetchMock = vi.fn<FetchLike>();
    const offlineEnricher = new AircraftEnricher({
      enableUpstream: false,
      fetchFn: fetchMock,
      now: () => nowMs,
    });
    const offlineResult = await offlineEnricher.enrichFlight(baseFlight);
    expect(offlineResult.airline).toBe('EVA Air');
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Online ADSBDB primary lookup + positive cache hit
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        response: {
          aircraft: {
            type: '777 35EER',
            icao_type: 'B77W',
            manufacturer: 'Boeing',
            mode_s: '8990E6',
            registration: 'B-16725',
            registered_owner_country_name: 'Taiwan',
            registered_owner_operator_flag_code: 'EVA',
            registered_owner: 'EVA Air',
          },
          flightroute: {
            callsign_iata: 'BR198',
            airline: { name: 'EVA Air', icao: 'EVA', iata: 'BR' },
            origin: { iata_code: 'TPE', icao_code: 'RCTP', municipality: 'Taipei', name: 'Taiwan Taoyuan Intl' },
            destination: { iata_code: 'NRT', icao_code: 'RJAA', municipality: 'Tokyo', name: 'Narita Intl' },
          },
        },
      }),
    });

    const onlineEnricher = new AircraftEnricher({
      enableUpstream: true,
      fetchFn: fetchMock,
      now: () => nowMs,
    });
    const enriched1 = await onlineEnricher.enrichFlight({ ...baseFlight, aircraftType: undefined });
    expect(enriched1.aircraftType).toBe('B77W');
    expect(enriched1.aircraftModel).toBe('Boeing 777-35EER');
    expect(enriched1.registration).toBe('B-16725');
    expect(enriched1.airline).toBe('EVA Air');
    expect(enriched1.flightNumber).toBe('BR198');
    expect(enriched1.routeOrigin?.iata).toBe('TPE');
    expect(enriched1.routeDestination?.iata).toBe('NRT');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toContain('/8990E6?callsign=EVA198');

    // Repeat call hits positive cache (0 new network calls)
    const enriched2 = await onlineEnricher.enrichFlight({ ...baseFlight, aircraftType: undefined });
    expect(enriched2.registration).toBe('B-16725');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3. Single-flight deduplication for concurrent uncached calls
    let resolveInFlight!: (val: Awaited<ReturnType<FetchLike>>) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Awaited<ReturnType<FetchLike>>>((resolve) => {
          resolveInFlight = resolve;
        }),
    );
    const bawFlight: EntityMetadata = {
      ...baseFlight,
      id: 0x4005c1,
      entityId: 0x4005c1,
      callsign: 'BAW117',
      aircraftType: undefined,
    };
    const [p1, p2] = [onlineEnricher.enrichFlight(bawFlight), onlineEnricher.enrichFlight(bawFlight)];
    resolveInFlight({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        response: {
          aircraft: {
            type: '777 236ER',
            icao_type: 'B772',
            manufacturer: 'Boeing',
            registration: 'G-RAES',
            registered_owner: 'British Airways',
            registered_owner_operator_flag_code: 'BAW',
          },
        },
      }),
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.registration).toBe('G-RAES');
    expect(r2.registration).toBe('G-RAES');
    expect(r1.aircraftModel).toBe('Boeing 777-236ER');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 4. HexDB fallback when ADSBDB returns 404
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => '',
        json: async () => ({ response: 'unknown aircraft' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          ModeS: '780123',
          Registration: 'B-18901',
          Manufacturer: 'Airbus',
          ICAOTypeCode: 'A359',
          Type: 'A350 941',
          RegisteredOwners: 'China Airlines',
          OperatorFlagCode: 'CAL',
        }),
      });
    const hexFlight: EntityMetadata = {
      ...baseFlight,
      id: 0x780123,
      entityId: 0x780123,
      callsign: 'CAL008',
      aircraftType: undefined,
    };
    const hexRes = await onlineEnricher.enrichFlight(hexFlight);
    expect(hexRes.aircraftType).toBe('A359');
    expect(hexRes.aircraftModel).toBe('Airbus A350-941');
    expect(hexRes.registration).toBe('B-18901');
    expect(hexRes.airline).toBe('China Airlines');
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // 5. Double 404 negative cache prevents repeated upstream queries
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => '', json: async () => ({}) })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => '', json: async () => ({}) });
    const unknownFlight: EntityMetadata = {
      ...baseFlight,
      id: 0x000001,
      entityId: 0x000001,
      callsign: 'SJX800',
      aircraftType: undefined,
    };
    const miss1 = await onlineEnricher.enrichFlight(unknownFlight);
    expect(miss1.airline).toBe('STARLUX Airlines'); // offline callsign fallback still works!
    expect(miss1.flightNumber).toBe('JX800');
    expect(fetchMock).toHaveBeenCalledTimes(6);

    const miss2 = await onlineEnricher.enrichFlight(unknownFlight);
    expect(miss2.airline).toBe('STARLUX Airlines');
    expect(fetchMock).toHaveBeenCalledTimes(6);

    // Direct parser unit checks
    expect(parseAdsbdbPayload({ response: 'unknown aircraft' })).toBeNull();
    expect(parseHexdbPayload({})).toBeNull();
    expect(parseAirLabsUtcMs('2026-12-27 07:45')).toBe(Date.UTC(2026, 11, 27, 7, 45, 0));
    expect(parseAirLabsUtcMs('2026-02-30 12:00')).toBeUndefined();
  });

  it('AircraftEnricher computes zero-key great-circle ETD/ETA from ADSBDB airport coords and upgrades to AirLabs official schedules with cache & rate-limit backoff', async () => {
    let nowMs = Date.UTC(2026, 11, 27, 9, 0, 0);
    const midFlight: EntityMetadata = {
      id: 0x8990e6,
      entityId: 0x8990e6,
      layer: 'flights',
      callsign: 'EVA198',
      originCountry: 'Taiwan',
      category: 'Heavy',
      lat: 29.8,
      lon: 130.0,
      alt: 10_668,
      heading: 52,
      speed: 250,
      lastSeenMs: nowMs,
    };

    const adsbdbWithCoords = {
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
    };

    // 1. Zero-key Plan A: ADSBDB coords -> estimated departure, arrival, ETE & progress (no AirLabs request)
    const zeroKeyFetch = vi.fn<FetchLike>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => adsbdbWithCoords,
    });
    const zeroKeyEnricher = new AircraftEnricher({
      enableUpstream: true,
      fetchFn: zeroKeyFetch,
      now: () => nowMs,
    });
    const planA = await zeroKeyEnricher.enrichFlight(midFlight);
    expect(zeroKeyFetch).toHaveBeenCalledTimes(1);
    expect(planA.routeOrigin?.lat).toBeCloseTo(25.0777, 3);
    expect(planA.routeDestination?.lon).toBeCloseTo(140.3864, 3);
    expect(planA.flightSchedule?.source).toBe('estimated');
    expect(planA.flightSchedule?.progressRatio).toBeGreaterThan(0.35);
    expect(planA.flightSchedule?.departureEstimatedMs).toBeLessThan(nowMs);
    expect(planA.flightSchedule?.arrivalEstimatedMs).toBeGreaterThan(nowMs);
    expect(planA.flightSchedule?.remainingMinutes).toBeGreaterThan(50);

    // 2. Plan B with AIRLABS_API_KEY: official scheduled/actual times, delay, terminal/gate + 10m cache
    const dualFetch = vi.fn<FetchLike>(async (url) => {
      if (url.includes('adsbdb.com')) {
        return { ok: true, status: 200, text: async () => '', json: async () => adsbdbWithCoords };
      }
      if (url.includes('airlabs.co')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            response: {
              flight_icao: 'EVA198',
              flight_iata: 'BR198',
              status: 'en-route',
              dep_iata: 'TPE',
              dep_terminal: '2',
              dep_gate: 'C8',
              dep_time_utc: '2026-12-27 07:30',
              dep_actual_utc: '2026-12-27 07:45',
              dep_delayed: 15,
              arr_iata: 'NRT',
              arr_terminal: '1',
              arr_gate: '45',
              arr_time_utc: '2026-12-27 10:20',
              arr_estimated_utc: '2026-12-27 10:35',
              arr_delayed: 15,
            },
          }),
        };
      }
      return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    });

    const planBEnricher = new AircraftEnricher({
      enableUpstream: true,
      airlabsApiKey: 'demo_airlabs_key',
      fetchFn: dualFetch,
      now: () => nowMs,
    });
    const planB1 = await planBEnricher.enrichFlight(midFlight);
    expect(dualFetch).toHaveBeenCalledTimes(2);
    expect(planB1.flightSchedule?.source).toBe('airlabs');
    expect(planB1.flightSchedule?.status).toBe('en-route');
    expect(planB1.flightSchedule?.departureScheduledMs).toBe(Date.UTC(2026, 11, 27, 7, 30));
    expect(planB1.flightSchedule?.departureActualMs).toBe(Date.UTC(2026, 11, 27, 7, 45));
    expect(planB1.flightSchedule?.arrivalEstimatedMs).toBe(Date.UTC(2026, 11, 27, 10, 35));
    expect(planB1.flightSchedule?.arrivalDelayMin).toBe(15);
    expect(planB1.flightSchedule?.remainingMinutes).toBe(95);
    expect(planB1.flightSchedule?.progressRatio).toBeGreaterThan(0.35);
    expect(planB1.routeOrigin?.terminal).toBe('2');
    expect(planB1.routeOrigin?.gate).toBe('C8');
    expect(planB1.routeDestination?.terminal).toBe('1');
    expect(planB1.routeDestination?.gate).toBe('45');

    // Second call within 10m hits both positive caches (0 new requests)
    nowMs += 60_000;
    const planB2 = await planBEnricher.enrichFlight({ ...midFlight, lastSeenMs: nowMs });
    expect(dualFetch).toHaveBeenCalledTimes(2);
    expect(planB2.flightSchedule?.remainingMinutes).toBe(94);

    // 3. AirLabs quota error triggers backoff and falls back cleanly to Plan A kinematics
    const quotaParsed = parseAirLabsFlightPayload({ error: { code: 'month_limit_exceeded' } });
    expect(quotaParsed.quotaExceeded).toBe(true);
    expect(quotaParsed.result).toBeNull();

    const rateLimitFetch = vi.fn<FetchLike>(async (url) => {
      if (url.includes('adsbdb.com')) {
        return { ok: true, status: 200, text: async () => '', json: async () => adsbdbWithCoords };
      }
      return { ok: false, status: 429, text: async () => 'Too Many Requests', json: async () => ({}) };
    });
    const fallbackEnricher = new AircraftEnricher({
      enableUpstream: true,
      airlabsApiKey: 'throttled_key',
      fetchFn: rateLimitFetch,
      now: () => nowMs,
    });
    const degraded1 = await fallbackEnricher.enrichFlight(midFlight);
    expect(degraded1.flightSchedule?.source).toBe('estimated');
    expect(rateLimitFetch).toHaveBeenCalledTimes(2);

    // Subsequent call for another flight skips AirLabs during 30m rate-limit backoff
    const otherFlight: EntityMetadata = { ...midFlight, id: 0x8990e7, entityId: 0x8990e7, callsign: 'EVA196' };
    await fallbackEnricher.enrichFlight(otherFlight);
    expect(rateLimitFetch.mock.calls.filter(([u]) => u.includes('airlabs.co'))).toHaveLength(1);
  });

  it('GeoTimezoneResolver resolves IANA timezone via GeoJS primary + ipwho.is fallback, caches per IP, validates public IPs, and stays zero-I/O offline', async () => {
    expect(extractPublicClientIp('127.0.0.1')).toBeNull();
    expect(extractPublicClientIp('::ffff:127.0.0.1')).toBeNull();
    expect(extractPublicClientIp('192.168.1.5')).toBeNull();
    expect(extractPublicClientIp('10.0.0.1')).toBeNull();
    expect(extractPublicClientIp('::1')).toBeNull();
    expect(extractPublicClientIp('not-an-ip')).toBeNull();
    expect(extractPublicClientIp('1.1.1.1')).toBe('1.1.1.1');
    expect(isValidIanaTimeZone('Asia/Taipei')).toBe(true);
    expect(isValidIanaTimeZone('Mars/Olympus')).toBe(false);

    const fetchMock = vi.fn<FetchLike>();
    const offline = new GeoTimezoneResolver({ enableUpstream: false, fetchFn: fetchMock });
    expect(await offline.resolve('1.1.1.1')).toEqual({ source: 'fallback', timeZone: null });
    expect(fetchMock).not.toHaveBeenCalled();

    // Primary GeoJS lookup for local dev (loopback -> self endpoint) + positive cache
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        timezone: 'Asia/Taipei',
        city: 'Taipei',
        country: 'Taiwan',
        country_code: 'TW',
      }),
    });
    const resolver = new GeoTimezoneResolver({ enableUpstream: true, fetchFn: fetchMock });
    const first = await resolver.resolve('127.0.0.1');
    expect(first).toEqual({
      source: 'ip',
      timeZone: 'Asia/Taipei',
      city: 'Taipei',
      country: 'Taiwan',
      countryCode: 'TW',
    });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://get.geojs.io/v1/ip/geo.json');

    const cached = await resolver.resolve('::1');
    expect(cached.source).toBe('cache');
    expect(cached.timeZone).toBe('Asia/Taipei');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Public IP falls back to ipwho.is when GeoJS fails or returns invalid timezone
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({ timezone: 'Invalid/Zone' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          success: true,
          city: 'Tokyo',
          country: 'Japan',
          country_code: 'JP',
          timezone: { id: 'Asia/Tokyo' },
        }),
      });
    const pubRes = await resolver.resolve('8.8.8.8');
    expect(pubRes).toEqual({
      source: 'ip',
      timeZone: 'Asia/Tokyo',
      city: 'Tokyo',
      country: 'Japan',
      countryCode: 'JP',
    });
    expect(fetchMock.mock.calls[1]![0]).toBe('https://get.geojs.io/v1/ip/geo/8.8.8.8.json');
    expect(fetchMock.mock.calls[2]![0]).toBe('https://ipwho.is/8.8.8.8');
  });
});
