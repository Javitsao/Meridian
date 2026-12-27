import {
  encodeTelemetryFrame,
  type TelemetryFrame,
  type WsStatusMessage,
} from '@meridian/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TelemetryClient,
  type BrowserFetchLike,
  type BrowserWebSocketLike,
} from './TelemetryClient';

describe('TelemetryClient binary WebSocket & REST fallback', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('decodes binary flight/ship frames, parses status messages, and reconnects after disconnect', () => {
    vi.useFakeTimers();

    const sockets: BrowserWebSocketLike[] = [];
    const wsFactory = vi.fn((_url: string): BrowserWebSocketLike => {
      const ws: BrowserWebSocketLike = {
        binaryType: '',
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        close: vi.fn(),
      };
      sockets.push(ws);
      return ws;
    });

    const frames: TelemetryFrame[] = [];
    const statuses: WsStatusMessage[] = [];
    const connStates: string[] = [];

    const client = new TelemetryClient({
      wsUrl: 'ws://127.0.0.1:3001/ws/telemetry',
      reconnectBaseDelayMs: 500,
      webSocketFactory: wsFactory,
      onFrame: (f) => frames.push(f),
      onStatus: (s) => statuses.push(s),
      onConnectionChange: (c) => connStates.push(c),
    });

    client.connect();
    expect(wsFactory).toHaveBeenCalledTimes(1);
    const ws1 = sockets[0]!;
    expect(ws1.binaryType).toBe('arraybuffer');

    ws1.onopen?.({});
    expect(connStates).toEqual(['connecting', 'connected']);

    // Receive JSON status envelope
    ws1.onmessage?.({
      data: JSON.stringify({
        type: 'status',
        mode: 'replay',
        counts: { satellites: 2500, flights: 320, ships: 320, earthquakes: 10 },
        serverTimeMs: 1_766_700_000_000,
      }),
    });
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.mode).toBe('replay');

    // Receive valid binary ship frame with 9-digit MMSI
    const shipBuf = encodeTelemetryFrame({
      layer: 'ships',
      timestampMs: 1_766_700_000_000,
      entities: [
        { entityId: 987_654_321, lat: 24.1, lon: 119.8, alt: 0, heading: 30, speed: 9.2 },
      ],
    });
    ws1.onmessage?.({ data: shipBuf });
    expect(frames).toHaveLength(1);
    expect(frames[0]!.layer).toBe('ships');
    expect(frames[0]!.entities[0]!.entityId).toBe(987_654_321);

    // Corrupted binary packet is ignored safely without crashing
    ws1.onmessage?.({ data: new ArrayBuffer(4) });
    expect(frames).toHaveLength(1);

    // Disconnect triggers exponential-backoff reconnect
    ws1.onclose?.({});
    expect(connStates.at(-1)).toBe('offline');
    vi.advanceTimersByTime(500);
    expect(wsFactory).toHaveBeenCalledTimes(2);

    client.dispose();
    expect(client.isDisposed()).toBe(true);
    expect(sockets[1]!.close).toHaveBeenCalledTimes(1);
  });

  it('fetches TLE from backend /api/satellites/tle first and falls back cleanly when offline', async () => {
    const fetchMock = vi.fn<BrowserFetchLike>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k.toLowerCase() === 'x-meridian-source' ? 'cache' : null) },
      text: async () =>
        'ISS (ZARYA)\n1 25544U 98067A   26360.00000000  .00001200  00000-0  10000-4 0  9995\n2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49815350000018\n',
      json: async () => ({}),
    });

    const client = new TelemetryClient({ fetchFn: fetchMock });
    const liveRes = await client.fetchTle();
    expect(liveRes.source).toBe('cache');
    expect(liveRes.tleText).toContain('25544');

    // When both backend and static bundled URL fail, falls back to inline TLE
    fetchMock.mockRejectedValue(new Error('Offline'));
    const fallbackRes = await client.fetchTle();
    expect(fallbackRes.source).toBe('fallback');
    expect(fallbackRes.tleText).toContain('25544');

    // Fetches USGS earthquakes & entity search index cleanly
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          source: 'fallback',
          updatedAt: '2026-12-26T00:00:00.000Z',
          events: [
            {
              id: 'eq-1',
              lat: 23.81,
              lon: 121.65,
              depthKm: 18,
              magnitude: 5.4,
              place: 'Hualien',
              timeMs: 1_766_700_000_000,
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          flights: [{ entityId: 0x899001, callsign: 'EVA101', name: 'EVA101 Commercial' }],
          ships: [{ entityId: 987_654_321, callsign: 'M654321', name: 'EVER VOYAGER 102' }],
        }),
      });

    const eqRes = await client.fetchEarthquakes();
    expect(eqRes?.events).toHaveLength(1);
    const idxRes = await client.fetchEntityIndex();
    expect(idxRes?.flights[0]?.callsign).toBe('EVA101');
    expect(idxRes?.ships[0]?.entityId).toBe(987_654_321);

    client.dispose();
  });

  it('defers WebSocket close until handshake finishes when disposed while CONNECTING (StrictMode safe)', () => {
    const closeSpy = vi.fn();
    const ws: BrowserWebSocketLike = {
      binaryType: '',
      readyState: 0, // WebSocket.CONNECTING
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      close: closeSpy,
    };

    const connStates: string[] = [];
    const client = new TelemetryClient({
      wsUrl: 'ws://127.0.0.1:3001/ws/telemetry',
      webSocketFactory: () => ws,
      onConnectionChange: (s) => connStates.push(s),
    });

    client.connect();
    expect(connStates).toEqual(['connecting']);

    // Dispose during CONNECTING: must NOT abort handshake immediately
    client.dispose();
    expect(client.isDisposed()).toBe(true);
    expect(closeSpy).not.toHaveBeenCalled();

    // Once handshake completes, socket sends clean Close(1000) without triggering 'connected'
    ws.readyState = 1;
    ws.onopen?.({});
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledWith(1000, 'client disposed');
    expect(connStates).toEqual(['connecting']);
  });
});
