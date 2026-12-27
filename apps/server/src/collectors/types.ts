import type { DataSourceOrigin } from '@meridian/shared';

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type FetchLike = (
  url: string,
  init?: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
  },
) => Promise<FetchResponseLike>;

export interface ClientWebSocketLike {
  readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export type ClientWebSocketFactory = (url: string) => ClientWebSocketLike;

export interface CollectorStatus {
  name: string;
  source: DataSourceOrigin;
  updatedAt: string | null;
  lastAttemptMs: number | null;
  minIntervalMs: number;
}

export interface TelemetryCollector<T> {
  readonly name: string;
  readonly minIntervalMs: number;
  getStatus(): CollectorStatus;
  getSnapshot(): T;
  refresh(force?: boolean): Promise<T>;
  stop(): void;
}
