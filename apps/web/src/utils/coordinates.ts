import {
  CALIBRATION_POINTS,
  EARTH_RADIUS_SCENE,
  UV_LON_OFFSET_DEG,
  cartesianToLatLonAlt,
  computeSubsolarPoint,
  haversineKm,
  latLonAltToCartesian,
  latLonRadiusToCartesian,
} from '@meridian/shared';
import * as THREE from 'three';

export {
  CALIBRATION_POINTS,
  cartesianToLatLonAlt,
  computeSubsolarPoint,
  haversineKm,
  latLonAltToCartesian,
  latLonRadiusToCartesian,
};

/**
 * Convert geodetic (latDeg, lonDeg, altKm) into a Three.js Vector3.
 */
export function latLonToVector3(
  latDeg: number,
  lonDeg: number,
  altKm: number = 0,
  target: THREE.Vector3 = new THREE.Vector3(),
  radiusScene: number = EARTH_RADIUS_SCENE,
  lonOffsetDeg: number = UV_LON_OFFSET_DEG,
): THREE.Vector3 {
  const { x, y, z } = latLonAltToCartesian(latDeg, lonDeg, altKm, radiusScene, lonOffsetDeg);
  return target.set(x, y, z);
}

/**
 * Convert geodetic (latDeg, lonDeg) at an explicit scene radius into a Three.js Vector3.
 */
export function latLonRadiusToVector3(
  latDeg: number,
  lonDeg: number,
  radius: number,
  target: THREE.Vector3 = new THREE.Vector3(),
  lonOffsetDeg: number = UV_LON_OFFSET_DEG,
): THREE.Vector3 {
  const { x, y, z } = latLonRadiusToCartesian(latDeg, lonDeg, radius, lonOffsetDeg);
  return target.set(x, y, z);
}

/**
 * Compute the unit Three.js sun direction vector for a given UTC epoch timestamp.
 */
export function subsolarDirectionToVector3(
  timestampMs: number,
  target: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  const { direction } = computeSubsolarPoint(timestampMs);
  return target.set(direction.x, direction.y, direction.z).normalize();
}

/**
 * Spherical linear interpolation (SLERP) along the great-circle arc between two
 * vectors, projected onto `targetRadius` so interpolated paths never dip inside the globe.
 */
export function slerpOnSphere(
  from: THREE.Vector3,
  to: THREE.Vector3,
  alpha: number,
  targetRadius: number,
  target: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  const t = Math.max(0, Math.min(1, alpha));
  const a = from.clone().normalize();
  const b = to.clone().normalize();

  const dot = Math.max(-1, Math.min(1, a.dot(b)));
  if (dot > 0.999995) {
    return target.copy(a).lerp(b, t).normalize().multiplyScalar(targetRadius);
  }

  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);
  if (sinOmega < 1e-6) {
    return target.copy(a).multiplyScalar(targetRadius);
  }

  const weightA = Math.sin((1 - t) * omega) / sinOmega;
  const weightB = Math.sin(t * omega) / sinOmega;
  return target
    .set(
      a.x * weightA + b.x * weightB,
      a.y * weightA + b.y * weightB,
      a.z * weightA + b.z * weightB,
    )
    .normalize()
    .multiplyScalar(targetRadius);
}
