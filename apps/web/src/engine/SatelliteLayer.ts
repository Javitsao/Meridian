import { EARTH_RADIUS_SCENE, cartesianToLatLonAlt } from '@meridian/shared';
import * as THREE from 'three';
import {
  DEFAULT_ENTITY_FILTERS,
  matchesSatelliteFilter,
  type EntityFilters,
} from '../utils/entityFilters';
import type { SatelliteRadarInput } from '../utils/spatialRadar';
import type { SatelliteMeta } from '../workers/sgp4Propagator';

const SATELLITE_VERT_SHADER = `
attribute vec3 aColor;
attribute float aSize;

uniform float uPixelRatio;

varying vec3 vColor;

void main() {
  if (aSize <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vColor = aColor;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  float dist = max(1.0, -mvPosition.z);
  gl_PointSize = clamp(aSize * uPixelRatio * (260.0 / dist), 2.5, 18.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const SATELLITE_FRAG_SHADER = `
varying vec3 vColor;

void main() {
  vec2 centered = gl_PointCoord - vec2(0.5);
  float r = length(centered);
  if (r > 0.5) discard;

  float core = smoothstep(0.5, 0.08, r);
  float halo = smoothstep(0.5, 0.0, r) * 0.45;
  float alpha = clamp(core + halo, 0.0, 1.0);
  gl_FragColor = vec4(vColor * (0.75 + 0.5 * core), alpha);
}
`;

export interface PickedSatellite {
  index: number;
  meta: SatelliteMeta;
  distancePx: number;
}

const COLOR_STATIONS = new THREE.Color('#f8fafc');
const COLOR_STARLINK = new THREE.Color('#38bdf8');
const COLOR_EARTH_OBS = new THREE.Color('#22d3ee');
const COLOR_MEO_NAV = new THREE.Color('#818cf8');
const COLOR_GEO = new THREE.Color('#2dd4bf');
const COLOR_DEFAULT = new THREE.Color('#7dd3fc');
const COLOR_SELECTED = new THREE.Color('#f59e0b');

function getBaseColorForGroup(group: string): THREE.Color {
  switch (group) {
    case 'STATIONS':
      return COLOR_STATIONS;
    case 'STARLINK':
      return COLOR_STARLINK;
    case 'EARTH-OBS':
      return COLOR_EARTH_OBS;
    case 'GPS':
    case 'GALILEO':
      return COLOR_MEO_NAV;
    case 'GEO':
      return COLOR_GEO;
    default:
      return COLOR_DEFAULT;
  }
}

function getBaseSizeForGroup(group: string): number {
  if (group === 'STATIONS') return 6.8;
  if (group === 'EARTH-OBS') return 4.6;
  return 3.4;
}

export class SatelliteLayer {
  public readonly group: THREE.Group;
  /** Single Points render primitive for all active satellites (<= 1 draw call). */
  public readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  /** Single reusable Line render primitive for the selected satellite's 90-minute predicted orbit. */
  public readonly orbitLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;

  private catalog: SatelliteMeta[] = [];
  private noradToIndex = new Map<number, number>();
  private positions: Float32Array = new Float32Array(0);
  private colors: Float32Array = new Float32Array(0);
  private sizes: Float32Array = new Float32Array(0);
  private visibleMask: Uint8Array = new Uint8Array(0);
  private activeFilters: EntityFilters = { ...DEFAULT_ENTITY_FILTERS };
  private count = 0;
  private visibleCount = 0;
  private selectedIndex: number | null = null;
  private disposed = false;

  // Scratch matrix reused across clicks to prevent per-pick allocations.
  private readonly viewProjectionMatrix = new THREE.Matrix4();

  constructor(pixelRatio = 1) {
    this.group = new THREE.Group();
    this.group.name = 'meridian-satellites-group';

    const pointsGeometry = new THREE.BufferGeometry();
    pointsGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    pointsGeometry.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(0), 3));
    pointsGeometry.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(0), 1));
    pointsGeometry.setDrawRange(0, 0);
    pointsGeometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(0, 0, 0),
      EARTH_RADIUS_SCENE * 8,
    );

    const pointsMaterial = new THREE.ShaderMaterial({
      vertexShader: SATELLITE_VERT_SHADER,
      fragmentShader: SATELLITE_FRAG_SHADER,
      uniforms: {
        uPixelRatio: { value: pixelRatio },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(pointsGeometry, pointsMaterial);
    this.points.name = 'meridian-satellites-points';
    this.points.frustumCulled = false;
    this.group.add(this.points);

    const orbitGeometry = new THREE.BufferGeometry();
    orbitGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    orbitGeometry.setDrawRange(0, 0);
    const orbitMaterial = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });

    this.orbitLine = new THREE.Line(orbitGeometry, orbitMaterial);
    this.orbitLine.name = 'meridian-satellite-orbit';
    this.orbitLine.visible = false;
    this.orbitLine.frustumCulled = false;
    this.group.add(this.orbitLine);
  }

  public setPixelRatio(ratio: number): void {
    this.points.material.uniforms.uPixelRatio!.value = ratio;
  }

  public setCatalog(summaries: SatelliteMeta[]): void {
    if (this.disposed) return;

    this.catalog = summaries;
    this.noradToIndex.clear();
    const n = summaries.length;
    this.count = n;

    this.colors = new Float32Array(n * 3);
    this.sizes = new Float32Array(n);
    this.visibleMask = new Uint8Array(n);
    let visible = 0;

    for (let i = 0; i < n; i++) {
      const meta = summaries[i]!;
      this.noradToIndex.set(meta.noradId, i);
      const passes = matchesSatelliteFilter(meta, this.activeFilters);
      this.visibleMask[i] = passes ? 1 : 0;
      if (passes) visible += 1;
      this.applyVisualStyle(i, meta, false);
    }
    this.visibleCount = visible;

    const geometry = this.points.geometry;
    geometry.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    this.selectedIndex = null;
    this.clearOrbit();
  }

  /**
   * Apply live group/search filters while maintaining <= 1 Points draw call.
   * Hidden satellites get size 0 (clip-discarded in vertex shader) and are excluded from picking.
   */
  public applyFilters(filters: EntityFilters): number {
    if (this.disposed) return 0;

    this.activeFilters = { ...filters };
    const n = this.catalog.length;
    if (this.visibleMask.length !== n) {
      this.visibleMask = new Uint8Array(n);
    }

    let visible = 0;
    for (let i = 0; i < n; i++) {
      const meta = this.catalog[i]!;
      const passes = matchesSatelliteFilter(meta, this.activeFilters);
      this.visibleMask[i] = passes ? 1 : 0;
      if (passes) visible += 1;
      this.applyVisualStyle(i, meta, i === this.selectedIndex);
    }

    this.visibleCount = visible;
    this.markStyleAttributesDirty();
    return visible;
  }

  public getVisibleCount(): number {
    return this.visibleCount;
  }

  public getCatalog(): readonly SatelliteMeta[] {
    return this.catalog;
  }

  public getVisibleNoradIds(): number[] {
    const ids: number[] = [];
    for (let i = 0; i < this.catalog.length; i++) {
      if (this.visibleMask[i] === 1) {
        ids.push(this.catalog[i]!.noradId);
      }
    }
    return ids;
  }

  public isNoradVisible(noradId: number): boolean {
    const idx = this.noradToIndex.get(noradId);
    if (idx === undefined) return false;
    return this.visibleMask.length <= idx || this.visibleMask[idx] === 1;
  }

  /**
   * Convert current propagated satellite 3D positions into sub-satellite geodetic
   * records for Spatial Radar Haversine queries.
   */
  public getRadarInputs(onlyVisible = false): SatelliteRadarInput[] {
    const out: SatelliteRadarInput[] = [];
    const n = Math.min(this.count, this.catalog.length);
    for (let i = 0; i < n; i++) {
      if (onlyVisible && this.visibleMask.length > i && this.visibleMask[i] === 0) continue;
      const off = i * 3;
      const x = this.positions[off]!;
      const y = this.positions[off + 1]!;
      const z = this.positions[off + 2]!;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const geo = cartesianToLatLonAlt(x, y, z, EARTH_RADIUS_SCENE);
      const meta = this.catalog[i]!;
      out.push({
        noradId: meta.noradId,
        name: meta.name,
        group: meta.group,
        lat: geo.lat,
        lon: geo.lon,
        altKm: geo.altKm,
      });
    }
    return out;
  }

  public updatePositions(positions: Float32Array, count: number): void {
    if (this.disposed) return;

    this.positions = positions;
    this.count = Math.min(count, Math.floor(positions.length / 3));

    const geometry = this.points.geometry;
    const existingAttr = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (existingAttr && existingAttr.array.length === positions.length) {
      existingAttr.array = positions;
      existingAttr.needsUpdate = true;
    } else {
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    }
    geometry.setDrawRange(0, this.count);
  }

  public setOrbitTrajectory(points: Float32Array, sampleCount: number): void {
    if (this.disposed) return;

    const validSamples = Math.min(sampleCount, Math.floor(points.length / 3));
    if (validSamples < 2) {
      this.clearOrbit();
      return;
    }

    const geometry = this.orbitLine.geometry;
    geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
    geometry.setDrawRange(0, validSamples);
    geometry.computeBoundingSphere();
    this.orbitLine.visible = this.points.visible;
  }

  public clearOrbit(): void {
    this.orbitLine.visible = false;
    this.orbitLine.geometry.setDrawRange(0, 0);
  }

  public selectByIndex(index: number | null): SatelliteMeta | null {
    if (this.disposed) return null;

    if (this.selectedIndex !== null && this.selectedIndex < this.catalog.length) {
      this.applyVisualStyle(this.selectedIndex, this.catalog[this.selectedIndex]!, false);
    }

    if (index === null || index < 0 || index >= this.catalog.length) {
      this.selectedIndex = null;
      this.clearOrbit();
      this.markStyleAttributesDirty();
      return null;
    }

    this.selectedIndex = index;
    const meta = this.catalog[index]!;
    this.applyVisualStyle(index, meta, true);
    this.markStyleAttributesDirty();
    return meta;
  }

  public selectByNoradId(noradId: number): SatelliteMeta | null {
    const idx = this.noradToIndex.get(noradId);
    if (idx === undefined) return null;
    return this.selectByIndex(idx);
  }

  public getSelectedIndex(): number | null {
    return this.selectedIndex;
  }

  public getSatelliteCount(): number {
    return this.count;
  }

  public getSatelliteMeta(index: number): SatelliteMeta | undefined {
    return this.catalog[index];
  }

  public getIndexByNoradId(noradId: number): number | undefined {
    return this.noradToIndex.get(noradId);
  }

  public getSatellitePosition(index: number, target = new THREE.Vector3()): THREE.Vector3 | null {
    const offset = index * 3;
    if (index < 0 || offset + 2 >= this.positions.length) return null;
    const x = this.positions[offset]!;
    const y = this.positions[offset + 1]!;
    const z = this.positions[offset + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return target.set(x, y, z);
  }

  public setVisible(visible: boolean): void {
    this.points.visible = visible;
    this.orbitLine.visible =
      visible && this.selectedIndex !== null && this.orbitLine.geometry.drawRange.count >= 2;
  }

  /**
   * Click-only screen-space satellite picker (never run on pointermove).
   * Projects all active satellite positions via camera VP matrix with Earth-sphere
   * occlusion culling to prevent picking satellites hidden behind the globe.
   */
  public pickAtScreenPoint(
    screenX: number,
    screenY: number,
    viewportWidth: number,
    viewportHeight: number,
    camera: THREE.Camera,
    thresholdPx = 16,
  ): PickedSatellite | null {
    if (this.disposed || !this.points.visible || this.count === 0) return null;
    if (viewportWidth <= 0 || viewportHeight <= 0) return null;

    camera.updateMatrixWorld();
    this.viewProjectionMatrix.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    const m = this.viewProjectionMatrix.elements;
    const camX = camera.position.x;
    const camY = camera.position.y;
    const camZ = camera.position.z;

    // Slight inward epsilon prevents false occlusion for very low-altitude points
    const earthOccludeRadiusSq = (EARTH_RADIUS_SCENE * 0.995) ** 2;
    const thresholdSq = thresholdPx * thresholdPx;

    let bestIndex = -1;
    let bestDistSq = thresholdSq;
    let bestNdcZ = Number.POSITIVE_INFINITY;

    const positions = this.positions;
    for (let i = 0; i < this.count; i++) {
      if (this.visibleMask.length > i && this.visibleMask[i] === 0) continue;
      const offset = i * 3;
      const px = positions[offset]!;
      const py = positions[offset + 1]!;
      const pz = positions[offset + 2]!;
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;

      // Segment-sphere occlusion check from camera C to satellite P against Earth at origin
      const dx = px - camX;
      const dy = py - camY;
      const dz = pz - camZ;
      const segLenSq = dx * dx + dy * dy + dz * dz;
      if (segLenSq > 1e-6) {
        const t = Math.max(0, Math.min(1, -(camX * dx + camY * dy + camZ * dz) / segLenSq));
        const cxOcc = camX + t * dx;
        const cyOcc = camY + t * dy;
        const czOcc = camZ + t * dz;
        if (cxOcc * cxOcc + cyOcc * cyOcc + czOcc * czOcc < earthOccludeRadiusSq) {
          continue;
        }
      }

      // Project into clip space
      const clipX = m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!;
      const clipY = m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!;
      const clipZ = m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!;
      const clipW = m[3]! * px + m[7]! * py + m[11]! * pz + m[15]!;
      if (clipW <= 0) continue;

      const invW = 1 / clipW;
      const ndcZ = clipZ * invW;
      if (ndcZ < -1 || ndcZ > 1) continue;

      const ndcX = clipX * invW;
      const ndcY = clipY * invW;
      const sx = (ndcX * 0.5 + 0.5) * viewportWidth;
      const sy = (1 - (ndcY * 0.5 + 0.5)) * viewportHeight;

      const distX = sx - screenX;
      const distY = sy - screenY;
      const distSq = distX * distX + distY * distY;

      if (distSq < bestDistSq - 0.25 || (Math.abs(distSq - bestDistSq) <= 0.25 && ndcZ < bestNdcZ)) {
        bestDistSq = distSq;
        bestNdcZ = ndcZ;
        bestIndex = i;
      }
    }

    if (bestIndex < 0) return null;
    const meta = this.catalog[bestIndex];
    if (!meta) return null;

    return {
      index: bestIndex,
      meta,
      distancePx: Math.sqrt(bestDistSq),
    };
  }

  private applyVisualStyle(index: number, meta: SatelliteMeta, selected: boolean): void {
    const color = selected ? COLOR_SELECTED : getBaseColorForGroup(meta.group);
    const offset = index * 3;
    this.colors[offset] = color.r;
    this.colors[offset + 1] = color.g;
    this.colors[offset + 2] = color.b;
    const isVisible = this.visibleMask.length <= index || this.visibleMask[index] === 1;
    this.sizes[index] = !isVisible ? 0 : selected ? 11.5 : getBaseSizeForGroup(meta.group);
  }

  private markStyleAttributesDirty(): void {
    const colorAttr = this.points.geometry.getAttribute('aColor') as
      | THREE.BufferAttribute
      | undefined;
    const sizeAttr = this.points.geometry.getAttribute('aSize') as
      | THREE.BufferAttribute
      | undefined;
    if (colorAttr) colorAttr.needsUpdate = true;
    if (sizeAttr) sizeAttr.needsUpdate = true;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.points.geometry.dispose();
    this.points.material.dispose();
    this.orbitLine.geometry.dispose();
    this.orbitLine.material.dispose();
    this.catalog = [];
    this.noradToIndex.clear();
    this.positions = new Float32Array(0);
  }
}
