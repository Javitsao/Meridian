import {
  EARTH_RADIUS_FLIGHTS_BASE,
  EARTH_RADIUS_KM,
  EARTH_RADIUS_SCENE,
  FLIGHT_ALT_KM_SCALE,
  UV_LON_OFFSET_DEG,
} from './constants.js';
import type { CartesianPoint, GeodeticPoint, SubsolarPoint } from './types.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MS_PER_DAY = 86_400_000;
const UNIX_EPOCH_JULIAN_DATE = 2440587.5;
const J2000_JULIAN_DATE = 2451545.0;

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, got: ${String(value)}`);
  }
}

export function degToRad(degrees: number): number {
  return degrees * DEG_TO_RAD;
}

export function radToDeg(radians: number): number {
  return radians * RAD_TO_DEG;
}

/** Normalize any finite angle in degrees to [0, 360). */
export function normalizeDegrees360(degrees: number): number {
  assertFinite(degrees, 'degrees');
  const mod = ((degrees % 360) + 360) % 360;
  return mod >= 360 || mod === 0 ? 0 : mod;
}

/** Normalize any finite longitude in degrees to (-180, 180]. */
export function normalizeLongitudeDeg(lonDeg: number): number {
  assertFinite(lonDeg, 'lonDeg');
  const shifted = ((((lonDeg + 180) % 360) + 360) % 360) - 180;
  if (shifted <= -180 || shifted > 180) {
    return 180;
  }
  return cleanZero(shifted);
}

/**
 * Convert altitude in kilometers above Earth surface into scene radius units.
 * Clamps below Earth center (-EARTH_RADIUS_KM) to radius 0 so coordinates never
 * invert through the origin to the antipode.
 */
export function altitudeKmToSceneRadius(
  altKm: number,
  radiusScene: number = EARTH_RADIUS_SCENE,
): number {
  assertFinite(altKm, 'altKm');
  assertFinite(radiusScene, 'radiusScene');
  if (radiusScene <= 0) {
    throw new RangeError(`radiusScene must be > 0, got: ${String(radiusScene)}`);
  }
  return Math.max(0, radiusScene * (1 + altKm / EARTH_RADIUS_KM));
}

/**
 * Convert flight altitude in meters above MSL into scene radius units per SPEC 3.1:
 *   r = 100.35 + max(0, altMeters / 1000) * 0.05
 */
export function flightAltitudeMetersToSceneRadius(altMeters: number): number {
  assertFinite(altMeters, 'altMeters');
  return EARTH_RADIUS_FLIGHTS_BASE + Math.max(0, altMeters / 1000) * FLIGHT_ALT_KM_SCALE;
}

/**
 * Convert geodetic latitude/longitude and explicit scene radius to Three.js
 * right-handed Y-up Cartesian coordinates:
 *   x = -r * cos(lat) * cos(lon)
 *   y =  r * sin(lat)
 *   z =  r * cos(lat) * sin(lon)
 */
export function latLonRadiusToCartesian(
  latDeg: number,
  lonDeg: number,
  radius: number,
  lonOffsetDeg: number = UV_LON_OFFSET_DEG,
): CartesianPoint {
  assertFinite(latDeg, 'latDeg');
  assertFinite(lonDeg, 'lonDeg');
  assertFinite(radius, 'radius');
  assertFinite(lonOffsetDeg, 'lonOffsetDeg');

  const clampedLat = Math.max(-90, Math.min(90, latDeg));
  const clampedRadius = Math.max(0, radius);
  const phi = degToRad(clampedLat);
  const lambda = degToRad(lonDeg + lonOffsetDeg);
  const cosPhi = Math.cos(phi);

  return {
    x: cleanZero(-clampedRadius * cosPhi * Math.cos(lambda)),
    y: cleanZero(clampedRadius * Math.sin(phi)),
    z: cleanZero(clampedRadius * cosPhi * Math.sin(lambda)),
  };
}

/**
 * Convert geodetic (latDeg, lonDeg, altKm) into Three.js right-handed Y-up
 * Cartesian coordinates using proportional scene altitude.
 */
export function latLonAltToCartesian(
  latDeg: number,
  lonDeg: number,
  altKm: number = 0,
  radiusScene: number = EARTH_RADIUS_SCENE,
  lonOffsetDeg: number = UV_LON_OFFSET_DEG,
): CartesianPoint {
  const radius = altitudeKmToSceneRadius(altKm, radiusScene);
  return latLonRadiusToCartesian(latDeg, lonDeg, radius, lonOffsetDeg);
}

/**
 * Inverse conversion from Three.js right-handed Y-up Cartesian coordinates
 * back to geodetic (lat, lon, altKm).
 */
export function cartesianToLatLonAlt(
  x: number,
  y: number,
  z: number,
  radiusScene: number = EARTH_RADIUS_SCENE,
  lonOffsetDeg: number = UV_LON_OFFSET_DEG,
): GeodeticPoint {
  assertFinite(x, 'x');
  assertFinite(y, 'y');
  assertFinite(z, 'z');
  assertFinite(radiusScene, 'radiusScene');
  assertFinite(lonOffsetDeg, 'lonOffsetDeg');
  if (radiusScene <= 0) {
    throw new RangeError(`radiusScene must be > 0, got: ${String(radiusScene)}`);
  }

  const radius = Math.hypot(x, y, z);
  if (radius === 0) {
    return { lat: 0, lon: 0, altKm: -EARTH_RADIUS_KM };
  }

  const sinPhi = Math.max(-1, Math.min(1, y / radius));
  const lat = cleanZero(radToDeg(Math.asin(sinPhi)));

  const equatorialProj = Math.hypot(x, z);
  const lon =
    equatorialProj < 1e-10
      ? 0
      : normalizeLongitudeDeg(radToDeg(Math.atan2(z, -x)) - lonOffsetDeg);

  const altKm = cleanZero((radius / radiusScene - 1) * EARTH_RADIUS_KM);
  return { lat, lon, altKm };
}

/**
 * Compute the subsolar point (lat/lon where the Sun is directly overhead)
 * and normalized Three.js sun direction vector for a given UTC epoch timestamp
 * (defaults to Date.now()).
 */
export function computeSubsolarPoint(timestampMs: number = Date.now()): SubsolarPoint {
  assertFinite(timestampMs, 'timestampMs');

  const julianDate = timestampMs / MS_PER_DAY + UNIX_EPOCH_JULIAN_DATE;
  const daysSinceJ2000 = julianDate - J2000_JULIAN_DATE;

  // Mean solar longitude and anomaly (Astronomical Almanac low-precision model, ~0.01 deg accuracy).
  const meanLonDeg = normalizeDegrees360(280.46 + 0.9856474 * daysSinceJ2000);
  const meanAnomalyRad = degToRad(normalizeDegrees360(357.528 + 0.9856003 * daysSinceJ2000));

  const eclipticLonRad = degToRad(
    normalizeDegrees360(
      meanLonDeg + 1.915 * Math.sin(meanAnomalyRad) + 0.02 * Math.sin(2 * meanAnomalyRad),
    ),
  );
  // Clamp axial obliquity to physical Earth bounds [22.0, 24.5] deg for distant-millennium dates
  const obliquityDeg = Math.max(22.0, Math.min(24.5, 23.439 - 0.0000004 * daysSinceJ2000));
  const obliquityRad = degToRad(obliquityDeg);

  const sinEclLon = Math.sin(eclipticLonRad);
  const cosEclLon = Math.cos(eclipticLonRad);

  const rightAscensionRad = Math.atan2(Math.cos(obliquityRad) * sinEclLon, cosEclLon);
  const declinationRad = Math.asin(Math.max(-1, Math.min(1, Math.sin(obliquityRad) * sinEclLon)));

  const gmstDeg = normalizeDegrees360(280.46061837 + 360.98564736629 * daysSinceJ2000);
  const lat = cleanZero(radToDeg(declinationRad));
  const lon = normalizeLongitudeDeg(radToDeg(rightAscensionRad) - gmstDeg);
  const direction = latLonRadiusToCartesian(lat, lon, 1.0);

  return { lat, lon, direction };
}

/**
 * Great-circle surface distance in kilometers between two geodetic coordinates (Haversine).
 */
export function haversineKm(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
): number {
  assertFinite(lat1Deg, 'lat1Deg');
  assertFinite(lon1Deg, 'lon1Deg');
  assertFinite(lat2Deg, 'lat2Deg');
  assertFinite(lon2Deg, 'lon2Deg');

  const clampedLat1 = Math.max(-90, Math.min(90, lat1Deg));
  const clampedLat2 = Math.max(-90, Math.min(90, lat2Deg));
  const phi1 = degToRad(clampedLat1);
  const phi2 = degToRad(clampedLat2);
  const dPhi = degToRad(clampedLat2 - clampedLat1);
  const dLambda = degToRad(lon2Deg - lon1Deg);

  const sinHalfLat = Math.sin(dPhi / 2);
  const sinHalfLon = Math.sin(dLambda / 2);
  const a = Math.min(
    1,
    sinHalfLat * sinHalfLat + Math.cos(phi1) * Math.cos(phi2) * sinHalfLon * sinHalfLon,
  );
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export interface CalibrationPoint {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly altKm: number;
}

export const CALIBRATION_POINTS: readonly CalibrationPoint[] = Object.freeze([
  Object.freeze({ name: 'Equator / Prime Meridian', lat: 0, lon: 0, altKm: 0 }),
  Object.freeze({ name: 'North Pole', lat: 90, lon: 0, altKm: 0 }),
  Object.freeze({ name: 'South Pole', lat: -90, lon: 0, altKm: 0 }),
  Object.freeze({ name: 'Taipei', lat: 25.033, lon: 121.5654, altKm: 0 }),
  Object.freeze({ name: 'London', lat: 51.5074, lon: 0, altKm: 0 }),
]);
