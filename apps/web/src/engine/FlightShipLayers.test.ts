import {
  BINARY_PROTOCOL_VERSION,
  EARTH_RADIUS_FLIGHTS_BASE,
  EARTH_RADIUS_SHIPS,
  cartesianToLatLonAlt,
  flightAltitudeMetersToSceneRadius,
  type BinaryEntityRecord,
  type TelemetryFrame,
} from '@meridian/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EntityTrackOverlay, buildProjectedCourseVertices, buildTrackVertices } from './EntityTrackOverlay';
import { FlightLayer } from './FlightLayer';
import { ShipLayer } from './ShipLayer';
import {
  MAX_ZOOM_SCALE_MULTIPLIER,
  MIN_ZOOM_SCALE_MULTIPLIER,
  computeZoomCompensatedScale,
} from './dynamicEntityLayer';

function decomposeMatrix(matrix: THREE.Matrix4) {
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  matrix.decompose(pos, quat, scale);
  return { pos, quat, scale };
}

function assertFiniteQuaternion(q: THREE.Quaternion) {
  expect(Number.isFinite(q.x)).toBe(true);
  expect(Number.isFinite(q.y)).toBe(true);
  expect(Number.isFinite(q.z)).toBe(true);
  expect(Number.isFinite(q.w)).toBe(true);
  expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 5);
}

describe('FlightLayer & ShipLayer InstancedMesh + Buffered Interpolation (AC-12)', () => {
  it('renders 5,500+ flights and 5,500+ ships using <= 1 InstancedMesh draw call per layer', () => {
    const flightLayer = new FlightLayer();
    const shipLayer = new ShipLayer();

    const count = 5_500;
    const flights: BinaryEntityRecord[] = Array.from({ length: count }, (_, i) => ({
      entityId: 0x800000 + i,
      lat: ((i % 160) - 80) * 0.9,
      lon: ((i % 360) - 180) * 0.95,
      alt: 9_000 + (i % 4_000),
      heading: i % 360,
      speed: 240,
    }));

    const ships: BinaryEntityRecord[] = Array.from({ length: count }, (_, i) => ({
      entityId: 416_000_000 + i,
      lat: ((i % 140) - 70) * 0.9,
      lon: ((i % 360) - 180) * 0.95,
      alt: 0,
      heading: (i * 7) % 360,
      speed: 8.5,
    }));

    flightLayer.pushFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: 1_000,
      entities: flights,
    });
    shipLayer.pushFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'ships',
      timestampMs: 1_000,
      entities: ships,
    });

    // Strictly <= 1 InstancedMesh render primitive per layer
    const flightMeshes = flightLayer.group.children.filter((c) => c instanceof THREE.InstancedMesh);
    const shipMeshes = shipLayer.group.children.filter((c) => c instanceof THREE.InstancedMesh);
    expect(flightMeshes).toHaveLength(1);
    expect(shipMeshes).toHaveLength(1);

    // Detailed multi-part 3D aircraft & ship silhouettes with per-part vertex shading
    expect(flightLayer.mesh.geometry.hasAttribute('color')).toBe(true);
    expect(flightLayer.mesh.geometry.getAttribute('position').count).toBeGreaterThan(60);
    expect(shipLayer.mesh.geometry.hasAttribute('color')).toBe(true);
    expect(shipLayer.mesh.geometry.getAttribute('position').count).toBeGreaterThan(60);

    expect(flightLayer.mesh.count).toBe(count);
    expect(shipLayer.mesh.count).toBe(count);
    expect(flightLayer.getActiveCount()).toBe(count);
    expect(shipLayer.getActiveCount()).toBe(count);

    // Spot-check altitude clearance and finite quaternions
    const sampleFlightMatrix = flightLayer.getEntityMatrix(0x800000 + 123)!;
    const { pos: fPos, quat: fQuat } = decomposeMatrix(sampleFlightMatrix);
    expect(fPos.length()).toBeGreaterThanOrEqual(EARTH_RADIUS_FLIGHTS_BASE);
    expect(fPos.length()).toBeCloseTo(
      flightAltitudeMetersToSceneRadius(flights[123]!.alt),
      4,
    );
    assertFiniteQuaternion(fQuat);

    const sampleShipMatrix = shipLayer.getEntityMatrix(416_000_000 + 456)!;
    const { pos: sPos, quat: sQuat } = decomposeMatrix(sampleShipMatrix);
    expect(sPos.length()).toBeCloseTo(EARTH_RADIUS_SHIPS, 4);
    assertFiniteQuaternion(sQuat);

    flightLayer.dispose();
    flightLayer.dispose(); // idempotent
    shipLayer.dispose();
    shipLayer.dispose(); // idempotent
    expect(flightLayer.isDisposed()).toBe(true);
    expect(shipLayer.isDisposed()).toBe(true);
  });

  it('interpolates smoothly along the great-circle arc across the +/-180 deg antimeridian with zero radius dip and NaN-free orientation', () => {
    const flightLayer = new FlightLayer();
    const t0 = 1_000_000;
    const t1 = 1_010_000; // 10s interval

    // Eastbound Pacific flight crossing antimeridian from 179.0 E -> -179.0 W at 35 N, climbing 10km -> 12km
    const frame0: TelemetryFrame = {
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: t0,
      entities: [
        { entityId: 0x899001, lat: 35.0, lon: 179.0, alt: 10_000, heading: 90, speed: 250 },
        // Near-polar flight to verify NaN-free orientation near +/-90 deg latitude
        { entityId: 0x899002, lat: 89.999, lon: 0, alt: 10_000, heading: 90, speed: 0 },
      ],
    };
    const frame1: TelemetryFrame = {
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: t1,
      entities: [
        { entityId: 0x899001, lat: 35.0, lon: -179.0, alt: 12_000, heading: 90, speed: 250 },
        { entityId: 0x899002, lat: 89.999, lon: 0, alt: 10_000, heading: 90, speed: 0 },
      ],
    };

    flightLayer.pushFrame(frame0);
    flightLayer.pushFrame(frame1);

    // At tRender = t1 (alpha = 0), entity sits at prev (179 E)
    flightLayer.update(t1);
    expect(flightLayer.getLastAlpha()).toBeCloseTo(0, 6);
    const startPos = flightLayer.getEntityPosition(0x899001)!;
    const startGeo = cartesianToLatLonAlt(startPos.x, startPos.y, startPos.z);
    expect(startGeo.lon).toBeCloseTo(179.0, 2);

    // At tRender = t1 + 5000 (alpha = 0.5), geodesic midpoint MUST cross +/-180 deg (NOT 0 deg Prime Meridian!)
    flightLayer.update(t1 + 5_000);
    expect(flightLayer.getLastAlpha()).toBeCloseTo(0.5, 6);
    const midMatrix = flightLayer.getEntityMatrix(0x899001)!;
    const { pos: midPos, quat: midQuat } = decomposeMatrix(midMatrix);

    const midGeo = cartesianToLatLonAlt(midPos.x, midPos.y, midPos.z);
    expect(Math.abs(midGeo.lon)).toBeGreaterThan(179.9); // Right on the +/-180 antimeridian!
    expect(midGeo.lat).toBeGreaterThan(34.9);
    expect(midGeo.lat).toBeLessThan(35.2);

    // Radius MUST interpolate cleanly between 10 km and 12 km without dipping below clearance
    const expectedMidRadius =
      (flightAltitudeMetersToSceneRadius(10_000) + flightAltitudeMetersToSceneRadius(12_000)) / 2;
    expect(midPos.length()).toBeCloseTo(expectedMidRadius, 4);
    expect(midPos.length()).toBeGreaterThanOrEqual(EARTH_RADIUS_FLIGHTS_BASE);
    assertFiniteQuaternion(midQuat);

    // Forward nose (+Z transformed by quat) must align with eastbound velocity vector across antimeridian
    const noseDir = new THREE.Vector3(0, 0, 1).applyQuaternion(midQuat).normalize();
    const endPosAt1 = flightLayer.getEntityPosition(0x899001)!.clone();
    flightLayer.update(t1 + 10_000);
    const endPos = flightLayer.getEntityPosition(0x899001)!;
    const travelChord = endPos.clone().sub(startPos).normalize();
    expect(noseDir.dot(travelChord)).toBeGreaterThan(0.99);
    expect(endPosAt1.distanceTo(endPos)).toBeGreaterThan(0);

    // Verify stationary near-polar entity produces finite unit quaternion (zero NaN/gimbal lock)
    const polarMatrix = flightLayer.getEntityMatrix(0x899002)!;
    const { quat: polarQuat } = decomposeMatrix(polarMatrix);
    assertFiniteQuaternion(polarQuat);

    // Clamping: alpha stays <= 1 beyond interval
    flightLayer.update(t1 + 50_000);
    expect(flightLayer.getLastAlpha()).toBe(1);

    flightLayer.dispose();
  });

  it('supports click-only screen-space picking on ships with Earth occlusion culling', () => {
    const shipLayer = new ShipLayer();
    shipLayer.pushFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'ships',
      timestampMs: 1000,
      entities: [
        // Front side facing camera at (-300, 0, 0): lat=0, lon=0 -> (-100.12, 0, 0)
        { entityId: 987_654_321, lat: 0, lon: 0, alt: 0, heading: 45, speed: 9.0 },
        // Far side behind Earth: lat=0, lon=180 -> (+100.12, 0, 0)
        { entityId: 416_123_456, lat: 0, lon: 180, alt: 0, heading: 90, speed: 7.5 },
      ],
    });

    const camera = new THREE.PerspectiveCamera(45, 1280 / 720, 0.5, 5000);
    camera.position.set(-300, 0, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    // Viewport center (640, 360) must pick front ship (987654321), NOT occluded ship behind Earth
    const picked = shipLayer.pickAtScreenPoint(640, 360, 1280, 720, camera, 16);
    expect(picked).not.toBeNull();
    expect(picked!.entityId).toBe(987_654_321);
    expect(picked!.layer).toBe('ships');

    // Empty corner picks nothing
    expect(shipLayer.pickAtScreenPoint(10, 10, 1280, 720, camera, 16)).toBeNull();

    shipLayer.dispose();
  });

  it('compensates aircraft and ship world scale with camera distance so zooming in never blows up icons', () => {
    const flightLayer = new FlightLayer();
    const shipLayer = new ShipLayer();

    // Entity sits at lat=0, lon=0 => (-R, 0, 0)
    flightLayer.pushFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: 1_000,
      entities: [{ entityId: 0x899001, lat: 0, lon: 0, alt: 10_000, heading: 90, speed: 240 }],
    });
    shipLayer.pushFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'ships',
      timestampMs: 1_000,
      entities: [{ entityId: 987_654_321, lat: 0, lon: 0, alt: 0, heading: 90, speed: 9.0 }],
    });

    // Orbital overview camera at (-300, 0, 0) -> distance ~200
    const farCam = new THREE.Vector3(-300, 0, 0);
    flightLayer.update(1_000, farCam);
    shipLayer.update(1_000, farCam);
    const farFlightScale = decomposeMatrix(flightLayer.getEntityMatrix(0x899001)!).scale.x;
    const farShipScale = decomposeMatrix(shipLayer.getEntityMatrix(987_654_321)!).scale.x;

    // Close-up zoom camera at (-120, 0, 0) -> 10x closer (distance ~20)
    const closeCam = new THREE.Vector3(-120, 0, 0);
    flightLayer.update(1_000, closeCam);
    shipLayer.update(1_000, closeCam);
    const closeFlightScale = decomposeMatrix(flightLayer.getEntityMatrix(0x899001)!).scale.x;
    const closeShipScale = decomposeMatrix(shipLayer.getEntityMatrix(987_654_321)!).scale.x;

    // World scale must shrink drastically on 10x zoom-in so on-screen size stays comfortable (~1.2x instead of 10x!)
    expect(closeFlightScale).toBeLessThan(farFlightScale * 0.2);
    expect(closeShipScale).toBeLessThan(farShipScale * 0.2);
    expect(closeFlightScale / farFlightScale).toBeGreaterThan(0.08);

    // Pure helper clamping checks
    expect(computeZoomCompensatedScale(200)).toBeCloseTo(1.0, 5);
    expect(computeZoomCompensatedScale(1)).toBe(MIN_ZOOM_SCALE_MULTIPLIER);
    expect(computeZoomCompensatedScale(5000)).toBe(MAX_ZOOM_SCALE_MULTIPLIER);

    flightLayer.dispose();
    shipLayer.dispose();
  });

  it('builds 3D great-circle past track, projected forward course, and flight altitude drop-line in EntityTrackOverlay', () => {
    const overlay = new EntityTrackOverlay();

    const pastVerts = buildTrackVertices('flights', [
      { timestampMs: 1_000, lat: 35, lon: 179.0, alt: 10_000, heading: 90, speed: 245 },
      { timestampMs: 11_000, lat: 35, lon: -179.0, alt: 11_000, heading: 90, speed: 245 },
    ]);
    expect(pastVerts.length).toBeGreaterThanOrEqual(6);
    // Midpoint stays near antimeridian (+X > 75) rather than cutting through 0° longitude
    const midIdx = Math.floor(pastVerts.length / 6) * 3;
    expect(pastVerts[midIdx]).toBeGreaterThan(75);

    const projVerts = buildProjectedCourseVertices('flights', {
      entityId: 0x899001,
      lat: 25.033,
      lon: 121.5654,
      alt: 10_800,
      heading: 55,
      speed: 250,
    });
    expect(projVerts.length).toBeGreaterThan(30);

    overlay.updateTrack(
      'flights',
      [
        { timestampMs: 1_000, lat: 24.8, lon: 121.2, alt: 10_000, heading: 55, speed: 250 },
        { timestampMs: 11_000, lat: 25.033, lon: 121.5654, alt: 10_800, heading: 55, speed: 250 },
      ],
      { entityId: 0x899001, lat: 25.033, lon: 121.5654, alt: 10_800, heading: 55, speed: 250 },
    );
    expect(overlay.group.visible).toBe(true);
    expect(overlay.pastLine.visible).toBe(true);
    expect(overlay.projectedLine.visible).toBe(true);
    expect(overlay.dropLine.visible).toBe(true);
    expect(overlay.getPastPointCount()).toBeGreaterThanOrEqual(2);
    expect(overlay.getProjectedPointCount()).toBeGreaterThanOrEqual(2);

    // Ships suppress altitude vertical drop-line cleanly
    overlay.updateTrack(
      'ships',
      [
        { timestampMs: 1_000, lat: 24.1, lon: 119.8, alt: 0, heading: 30, speed: 8.5 },
        { timestampMs: 6_000, lat: 24.15, lon: 119.85, alt: 0, heading: 30, speed: 8.5 },
      ],
      { entityId: 987_654_321, lat: 24.15, lon: 119.85, alt: 0, heading: 30, speed: 8.5 },
    );
    expect(overlay.dropLine.visible).toBe(false);
    expect(overlay.pastLine.visible).toBe(true);

    overlay.clear();
    expect(overlay.group.visible).toBe(false);
    overlay.dispose();
    expect(overlay.isDisposed()).toBe(true);
  });
});
