import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FALLBACK_TLE_TEXT } from '../data/fallbackTle';
import {
  computeOrbitTrajectory,
  parseTleCatalog,
  propagateCatalog,
} from '../workers/sgp4Propagator';
import { SatelliteLayer } from './SatelliteLayer';

describe('SatelliteLayer single draw call, click-picking & orbit line (AC-06 & AC-07)', () => {
  it('renders all satellites in <= 1 Points draw call and attaches a single orbit THREE.Line', () => {
    const layer = new SatelliteLayer(1);
    const catalog = parseTleCatalog(FALLBACK_TLE_TEXT);
    layer.setCatalog(
      catalog.map(({ index, noradId, name, group }) => ({ index, noradId, name, group })),
    );

    const propagated = propagateCatalog(catalog, Date.UTC(2026, 11, 26, 0, 30, 0));
    layer.updatePositions(propagated.positions, propagated.count);

    // Count satellite render primitives inside group
    const pointMeshes = layer.group.children.filter((child) => child instanceof THREE.Points);
    const lineMeshes = layer.group.children.filter((child) => child instanceof THREE.Line);
    expect(pointMeshes).toHaveLength(1);
    expect(lineMeshes).toHaveLength(1);
    expect(layer.points.geometry.drawRange.count).toBe(catalog.length);
    expect(layer.orbitLine.visible).toBe(false);

    // Attach 90-minute predicted orbit for ISS (25544)
    const iss = catalog.find((s) => s.noradId === 25544)!;
    const selected = layer.selectByNoradId(25544);
    expect(selected?.noradId).toBe(25544);

    const orbit = computeOrbitTrajectory(iss, Date.UTC(2026, 11, 26, 0, 30, 0), 90, 180);
    layer.setOrbitTrajectory(orbit.points, orbit.sampleCount);
    expect(layer.orbitLine.visible).toBe(true);
    expect(layer.orbitLine.geometry.drawRange.count).toBe(180);

    layer.dispose();
    layer.dispose(); // idempotent
    expect(layer.isDisposed()).toBe(true);
  });

  it('picks ISS (25544) at its projected screen coordinates and rejects occluded back-side satellites', () => {
    const layer = new SatelliteLayer(1);
    layer.setCatalog([
      { index: 0, noradId: 25544, name: 'ISS (ZARYA)', group: 'STATIONS' },
      { index: 1, noradId: 99999, name: 'OCCLUDED-SAT', group: 'ACTIVE' },
    ]);

    // ISS sits in front of Earth at (0, 0, +107); OCCLUDED-SAT sits behind Earth at (0, 0, -107)
    const positions = new Float32Array([0, 0, 107, 0, 0, -107]);
    layer.updatePositions(positions, 2);

    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 5000);
    camera.position.set(0, 0, 300);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    // Clicking center of 1280x720 viewport hits ISS (25544)
    const hit = layer.pickAtScreenPoint(640, 360, 1280, 720, camera, 16);
    expect(hit).not.toBeNull();
    expect(hit?.meta.noradId).toBe(25544);
    expect(hit?.distancePx).toBeLessThan(1);

    // Move ISS off-center so center only points at Earth + occluded back satellite
    positions[0] = 200;
    layer.updatePositions(positions, 2);
    const occludedHit = layer.pickAtScreenPoint(640, 360, 1280, 720, camera, 16);
    expect(occludedHit).toBeNull();

    layer.dispose();
  });
});
