import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EARTH_RADIUS_SCENE, latLonAltToCartesian } from '@meridian/shared';
import { describe, expect, it } from 'vitest';
import { FALLBACK_TLE_TEXT } from '../data/fallbackTle';
import {
  createPropagatorWorkerHandler,
  type PropagatorWorkerResponse,
} from './propagator.worker';
import {
  computeOrbitTrajectory,
  computeSatelliteTelemetry,
  parseTleCatalog,
  propagateCatalog,
  type ParsedSatelliteRecord,
} from './sgp4Propagator';

const BUNDLED_TLE_PATH = resolve(__dirname, '../../public/data/satellites.tle');
const EPOCH_MS = Date.UTC(2026, 11, 26, 0, 30, 0);

describe('SGP4 satellite propagation & worker protocol (AC-06 & AC-07)', () => {
  it('parses bundled satellites.tle including ISS (25544) and produces zero NaN positions', () => {
    const bundledText = readFileSync(BUNDLED_TLE_PATH, 'utf8');
    const catalog = parseTleCatalog(bundledText);

    expect(catalog.length).toBeGreaterThanOrEqual(2000);
    const iss = catalog.find((s) => s.noradId === 25544);
    expect(iss).toBeDefined();
    expect(iss?.name).toContain('ISS');

    const { positions, count, validCount } = propagateCatalog(catalog, EPOCH_MS);
    expect(count).toBe(catalog.length);
    expect(validCount).toBe(catalog.length);

    for (let i = 0; i < count; i++) {
      const x = positions[i * 3]!;
      const y = positions[i * 3 + 1]!;
      const z = positions[i * 3 + 2]!;
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      expect(Math.hypot(x, y, z)).toBeGreaterThan(EARTH_RADIUS_SCENE);
    }

    // Verify propagated ISS position agrees with latLonAltToCartesian from telemetry
    const issTelemetry = computeSatelliteTelemetry(iss!, EPOCH_MS);
    expect(issTelemetry).not.toBeNull();
    expect(issTelemetry!.altKm).toBeGreaterThan(350);
    expect(issTelemetry!.altKm).toBeLessThan(460);
    expect(issTelemetry!.velocityKmS).toBeGreaterThan(7.4);
    expect(issTelemetry!.velocityKmS).toBeLessThan(7.9);

    const expectedXyz = latLonAltToCartesian(
      issTelemetry!.lat,
      issTelemetry!.lon,
      issTelemetry!.altKm,
    );
    const issOffset = iss!.index * 3;
    expect(Math.abs(positions[issOffset]! - expectedXyz.x)).toBeLessThan(1e-2);
    expect(Math.abs(positions[issOffset + 1]! - expectedXyz.y)).toBeLessThan(1e-2);
    expect(Math.abs(positions[issOffset + 2]! - expectedXyz.z)).toBeLessThan(1e-2);
  });

  it('propagates 10,000 TLEs in < 50 ms per tick (AC-06 CI ceiling)', () => {
    const base = parseTleCatalog(readFileSync(BUNDLED_TLE_PATH, 'utf8'));
    const tenThousand: ParsedSatelliteRecord[] = [];
    for (let i = 0; i < 10_000; i++) {
      tenThousand.push(base[i % base.length]!);
    }

    // JIT warmup pass
    const reusable = new Float32Array(10_000 * 3);
    propagateCatalog(tenThousand, EPOCH_MS, reusable);

    // Measure 3 consecutive ticks and take median
    const durationsMs: number[] = [];
    for (let run = 0; run < 3; run++) {
      const t0 = performance.now();
      const result = propagateCatalog(tenThousand, EPOCH_MS + run * 1000, reusable);
      const elapsed = performance.now() - t0;
      expect(result.validCount).toBe(10_000);
      durationsMs.push(elapsed);
    }
    durationsMs.sort((a, b) => a - b);
    const medianMs = durationsMs[1]!;
    expect(medianMs).toBeLessThan(50);
  });

  it('generates a 90-minute 180-sample finite 3D orbit trajectory above Earth surface for ISS (AC-07)', () => {
    const catalog = parseTleCatalog(FALLBACK_TLE_TEXT);
    const iss = catalog.find((s) => s.noradId === 25544);
    expect(iss).toBeDefined();

    const { points, sampleCount } = computeOrbitTrajectory(iss!, EPOCH_MS, 90, 180);
    expect(sampleCount).toBe(180);
    expect(points.length).toBe(180 * 3);

    for (let i = 0; i < sampleCount; i++) {
      const x = points[i * 3]!;
      const y = points[i * 3 + 1]!;
      const z = points[i * 3 + 2]!;
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      const r = Math.hypot(x, y, z);
      expect(r).toBeGreaterThan(EARTH_RADIUS_SCENE + 4);
      expect(r).toBeLessThan(EARTH_RADIUS_SCENE + 10);
    }
  });

  it('transfers Float32Array buffers via Transferable list in worker handler', () => {
    const responses: Array<{ msg: PropagatorWorkerResponse; transfer?: Transferable[] }> = [];
    const handleMessage = createPropagatorWorkerHandler((msg, transfer) => {
      responses.push({ msg, transfer });
    });

    handleMessage({ type: 'LOAD_TLE', tleText: FALLBACK_TLE_TEXT });
    expect(responses[0]?.msg.type).toBe('CATALOG_LOADED');
    if (responses[0]?.msg.type !== 'CATALOG_LOADED') return;
    const issSummary = responses[0].msg.summaries.find((s) => s.noradId === 25544);
    expect(issSummary).toBeDefined();

    handleMessage({
      type: 'PROPAGATE',
      timestampMs: EPOCH_MS,
      selectedIndex: issSummary!.index,
    });
    const posReply = responses[1]!;
    expect(posReply.msg.type).toBe('POSITIONS');
    if (posReply.msg.type === 'POSITIONS') {
      expect(posReply.msg.positions).toBeInstanceOf(Float32Array);
      expect(posReply.transfer).toEqual([posReply.msg.positions.buffer]);
      expect(posReply.msg.selectedTelemetry?.noradId).toBe(25544);
    }

    handleMessage({
      type: 'PREDICT_ORBIT',
      index: issSummary!.index,
      timestampMs: EPOCH_MS,
      durationMin: 90,
      steps: 180,
    });
    const orbitReply = responses[2]!;
    expect(orbitReply.msg.type).toBe('ORBIT_TRAJECTORY');
    if (orbitReply.msg.type === 'ORBIT_TRAJECTORY') {
      expect(orbitReply.msg.sampleCount).toBe(180);
      expect(orbitReply.transfer).toEqual([orbitReply.msg.points.buffer]);
      expect(orbitReply.msg.noradId).toBe(25544);
    }
  });
});
