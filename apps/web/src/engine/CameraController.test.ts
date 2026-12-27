import { EARTH_RADIUS_SCENE, MIN_CAMERA_DISTANCE, latLonRadiusToCartesian } from '@meridian/shared';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  CameraController,
  MAX_SURFACE_ROTATE_SPEED,
  MIN_SURFACE_ROTATE_SPEED,
  computeSurfaceTrackedRotateSpeed,
  type ControlsLike,
} from './CameraController';

function createMockControls(): ControlsLike {
  return {
    enabled: true,
    target: new THREE.Vector3(0, 0, 0),
    enableDamping: true,
    dampingFactor: 0.06,
    minDistance: EARTH_RADIUS_SCENE * 1.15,
    maxDistance: EARTH_RADIUS_SCENE * 8,
    update: vi.fn(),
    dispose: vi.fn(),
  };
}

function assertCameraFinite(camera: THREE.PerspectiveCamera) {
  expect(Number.isFinite(camera.position.x)).toBe(true);
  expect(Number.isFinite(camera.position.y)).toBe(true);
  expect(Number.isFinite(camera.position.z)).toBe(true);
  expect(Number.isFinite(camera.up.x)).toBe(true);
  expect(Number.isFinite(camera.up.y)).toBe(true);
  expect(Number.isFinite(camera.up.z)).toBe(true);
  expect(Number.isFinite(camera.quaternion.x)).toBe(true);
  expect(Number.isFinite(camera.quaternion.y)).toBe(true);
  expect(Number.isFinite(camera.quaternion.z)).toBe(true);
  expect(Number.isFinite(camera.quaternion.w)).toBe(true);
  expect(camera.position.length()).toBeGreaterThan(EARTH_RADIUS_SCENE + 2);
}

describe('CameraController — Lock-On Tracking & Polar-Safe Free Orbit Restore (AC-14)', () => {
  it('smoothly converges onto a moving satellite, tracks frame-over-frame, and cleanly restores OrbitControls on unlock', () => {
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 5000);
    camera.position.set(0, 0, 300);
    camera.lookAt(0, 0, 0);
    const controls = createMockControls();

    const controller = new CameraController(camera, controls);
    expect(controller.isLocked()).toBe(false);
    expect(controls.enabled).toBe(true);

    // Lock onto ISS (25544) orbiting eastbound along equator
    controller.lock({ kind: 'satellite', noradId: 25544 });
    expect(controller.isLocked()).toBe(true);
    expect(controls.enabled).toBe(false);

    const targetPos = new THREE.Vector3();
    const orbitRadius = 106.6;
    let lonDeg = 20;

    // Simulate 120 frames at 60 FPS (2 seconds) of smooth orbital motion
    for (let frame = 0; frame < 120; frame++) {
      lonDeg += 0.12;
      const p = latLonRadiusToCartesian(0, lonDeg, orbitRadius);
      targetPos.set(p.x, p.y, p.z);
      controller.update(16.67, targetPos);
      assertCameraFinite(camera);
    }

    // After convergence, camera sits near desired third-person follow point (~22.8 units behind/above target)
    const distToTarget = camera.position.distanceTo(targetPos);
    expect(distToTarget).toBeGreaterThan(15);
    expect(distToTarget).toBeLessThan(35);

    // Camera must be looking toward the target (high dot product between camera forward & direction to target)
    const camForward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    const toTarget = targetPos.clone().sub(camera.position).normalize();
    expect(camForward.dot(toTarget)).toBeGreaterThan(0.98);

    // While locked, OrbitControls.update() was NOT fighting the lock-on camera
    expect(controls.update).not.toHaveBeenCalled();

    // Unlock restores free OrbitControls cleanly with Y-up and origin target
    controller.unlock();
    expect(controller.isLocked()).toBe(false);
    expect(controls.enabled).toBe(true);
    expect(controls.target?.length()).toBe(0);
    expect(camera.up.y).toBeCloseTo(1, 6);
    expect(controls.update).toHaveBeenCalledTimes(1);

    // Subsequent unlocked frame drives OrbitControls normally
    controller.update(16.67);
    expect(controls.update).toHaveBeenCalledTimes(2);

    controller.dispose();
    expect(controller.isDisposed()).toBe(true);
  });

  it('tracks polar passes directly across North Pole (+90) and South Pole (-90) without NaN or gimbal lock', () => {
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 5000);
    camera.position.set(-200, 180, 0);
    const controls = createMockControls();
    const controller = new CameraController(camera, controls);

    controller.lock({ kind: 'flights', entityId: 0x899001 });

    // Fly directly over the North Pole: lat 80 -> 90 (exact pole) -> 80 on opposite meridian
    const polarPath: Array<[number, number]> = [];
    for (let lat = 80; lat <= 90; lat += 0.5) {
      polarPath.push([lat, 0]);
    }
    for (let lat = 89.5; lat >= 80; lat -= 0.5) {
      polarPath.push([lat, 180]);
    }

    const pos = new THREE.Vector3();
    for (const [lat, lon] of polarPath) {
      const c = latLonRadiusToCartesian(lat, lon, 100.9);
      pos.set(c.x, c.y, c.z);
      controller.update(33, pos);
      assertCameraFinite(camera);
    }

    // Now test exact South Pole pass too
    controller.lock({ kind: 'ships', entityId: 987_654_321 });
    for (let lat = -85; lat >= -90; lat -= 0.5) {
      const c = latLonRadiusToCartesian(lat, 45, 100.12);
      pos.set(c.x, c.y, c.z);
      controller.update(33, pos);
      assertCameraFinite(camera);
    }
    // Unlock right at exact South Pole — must NOT produce OrbitControls singularity or NaN
    controller.unlock();
    assertCameraFinite(camera);
    expect(controls.enabled).toBe(true);
    expect(Math.hypot(camera.position.x, camera.position.z)).toBeGreaterThan(0);

    controller.dispose();
  });

  it('swoops safely around the Earth without clipping through the globe when locking onto an antipodal target', () => {
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 5000);
    // Camera starts at +X (lon 180), target sits at -X (lon 0) — exact antipode!
    camera.position.set(300, 0, 0);
    const controls = createMockControls();
    const controller = new CameraController(camera, controls);

    controller.lock({ kind: 'satellite', noradId: 25544 });
    const antipodalTarget = new THREE.Vector3(-106.6, 0, 0);
    const forwardHint = new THREE.Vector3(0, 1, 0);

    for (let step = 0; step < 90; step++) {
      controller.update(20, antipodalTarget, forwardHint);
      assertCameraFinite(camera);
      // Must NEVER dip inside Earth (r = 100) during antipodal swoop!
      expect(camera.position.length()).toBeGreaterThanOrEqual(EARTH_RADIUS_SCENE + 5);
    }

    // Converges closely to the desired follow point
    const expectedFollow = controller.computeDesiredFollowPosition(
      antipodalTarget,
      forwardHint,
      'satellite',
    );
    expect(camera.position.distanceTo(expectedFollow)).toBeLessThan(1.0);

    // Degenerate +/-X collinearity guard: camera aligned along X with up=(1,0,0) must still yield unit quaternion
    camera.position.set(150, 0, 0);
    camera.up.set(1, 0, 0);
    controller.lock({ kind: 'flights', entityId: 1 });
    controller.update(0, new THREE.Vector3(101, 0, 0), new THREE.Vector3(1, 0, 0));
    assertCameraFinite(camera);
    expect(camera.quaternion.length()).toBeCloseTo(1, 5);
    expect(camera.up.length()).toBeCloseTo(1, 5);

    controller.dispose();
  });

  it('dynamically scales OrbitControls rotateSpeed with camera altitude so globe dragging tracks the cursor 1:1', () => {
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 5000);
    camera.position.set(0, 0, 300);
    const controls = createMockControls();
    const controller = new CameraController(camera, controls);

    // Default orbital distance d = 300 (altitude 200 = 2R), fov = 45 deg => exact 1:1 speed = 0.25
    expect(computeSurfaceTrackedRotateSpeed(300, 45)).toBeCloseTo(0.25, 5);
    expect(controls.rotateSpeed).toBeCloseTo(0.25, 5);

    // Zoomed in close (d = 120, altitude 20 = 0.2R) => 10x slower angular rotation so surface tracks mouse 1:1
    camera.position.set(0, 0, 120);
    controller.update(16.67);
    expect(controls.rotateSpeed).toBeCloseTo(0.025, 5);
    expect(controls.rotateSpeed!).toBeLessThan(0.05);

    // Extreme min/max distance clamping stays within safe bounds
    expect(computeSurfaceTrackedRotateSpeed(101, 45)).toBeGreaterThanOrEqual(
      MIN_SURFACE_ROTATE_SPEED,
    );
    expect(computeSurfaceTrackedRotateSpeed(2000, 45)).toBeLessThanOrEqual(
      MAX_SURFACE_ROTATE_SPEED,
    );

    // Altitude-proportional keyboard nudgeZoom steps smoothly through close-up zoom without slamming into minDistance
    controls.minDistance = MIN_CAMERA_DISTANCE;
    camera.position.set(0, 0, 110);
    controller.nudgeZoom(0.76);
    expect(camera.position.length()).toBeCloseTo(107.6, 4);
    expect(camera.position.length()).toBeGreaterThan(105);

    controller.dispose();
  });
});
