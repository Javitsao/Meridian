import {
  EARTH_RADIUS_KM,
  EARTH_RADIUS_SCENE,
  degToRad,
  flightAltitudeMetersToSceneRadius,
  latLonRadiusToCartesian,
  normalizeLongitudeDeg,
  radToDeg,
  type BinaryEntityRecord,
  type EntityTrackPoint,
  type TelemetryLayer,
} from '@meridian/shared';
import * as THREE from 'three';

const FLIGHT_TRACK_COLOR = '#fbbf24';
const SHIP_TRACK_COLOR = '#34d399';
const FLIGHT_PROJECTED_COLOR = '#fef08a';
const SHIP_PROJECTED_COLOR = '#a7f3d0';
const DROP_LINE_COLOR = '#38bdf8';

const FLIGHT_PROJECT_MINUTES = 15;
const SHIP_PROJECT_MINUTES = 45;
const PROJECT_STEPS = 24;
const MAX_ARC_STEP_DEG = 1.5;

function advanceGreatCircle(
  latDeg: number,
  lonDeg: number,
  headingDeg: number,
  distanceKm: number,
): { lat: number; lon: number } {
  const angularDist = distanceKm / EARTH_RADIUS_KM;
  const lat1 = degToRad(latDeg);
  const lon1 = degToRad(lonDeg);
  const bearing = degToRad(headingDeg);

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinD = Math.sin(angularDist);
  const cosD = Math.cos(angularDist);

  const sinLat2 = Math.max(-1, Math.min(1, sinLat1 * cosD + cosLat1 * sinD * Math.cos(bearing)));
  const lat2 = Math.asin(sinLat2);
  const lon2 =
    lon1 +
    Math.atan2(Math.sin(bearing) * sinD * cosLat1, cosD - sinLat1 * Math.sin(lat2));

  return {
    lat: Math.max(-89.5, Math.min(89.5, radToDeg(lat2))),
    lon: normalizeLongitudeDeg(radToDeg(lon2)),
  };
}

function pointSceneRadius(layer: TelemetryLayer, altMeters: number): number {
  return layer === 'flights'
    ? flightAltitudeMetersToSceneRadius(altMeters)
    : EARTH_RADIUS_SCENE + 0.14;
}

/**
 * Pure helper generating great-circle subdivided 3D vertices along a sequence of track points.
 */
export function buildTrackVertices(
  layer: TelemetryLayer,
  points: readonly EntityTrackPoint[],
): Float32Array {
  if (points.length < 2) return new Float32Array(0);
  const out: number[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const u0 = latLonRadiusToCartesian(p0.lat, p0.lon, 1.0);
    const u1 = latLonRadiusToCartesian(p1.lat, p1.lon, 1.0);
    const r0 = pointSceneRadius(layer, p0.alt);
    const r1 = pointSceneRadius(layer, p1.alt);

    const dot = Math.max(-1, Math.min(1, u0.x * u1.x + u0.y * u1.y + u0.z * u1.z));
    const omega = Math.acos(dot);
    const steps = Math.max(1, Math.ceil(radToDeg(omega) / MAX_ARC_STEP_DEG));
    const sinOmega = Math.sin(omega);

    const startStep = i === 0 ? 0 : 1;
    for (let s = startStep; s <= steps; s++) {
      const t = s / steps;
      let ux: number;
      let uy: number;
      let uz: number;
      if (sinOmega < 1e-6) {
        ux = u0.x + (u1.x - u0.x) * t;
        uy = u0.y + (u1.y - u0.y) * t;
        uz = u0.z + (u1.z - u0.z) * t;
      } else {
        const w0 = Math.sin((1 - t) * omega) / sinOmega;
        const w1 = Math.sin(t * omega) / sinOmega;
        ux = u0.x * w0 + u1.x * w1;
        uy = u0.y * w0 + u1.y * w1;
        uz = u0.z * w0 + u1.z * w1;
      }
      const invLen = 1 / (Math.hypot(ux, uy, uz) || 1);
      const r = r0 + (r1 - r0) * t;
      out.push(ux * invLen * r, uy * invLen * r, uz * invLen * r);
    }
  }

  return new Float32Array(out);
}

/**
 * Pure helper generating forward projected great-circle course vertices from current entity kinematics.
 */
export function buildProjectedCourseVertices(
  layer: TelemetryLayer,
  record: BinaryEntityRecord,
  steps = PROJECT_STEPS,
): Float32Array {
  if (!Number.isFinite(record.speed) || record.speed <= 0.2) {
    return new Float32Array(0);
  }
  const minutes = layer === 'flights' ? FLIGHT_PROJECT_MINUTES : SHIP_PROJECT_MINUTES;
  const totalKm = Math.max(2, Math.min(800, (record.speed * minutes * 60) / 1000));
  const r = pointSceneRadius(layer, record.alt);
  const safeSteps = Math.max(2, steps);
  const out = new Float32Array((safeSteps + 1) * 3);

  for (let i = 0; i <= safeSteps; i++) {
    const distKm = (totalKm * i) / safeSteps;
    const geo =
      i === 0
        ? { lat: record.lat, lon: record.lon }
        : advanceGreatCircle(record.lat, record.lon, record.heading, distKm);
    const p = latLonRadiusToCartesian(geo.lat, geo.lon, r);
    out[i * 3] = p.x;
    out[i * 3 + 1] = p.y;
    out[i * 3 + 2] = p.z;
  }

  return out;
}

/**
 * Pure Three.js 3D trajectory overlay for the currently selected flight or vessel:
 *   - Solid glowing historical breadcrumb trail (`pastLine`)
 *   - Dashed projected forward great-circle course (`projectedLine`)
 *   - Vertical altitude drop-line to Earth ground shadow for flights (`dropLine`)
 */
export class EntityTrackOverlay {
  public readonly group: THREE.Group;
  public readonly pastLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  public readonly projectedLine: THREE.Line<THREE.BufferGeometry, THREE.LineDashedMaterial>;
  public readonly dropLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;

  private pastPointCount = 0;
  private projectedPointCount = 0;
  private disposed = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'meridian-entity-track-overlay';
    this.group.visible = false;

    const pastGeom = new THREE.BufferGeometry();
    pastGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    const pastMat = new THREE.LineBasicMaterial({
      color: FLIGHT_TRACK_COLOR,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.pastLine = new THREE.Line(pastGeom, pastMat);
    this.pastLine.name = 'meridian-entity-past-track';
    this.pastLine.frustumCulled = false;
    this.group.add(this.pastLine);

    const projGeom = new THREE.BufferGeometry();
    projGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    const projMat = new THREE.LineDashedMaterial({
      color: FLIGHT_PROJECTED_COLOR,
      dashSize: 0.45,
      gapSize: 0.3,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.projectedLine = new THREE.Line(projGeom, projMat);
    this.projectedLine.name = 'meridian-entity-projected-course';
    this.projectedLine.frustumCulled = false;
    this.group.add(this.projectedLine);

    const dropGeom = new THREE.BufferGeometry();
    dropGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const dropMat = new THREE.LineBasicMaterial({
      color: DROP_LINE_COLOR,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.dropLine = new THREE.Line(dropGeom, dropMat);
    this.dropLine.name = 'meridian-flight-altitude-stem';
    this.dropLine.frustumCulled = false;
    this.dropLine.visible = false;
    this.group.add(this.dropLine);
  }

  public updateTrack(
    layer: TelemetryLayer,
    points: readonly EntityTrackPoint[],
    currentRecord: BinaryEntityRecord | null,
  ): void {
    if (this.disposed) return;

    const pastColor = layer === 'flights' ? FLIGHT_TRACK_COLOR : SHIP_TRACK_COLOR;
    const projColor = layer === 'flights' ? FLIGHT_PROJECTED_COLOR : SHIP_PROJECTED_COLOR;
    this.pastLine.material.color.set(pastColor);
    this.projectedLine.material.color.set(projColor);

    const pastVerts = buildTrackVertices(layer, points);
    this.pastLine.geometry.setAttribute('position', new THREE.BufferAttribute(pastVerts, 3));
    this.pastLine.geometry.computeBoundingSphere();
    this.pastPointCount = pastVerts.length / 3;
    this.pastLine.visible = this.pastPointCount >= 2;

    if (currentRecord) {
      const projVerts = buildProjectedCourseVertices(layer, currentRecord);
      this.projectedLine.geometry.setAttribute('position', new THREE.BufferAttribute(projVerts, 3));
      this.projectedLine.computeLineDistances();
      this.projectedLine.geometry.computeBoundingSphere();
      this.projectedPointCount = projVerts.length / 3;
      this.projectedLine.visible = this.projectedPointCount >= 2;

      if (layer === 'flights' && currentRecord.alt > 50) {
        const top = latLonRadiusToCartesian(
          currentRecord.lat,
          currentRecord.lon,
          flightAltitudeMetersToSceneRadius(currentRecord.alt),
        );
        const ground = latLonRadiusToCartesian(
          currentRecord.lat,
          currentRecord.lon,
          EARTH_RADIUS_SCENE + 0.02,
        );
        const stem = new Float32Array([top.x, top.y, top.z, ground.x, ground.y, ground.z]);
        this.dropLine.geometry.setAttribute('position', new THREE.BufferAttribute(stem, 3));
        this.dropLine.geometry.computeBoundingSphere();
        this.dropLine.visible = true;
      } else {
        this.dropLine.visible = false;
      }
    } else {
      this.projectedLine.visible = false;
      this.projectedPointCount = 0;
      this.dropLine.visible = false;
    }

    this.group.visible =
      this.pastLine.visible || this.projectedLine.visible || this.dropLine.visible;
  }

  public clear(): void {
    if (this.disposed) return;
    this.pastPointCount = 0;
    this.projectedPointCount = 0;
    this.pastLine.visible = false;
    this.projectedLine.visible = false;
    this.dropLine.visible = false;
    this.group.visible = false;
  }

  public getPastPointCount(): number {
    return this.pastPointCount;
  }

  public getProjectedPointCount(): number {
    return this.projectedPointCount;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pastLine.geometry.dispose();
    this.pastLine.material.dispose();
    this.projectedLine.geometry.dispose();
    this.projectedLine.material.dispose();
    this.dropLine.geometry.dispose();
    this.dropLine.material.dispose();
  }
}
