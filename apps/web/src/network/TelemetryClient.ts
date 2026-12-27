import {
  decodeTelemetryFrame,
  type DataSourceOrigin,
  type EarthquakesResponse,
  type EntityIndexResponse,
  type EntityMetadata,
  type EntityTrackResponse,
  type GeoTimezoneResponse,
  type HistoricalEarthquakesResponse,
  type HistorySnapshotResponse,
  type HistoryStatusResponse,
  type ReplayMode,
  type ReplayStatusResponse,
  type ServerMode,
  type SubmarineCableDetailResponse,
  type TelemetryFrame,
  type TelemetryLayer,
  type WsStatusMessage,
} from '@meridian/shared';
import { FALLBACK_TLE_TEXT } from '../data/fallbackTle';

export interface BrowserWebSocketLike {
  binaryType: string;
  readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  close(code?: number, reason?: string): void;
}

export type BrowserWebSocketFactory = (url: string) => BrowserWebSocketLike;

export interface FetchResponseMinimal {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type BrowserFetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<FetchResponseMinimal>;

export interface TleFetchResult {
  tleText: string;
  source: DataSourceOrigin | 'bundled';
}

export interface TelemetryClientOptions {
  wsUrl?: string;
  apiBaseUrl?: string;
  bundledTleUrl?: string;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  webSocketFactory?: BrowserWebSocketFactory;
  fetchFn?: BrowserFetchLike;
  onFrame?: (frame: TelemetryFrame) => void;
  onStatus?: (status: WsStatusMessage) => void;
  onConnectionChange?: (state: 'connecting' | 'connected' | 'offline') => void;
}

function resolveDefaultWsUrl(): string | null {
  if (typeof window === 'undefined' || !window.location?.host) return null;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/telemetry`;
}

function parseTleSourceHeader(raw: string | null | undefined): DataSourceOrigin {
  if (raw === 'live' || raw === 'cache' || raw === 'fallback') return raw;
  return 'fallback';
}

/**
 * Browser telemetry client managing WebSocket binary frame reception,
 * exponential-backoff reconnection, and REST metadata/TLE/replay lookups.
 */
export class TelemetryClient {
  private readonly wsUrl: string | null;
  private readonly apiBaseUrl: string;
  private readonly bundledTleUrl: string;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly webSocketFactory: BrowserWebSocketFactory | null;
  private readonly fetchFn: BrowserFetchLike | null;
  private readonly onFrame?: (frame: TelemetryFrame) => void;
  private readonly onStatus?: (status: WsStatusMessage) => void;
  private readonly onConnectionChange?: (state: 'connecting' | 'connected' | 'offline') => void;

  private socket: BrowserWebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private abortController: AbortController | null;
  private disposed = false;

  constructor(options: TelemetryClientOptions = {}) {
    this.wsUrl = options.wsUrl ?? resolveDefaultWsUrl();
    this.apiBaseUrl = (options.apiBaseUrl ?? '').replace(/\/$/, '');
    this.bundledTleUrl = options.bundledTleUrl ?? '/data/satellites.tle';
    this.reconnectBaseDelayMs = Math.max(100, options.reconnectBaseDelayMs ?? 1_000);
    this.reconnectMaxDelayMs = Math.max(
      this.reconnectBaseDelayMs,
      options.reconnectMaxDelayMs ?? 15_000,
    );
    this.webSocketFactory =
      options.webSocketFactory ??
      (typeof WebSocket === 'function'
        ? (url: string) => new WebSocket(url) as unknown as BrowserWebSocketLike
        : null);
    this.fetchFn =
      options.fetchFn ??
      (typeof fetch === 'function' ? (fetch.bind(globalThis) as unknown as BrowserFetchLike) : null);
    this.onFrame = options.onFrame;
    this.onStatus = options.onStatus;
    this.onConnectionChange = options.onConnectionChange;
    this.abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
  }

  public connect(): void {
    if (this.disposed || this.socket || !this.wsUrl || !this.webSocketFactory) {
      return;
    }

    this.clearReconnectTimer();
    this.onConnectionChange?.('connecting');

    try {
      const ws = this.webSocketFactory(this.wsUrl);
      ws.binaryType = 'arraybuffer';
      this.socket = ws;

      ws.onopen = () => {
        if (this.disposed) {
          ws.close(1000, 'client disposed');
          return;
        }
        this.reconnectAttempt = 0;
        this.onConnectionChange?.('connected');
      };

      ws.onmessage = (event) => {
        if (this.disposed) return;
        void this.handleIncomingMessage(event.data);
      };

      ws.onerror = () => {
        // Error is followed by onclose in standard WebSocket lifecycle
      };

      ws.onclose = () => {
        if (this.socket === ws) {
          this.socket = null;
        }
        if (this.disposed) return;
        this.onConnectionChange?.('offline');
        this.scheduleReconnect();
      };
    } catch {
      this.socket = null;
      this.onConnectionChange?.('offline');
      this.scheduleReconnect();
    }
  }

  private async handleIncomingMessage(data: unknown): Promise<void> {
    if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as Partial<WsStatusMessage>;
        if (parsed && parsed.type === 'status' && parsed.counts) {
          this.onStatus?.(parsed as WsStatusMessage);
        }
      } catch {
        // Ignore non-JSON text frames
      }
      return;
    }

    let binaryInput: ArrayBuffer | ArrayBufferView | null = null;
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      binaryInput = data;
    } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
      try {
        binaryInput = await data.arrayBuffer();
      } catch {
        return;
      }
    }

    if (!binaryInput || this.disposed) return;

    try {
      const frame = decodeTelemetryFrame(binaryInput);
      this.onFrame?.(frame);
    } catch {
      // Ignore corrupted/unexpected binary packets safely
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delayMs = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectBaseDelayMs * Math.pow(2, Math.min(this.reconnectAttempt, 6)),
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /**
   * Fetch TLE catalog with cascading offline-first fallback:
   *   1. Backend proxy GET /api/satellites/tle (reads X-Meridian-Source)
   *   2. Static bundled /data/satellites.tle
   *   3. Inline FALLBACK_TLE_TEXT
   */
  public async fetchTle(): Promise<TleFetchResult> {
    if (!this.fetchFn) {
      return { tleText: FALLBACK_TLE_TEXT, source: 'fallback' };
    }

    const signal = this.abortController?.signal;

    // 1. Prefer backend telemetry proxy when available
    try {
      const res = await this.fetchFn(`${this.apiBaseUrl}/api/satellites/tle`, { signal });
      if (res.ok) {
        const text = await res.text();
        if (text.trim().length > 0 && text.includes('1 ') && text.includes('2 ')) {
          return {
            tleText: text,
            source: parseTleSourceHeader(res.headers?.get('X-Meridian-Source')),
          };
        }
      }
    } catch {
      // Backend offline — fall through to static bundled TLE
    }

    // 2. Fallback to static bundled TLE catalog
    try {
      const res = await this.fetchFn(this.bundledTleUrl, { signal });
      if (res.ok) {
        const text = await res.text();
        if (text.trim().length > 0) {
          return { tleText: text, source: 'bundled' };
        }
      }
    } catch {
      // Static file unreachable — fall through to inline TLE
    }

    return { tleText: FALLBACK_TLE_TEXT, source: 'fallback' };
  }

  public async fetchEntityMetadata(
    layer: TelemetryLayer,
    entityId: number,
    options?: { includeHistory?: boolean },
  ): Promise<EntityMetadata | null> {
    if (!this.fetchFn || this.disposed) return null;
    try {
      const qs = options?.includeHistory ? '?includeHistory=true' : '';
      const res = await this.fetchFn(
        `${this.apiBaseUrl}/api/entities/${encodeURIComponent(layer)}/${encodeURIComponent(String(entityId))}${qs}`,
        { signal: this.abortController?.signal },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as EntityMetadata;
      return body && typeof body.entityId === 'number' ? body : null;
    } catch {
      return null;
    }
  }

  public async fetchEntityTrack(
    layer: TelemetryLayer,
    entityId: number,
  ): Promise<EntityTrackResponse | null> {
    if (!this.fetchFn || this.disposed) return null;
    try {
      const res = await this.fetchFn(
        `${this.apiBaseUrl}/api/entities/${encodeURIComponent(layer)}/${encodeURIComponent(String(entityId))}/track`,
        { signal: this.abortController?.signal },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as Partial<EntityTrackResponse>;
      if (!body || !Array.isArray(body.points)) return null;
      return body as EntityTrackResponse;
    } catch {
      return null;
    }
  }

  public async fetchCableDetail(cableId: string): Promise<SubmarineCableDetailResponse | null> {
    if (!this.fetchFn || this.disposed || !cableId.trim()) return null;
    try {
      const res = await this.fetchFn(
        `${this.apiBaseUrl}/api/cables/${encodeURIComponent(cableId.trim().toLowerCase())}`,
        { signal: this.abortController?.signal },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as Partial<SubmarineCableDetailResponse>;
      if (!body || typeof body.id !== 'string' || typeof body.available !== 'boolean') return null;
      return body as SubmarineCableDetailResponse;
    } catch {
      return null;
    }
  }

  public async fetchEarthquakes(
    atMs?: number,
  ): Promise<EarthquakesResponse | HistoricalEarthquakesResponse | null> {
    if (!this.fetchFn || this.disposed) return null;
    try {
      const url =
        atMs !== undefined && Number.isFinite(atMs)
          ? `${this.apiBaseUrl}/api/earthquakes?at=${encodeURIComponent(String(Math.round(atMs)))}`
          : `${this.apiBaseUrl}/api/earthquakes`;
      const res = await this.fetchFn(url, {
        signal: this.abortController?.signal,
      });
      if (!res.ok) return null;
      const body = (await res.json()) as Partial<EarthquakesResponse>;
      if (!body || !Array.isArray(body.events)) return null;
      return body as EarthquakesResponse;
    } catch {
      return null;
    }
  }

  public async fetchHistoryStatus(): Promise<HistoryStatusResponse | null> {
    if (!this.fetchFn || this.disposed) return null;
    try {
      const res = await this.fetchFn(`${this.apiBaseUrl}/api/history/status`, {
        signal: this.abortController?.signal,
      });
      if (!res.ok) return null;
      const body = (await res.json()) as Partial<HistoryStatusResponse>;
      if (!body || typeof body.hasRecordedHistory !== 'boolean') return null;
      return body as HistoryStatusResponse;
    } catch {
      return null;
    }
  }

  public async fetchHistorySnapshot(
    atMs: number,
    maxDriftMs?: number,
  ): Promise<HistorySnapshotResponse | null> {
    if (!this.fetchFn || this.disposed || !Number.isFinite(atMs)) return null;
    try {
      const params = new URLSearchParams({ at: String(Math.round(atMs)) });
      if (maxDriftMs !== undefined && Number.isFinite(maxDriftMs)) {
        params.set('maxDriftMs', String(Math.round(maxDriftMs)));
      }
      const res = await this.fetchFn(
        `${this.apiBaseUrl}/api/history/snapshot?${params.toString()}`,
        {
          signal: this.abortController?.signal,
        },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as Partial<HistorySnapshotResponse>;
      if (!body || !body.flights || !body.ships || !body.earthquakes) return null;
      return body as HistorySnapshotResponse;
    } catch {
      return null;
    }
  }

  public async fetchEntityIndex(): Promise<EntityIndexResponse | null> {
    if (!this.fetchFn || this.disposed) return null;
    try {
      const res = await this.fetchFn(`${this.apiBaseUrl}/api/entities/index`, {
        signal: this.abortController?.signal,
      });
      if (!res.ok) return null;
      const body = (await res.json()) as Partial<EntityIndexResponse>;
      if (!body || !Array.isArray(body.flights) || !Array.isArray(body.ships)) return null;
      return body as EntityIndexResponse;
    } catch {
      return null;
    }
  }

  public async fetchReplayStatus(): Promise<ReplayStatusResponse | null> {
    if (!this.fetchFn || this.disposed) return null;
    try {
      const res = await this.fetchFn(`${this.apiBaseUrl}/api/replay/status`, {
        signal: this.abortController?.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as ReplayStatusResponse;
    } catch {
      return null;
    }
  }

  public async fetchGeoTimezone(): Promise<GeoTimezoneResponse | null> {
    if (!this.fetchFn || this.disposed) return null;
    try {
      const res = await this.fetchFn(`${this.apiBaseUrl}/api/geo/timezone`, {
        headers: { Accept: 'application/json' },
        signal: this.abortController?.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as GeoTimezoneResponse;
    } catch {
      return null;
    }
  }

  public async setReplayMode(
    mode: ReplayMode | ServerMode,
    options?: { enableUpstream?: boolean },
  ): Promise<ReplayStatusResponse | null> {
    if (!this.fetchFn || this.disposed) return null;
    try {
      const payload: { mode: ReplayMode | ServerMode; enableUpstream?: boolean } = { mode };
      if (options?.enableUpstream !== undefined) {
        payload.enableUpstream = options.enableUpstream;
      }
      const res = await this.fetchFn(`${this.apiBaseUrl}/api/replay/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: this.abortController?.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as ReplayStatusResponse;
    } catch {
      return null;
    }
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearReconnectTimer();
    this.abortController?.abort();
    this.abortController = null;

    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;

      if (ws.readyState === 0) {
        // Defer close until handshake finishes so the browser sends a clean WebSocket Close frame
        // instead of aborting the TCP socket mid-upgrade (avoids ECONNRESET in dev proxies &
        // Chrome's "closed before connection is established" warning under React StrictMode).
        ws.onopen = () => {
          ws.onopen = null;
          try {
            ws.close(1000, 'client disposed');
          } catch {
            // Ignore teardown close error
          }
        };
      } else {
        ws.onopen = null;
        if (ws.readyState === 1) {
          try {
            ws.close(1000, 'client disposed');
          } catch {
            // Ignore teardown close error
          }
        }
      }
    }
  }
}
