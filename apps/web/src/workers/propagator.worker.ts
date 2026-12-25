import type { SatelliteTelemetry } from '@meridian/shared';
import {
  computeOrbitTrajectory,
  computeSatelliteTelemetry,
  parseTleCatalog,
  propagateCatalog,
  type ParsedSatelliteRecord,
  type SatelliteMeta,
} from './sgp4Propagator';

export type PropagatorWorkerRequest =
  | { type: 'LOAD_TLE'; tleText: string }
  | { type: 'PROPAGATE'; timestampMs: number; selectedIndex?: number | null }
  | {
      type: 'PREDICT_ORBIT';
      index: number;
      timestampMs: number;
      durationMin?: number;
      steps?: number;
    };

export type PropagatorWorkerResponse =
  | { type: 'CATALOG_LOADED'; summaries: SatelliteMeta[]; count: number }
  | {
      type: 'POSITIONS';
      timestampMs: number;
      positions: Float32Array;
      count: number;
      validCount: number;
      selectedTelemetry: SatelliteTelemetry | null;
    }
  | {
      type: 'ORBIT_TRAJECTORY';
      index: number;
      noradId: number;
      timestampMs: number;
      points: Float32Array;
      sampleCount: number;
      telemetry: SatelliteTelemetry | null;
    }
  | { type: 'ERROR'; message: string };

export type PostWorkerMessageFn = (
  message: PropagatorWorkerResponse,
  transfer?: Transferable[],
) => void;

/**
 * Pure message handler factory used both inside the browser Web Worker and
 * directly in automated unit tests (preserving exact Transferable buffer contracts).
 */
export function createPropagatorWorkerHandler(postMessage: PostWorkerMessageFn) {
  let catalog: ParsedSatelliteRecord[] = [];

  return function handleMessage(request: PropagatorWorkerRequest): void {
    try {
      switch (request.type) {
        case 'LOAD_TLE': {
          catalog = parseTleCatalog(request.tleText);
          const summaries: SatelliteMeta[] = catalog.map((rec) => ({
            index: rec.index,
            noradId: rec.noradId,
            name: rec.name,
            group: rec.group,
          }));
          postMessage({
            type: 'CATALOG_LOADED',
            summaries,
            count: catalog.length,
          });
          return;
        }

        case 'PROPAGATE': {
          const { positions, count, validCount } = propagateCatalog(catalog, request.timestampMs);
          let selectedTelemetry: SatelliteTelemetry | null = null;
          if (
            typeof request.selectedIndex === 'number' &&
            request.selectedIndex >= 0 &&
            request.selectedIndex < catalog.length
          ) {
            selectedTelemetry = computeSatelliteTelemetry(
              catalog[request.selectedIndex]!,
              request.timestampMs,
            );
          }

          postMessage(
            {
              type: 'POSITIONS',
              timestampMs: request.timestampMs,
              positions,
              count,
              validCount,
              selectedTelemetry,
            },
            [positions.buffer],
          );
          return;
        }

        case 'PREDICT_ORBIT': {
          const record = catalog[request.index];
          if (!record) {
            postMessage({
              type: 'ERROR',
              message: `Unknown satellite index: ${request.index}`,
            });
            return;
          }

          const { points, sampleCount } = computeOrbitTrajectory(
            record,
            request.timestampMs,
            request.durationMin ?? 90,
            request.steps ?? 180,
          );
          const telemetry = computeSatelliteTelemetry(record, request.timestampMs);

          postMessage(
            {
              type: 'ORBIT_TRAJECTORY',
              index: record.index,
              noradId: record.noradId,
              timestampMs: request.timestampMs,
              points,
              sampleCount,
              telemetry,
            },
            [points.buffer],
          );
          return;
        }
      }
    } catch (err) {
      postMessage({
        type: 'ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };
}

interface WorkerGlobalScopeLike {
  onmessage: ((event: MessageEvent<PropagatorWorkerRequest>) => void) | null;
  postMessage(message: PropagatorWorkerResponse, transfer?: Transferable[]): void;
}

// Bind automatically only when executed inside a Web Worker global scope (not DOM/Node).
if (
  typeof self !== 'undefined' &&
  typeof (self as unknown as { document?: unknown }).document === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function'
) {
  const scope = self as unknown as WorkerGlobalScopeLike;
  const handler = createPropagatorWorkerHandler((msg, transfer) => {
    if (transfer && transfer.length > 0) {
      scope.postMessage(msg, transfer);
    } else {
      scope.postMessage(msg);
    }
  });
  scope.onmessage = (event) => {
    handler(event.data);
  };
}
