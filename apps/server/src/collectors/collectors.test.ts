import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EntityMetadata } from '@meridian/shared';
import { describe, expect, it, vi } from 'vitest';
import { EntityCache } from '../cache/entityCache.js';
import { INLINE_FALLBACK_TLE_TEXT } from '../data/fallbackFixtures.js';
import { AisStreamCollector } from './aisstream.js';
import { CelesTrakCollector } from './celestrak.js';
import { OpenSkyCollector } from './opensky.js';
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
  });
});
