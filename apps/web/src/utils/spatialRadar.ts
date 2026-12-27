import {
  DEFAULT_RADAR_RADIUS_KM,
  EARTH_RADIUS_KM,
  EARTH_RADIUS_RADAR,
  EARTH_RADIUS_SCENE,
  cartesianToLatLonAlt,
  degToRad,
  haversineKm,
  latLonRadiusToCartesian,
  normalizeLongitudeDeg,
  radToDeg,
  type RadarQueryResult,
} from '@meridian/shared';
import * as THREE from 'three';

export type RadarHitKind = 'satellite' | 'flights' | 'ships';

export interface RadarEntityHit {
  id: number;
  kind: RadarHitKind;
  label: string;
  sublabel?: string;
  distanceKm: number;
  bearingDeg?: number;
  lat: number;
  lon: number;
  altKm?: number;
}

export interface SatelliteRadarInput {
  noradId: number;
  name: string;
  group: string;
  lat: number;
  lon: number;
  altKm?: number;
}

export interface DynamicRadarInput {
  entityId: number;
  lat: number;
  lon: number;
  alt?: number;
  callsign?: string;
  name?: string;
}

export interface SpatialRadarQueryInput {
  centerLat: number;
  centerLon: number;
  radiusKm?: number;
  satellites: readonly SatelliteRadarInput[];
  flights: readonly DynamicRadarInput[];
  ships: readonly DynamicRadarInput[];
}

export interface SpatialRadarOutput {
  result: RadarQueryResult;
  satelliteHits: RadarEntityHit[];
  flightHits: RadarEntityHit[];
  shipHits: RadarEntityHit[];
}

const DISTANCE_EPSILON_KM = 1e-9;

function computeBearingDeg(lat1Deg: number, lon1Deg: number, lat2Deg: number, lon2Deg: number): number {
  const phi1 = degToRad(lat1Deg);
  const phi2 = degToRad(lat2Deg);
  const dLambda = degToRad(lon2Deg - lon1Deg);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const deg = (radToDeg(Math.atan2(y, x)) + 360) % 360;
  return Number.isFinite(deg) ? deg : 0;
}

function sortHits(hits: RadarEntityHit[]): RadarEntityHit[] {
  return hits.sort((a, b) => a.distanceKm - b.distanceKm || a.id - b.id);
}

/**
 * Pure Spatial Radar Query over Earth's surface using exact Haversine great-circle distance.
 * Returns all and only satellites (via sub-satellite lat/lon), flights, and ships whose
 * surface coordinates lie within `<= radiusKm` (default 500 km), handling antimeridian wrap-around.
 */
export function executeSpatialRadarQuery(input: SpatialRadarQueryInput): SpatialRadarOutput {
  const centerLat = Number.isFinite(input.centerLat)
    ? Math.max(-90, Math.min(90, input.centerLat))
    : 0;
  const centerLon = Number.isFinite(input.centerLon)
    ? normalizeLongitudeDeg(input.centerLon)
    : 0;
  const radiusKm =
    typeof input.radiusKm === 'number' && Number.isFinite(input.radiusKm) && input.radiusKm > 0
      ? input.radiusKm
      : DEFAULT_RADAR_RADIUS_KM;

  const maxDistanceKm = radiusKm + DISTANCE_EPSILON_KM;

  const satelliteHits: RadarEntityHit[] = [];
  for (const sat of input.satellites) {
    if (!Number.isFinite(sat.lat) || !Number.isFinite(sat.lon)) continue;
    const distanceKm = haversineKm(centerLat, centerLon, sat.lat, sat.lon);
    if (distanceKm <= maxDistanceKm) {
      satelliteHits.push({
        id: sat.noradId,
        kind: 'satellite',
        label: sat.name,
        sublabel: `${sat.group} · NORAD ${sat.noradId}`,
        distanceKm,
        bearingDeg: computeBearingDeg(centerLat, centerLon, sat.lat, sat.lon),
        lat: sat.lat,
        lon: normalizeLongitudeDeg(sat.lon),
        altKm: sat.altKm,
      });
    }
  }

  const flightHits: RadarEntityHit[] = [];
  for (const flt of input.flights) {
    if (!Number.isFinite(flt.lat) || !Number.isFinite(flt.lon)) continue;
    const distanceKm = haversineKm(centerLat, centerLon, flt.lat, flt.lon);
    if (distanceKm <= maxDistanceKm) {
      const hex = flt.entityId.toString(16).toUpperCase().padStart(6, '0');
      flightHits.push({
        id: flt.entityId,
        kind: 'flights',
        label: flt.callsign || flt.name || `ICAO-${hex}`,
        sublabel:
          typeof flt.alt === 'number' && Number.isFinite(flt.alt)
            ? `${Math.round(flt.alt).toLocaleString('en-US')} m`
            : undefined,
        distanceKm,
        bearingDeg: computeBearingDeg(centerLat, centerLon, flt.lat, flt.lon),
        lat: flt.lat,
        lon: normalizeLongitudeDeg(flt.lon),
        altKm: typeof flt.alt === 'number' ? flt.alt / 1000 : undefined,
      });
    }
  }

  const shipHits: RadarEntityHit[] = [];
  for (const ship of input.ships) {
    if (!Number.isFinite(ship.lat) || !Number.isFinite(ship.lon)) continue;
    const distanceKm = haversineKm(centerLat, centerLon, ship.lat, ship.lon);
    if (distanceKm <= maxDistanceKm) {
      shipHits.push({
        id: ship.entityId,
        kind: 'ships',
        label: ship.name || ship.callsign || `MMSI-${ship.entityId}`,
        sublabel: `MMSI ${ship.entityId}`,
        distanceKm,
        bearingDeg: computeBearingDeg(centerLat, centerLon, ship.lat, ship.lon),
        lat: ship.lat,
        lon: normalizeLongitudeDeg(ship.lon),
        altKm: 0,
      });
    }
  }

  sortHits(satelliteHits);
  sortHits(flightHits);
  sortHits(shipHits);

  return {
    result: {
      centerLat,
      centerLon,
      radiusKm,
      satellites: satelliteHits.map((h) => h.id),
      flights: flightHits.map((h) => h.id),
      ships: shipHits.map((h) => h.id),
    },
    satelliteHits,
    flightHits,
    shipHits,
  };
}

/**
 * Generate a packed Float32Array of 3D Cartesian vertices forming an exact geodesic circle
 * of radius `radiusKm` centered at `(centerLat, centerLon)` on the Three.js globe at `sceneRadius`.
 * Safe across the +/-180 antimeridian and directly over the North/South Poles.
 */
export function buildGeodesicCirclePoints(
  centerLat: number,
  centerLon: number,
  radiusKm: number = DEFAULT_RADAR_RADIUS_KM,
  segments = 128,
  sceneRadius: number = EARTH_RADIUS_RADAR,
  outBuffer?: Float32Array,
): Float32Array {
  const safeSegments = Math.max(16, Math.floor(segments));
  const clampedLat = Math.max(-90, Math.min(90, Number.isFinite(centerLat) ? centerLat : 0));
  const normLon = normalizeLongitudeDeg(Number.isFinite(centerLon) ? centerLon : 0);
  const clampedRadiusKm = Math.max(
    1,
    Math.min(Math.PI * EARTH_RADIUS_KM * 0.99, Number.isFinite(radiusKm) ? radiusKm : DEFAULT_RADAR_RADIUS_KM),
  );

  const delta = clampedRadiusKm / EARTH_RADIUS_KM;
  const sinD = Math.sin(delta);
  const cosD = Math.cos(delta);

  const phi1 = degToRad(clampedLat);
  const lambda1 = degToRad(normLon);
  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const nearPole = Math.abs(clampedLat) > 89.999;

  const requiredLen = safeSegments * 3;
  const out =
    outBuffer && outBuffer.length >= requiredLen ? outBuffer : new Float32Array(requiredLen);

  for (let i = 0; i < safeSegments; i++) {
    const bearing = (i / safeSegments) * Math.PI * 2;
    let latDeg: number;
    let lonDeg: number;

    if (nearPole) {
      const sign = clampedLat >= 0 ? 1 : -1;
      latDeg = sign * (90 - radToDeg(delta));
      lonDeg = normalizeLongitudeDeg(radToDeg(bearing));
    } else {
      const sinPhi2 = Math.max(-1, Math.min(1, sinPhi1 * cosD + cosPhi1 * sinD * Math.cos(bearing)));
      const phi2 = Math.asin(sinPhi2);
      const lambda2 =
        lambda1 + Math.atan2(Math.sin(bearing) * sinD * cosPhi1, cosD - sinPhi1 * sinPhi2);
      latDeg = radToDeg(phi2);
      lonDeg = normalizeLongitudeDeg(radToDeg(lambda2));
    }

    const pt = latLonRadiusToCartesian(latDeg, lonDeg, sceneRadius);
    const off = i * 3;
    out[off] = pt.x;
    out[off + 1] = pt.y;
    out[off + 2] = pt.z;
  }

  return out;
}

export interface EarthSurfaceHit {
  lat: number;
  lon: number;
  point: THREE.Vector3;
}

/**
 * Analytic ray-sphere intersection from viewport screen coordinates `(screenX, screenY)`
 * onto the Earth globe centered at origin. Zero mesh raycasting overhead.
 */
export function intersectScreenPointWithEarth(
  screenX: number,
  screenY: number,
  viewportWidth: number,
  viewportHeight: number,
  camera: THREE.Camera,
  earthRadius: number = EARTH_RADIUS_SCENE,
): EarthSurfaceHit | null {
  if (viewportWidth <= 0 || viewportHeight <= 0) return null;

  const ndcX = (screenX / viewportWidth) * 2 - 1;
  const ndcY = -(screenY / viewportHeight) * 2 + 1;

  camera.updateMatrixWorld();
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);

  const origin = raycaster.ray.origin;
  const dir = raycaster.ray.direction;

  // Solve |O + t*D|^2 = R^2 for smallest positive t
  const b = origin.dot(dir);
  const c = origin.lengthSq() - earthRadius * earthRadius;
  const disc = b * b - c;
  if (disc < 0) return null;

  const sqrtDisc = Math.sqrt(disc);
  const t = -b - sqrtDisc >= 0 ? -b - sqrtDisc : -b + sqrtDisc;
  if (t < 0) return null;

  const point = origin.clone().addScaledVector(dir, t);
  const geo = cartesianToLatLonAlt(point.x, point.y, point.z, earthRadius);
  return {
    lat: geo.lat,
    lon: geo.lon,
    point,
  };
}
