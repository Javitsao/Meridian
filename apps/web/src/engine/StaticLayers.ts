import {
  EARTH_RADIUS_CABLES,
  EARTH_RADIUS_EARTHQUAKES,
  EARTH_RADIUS_SCENE,
  haversineKm,
  latLonRadiusToCartesian,
  radToDeg,
  type EarthquakeEvent,
  type SubmarineCableSummary,
} from '@meridian/shared';
import * as THREE from 'three';
import {
  FALLBACK_SUBMARINE_CABLES_GEOJSON,
  type CablePosition,
  type SubmarineCableFeatureCollection,
} from '../data/fallbackCables';

const DEFAULT_CABLE_COLOR = '#22d3ee';
const DEFAULT_MAX_SEGMENT_DEG = 3.0;
const DEFAULT_RIPPLE_CYCLE_MS = 3_000;
const DEFAULT_EARTHQUAKE_CAPACITY = 512;

export interface PickedEarthquake {
  event: EarthquakeEvent;
  distancePx: number;
}

export interface PickedCable {
  cable: SubmarineCableSummary;
  distancePx: number;
}

interface IndexedCableRecord {
  summary: SubmarineCableSummary;
  /** Pair-wise segment endpoints in scene 3D space (6 floats per segment). */
  segmentPositions: Float32Array;
}

const WORLD_UP_Y = new THREE.Vector3(0, 1, 0);
const POLE_FALLBACK_AXIS = new THREE.Vector3(1, 0, 0);

const RIPPLE_VERT_SHADER = `
attribute float aOpacity;
attribute vec3 aRippleColor;

varying vec2 vUv;
varying float vOpacity;
varying vec3 vColor;

void main() {
  vUv = uv;
  vOpacity = aOpacity;
  vColor = aRippleColor;
  vec4 worldPosition = modelMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const RIPPLE_FRAG_SHADER = `
varying vec2 vUv;
varying float vOpacity;
varying vec3 vColor;

void main() {
  vec2 centered = (vUv - vec2(0.5)) * 2.0;
  float dist = length(centered);
  if (dist > 1.0) discard;

  // Primary expanding shockwave ring near outer radius + trailing secondary harmonic
  float outerRing = smoothstep(0.98, 0.88, dist) * smoothstep(0.72, 0.86, dist);
  float innerRing = smoothstep(0.62, 0.54, dist) * smoothstep(0.42, 0.52, dist) * 0.55;
  float coreGlow = smoothstep(0.22, 0.0, dist) * 0.35;

  float intensity = clamp(outerRing + innerRing + coreGlow, 0.0, 1.0);
  float alpha = intensity * vOpacity;
  if (alpha < 0.01) discard;

  gl_FragColor = vec4(vColor * (1.0 + 0.35 * outerRing), alpha);
}
`;

export interface CableGeometryBuildOptions {
  radius?: number;
  maxSegmentDeg?: number;
}

export interface CableGeometryBuildResult {
  geometry: THREE.BufferGeometry;
  cableCount: number;
  segmentCount: number;
  vertexCount: number;
}

export interface EarthquakeRippleState {
  id: string;
  magnitude: number;
  lat: number;
  lon: number;
  place: string;
  depthKm: number;
  phase: number;
  maxScale: number;
  scale: number;
  opacity: number;
  radiusScene: number;
}

export interface StaticLayersOptions {
  cablesGeoJson?: SubmarineCableFeatureCollection;
  earthquakes?: readonly EarthquakeEvent[];
  rippleCycleMs?: number;
  initialEarthquakeCapacity?: number;
  staggerPhases?: boolean;
}

function isValidCoordinate(coord: unknown): coord is CablePosition {
  if (!Array.isArray(coord) || coord.length < 2) return false;
  const lon = coord[0];
  const lat = coord[1];
  return (
    typeof lon === 'number' &&
    typeof lat === 'number' &&
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -360 &&
    lon <= 360
  );
}

/**
 * Pure GeoJSON-to-LineSegments builder converting submarine cable LineString and
 * MultiLineString features into great-circle subdivided 3D spherical arcs above Earth
 * surface (`radius = EARTH_RADIUS_CABLES = 100.08`) for single-draw-call rendering.
 */
export function buildSubmarineCableGeometry(
  geojson: SubmarineCableFeatureCollection,
  options: CableGeometryBuildOptions = {},
): CableGeometryBuildResult {
  const radius = Math.max(100.01, options.radius ?? EARTH_RADIUS_CABLES);
  const maxSegmentDeg = Math.max(0.5, options.maxSegmentDeg ?? DEFAULT_MAX_SEGMENT_DEG);

  const positions: number[] = [];
  const colors: number[] = [];
  const tmpColor = new THREE.Color();

  let cableCount = 0;
  let segmentCount = 0;

  const features = Array.isArray(geojson?.features) ? geojson.features : [];

  const appendPolyline = (line: readonly CablePosition[], color: THREE.Color): boolean => {
    let emittedAny = false;
    for (let i = 0; i < line.length - 1; i++) {
      const start = line[i];
      const end = line[i + 1];
      if (!isValidCoordinate(start) || !isValidCoordinate(end)) continue;

      const a = latLonRadiusToCartesian(start[1], start[0], 1.0);
      const b = latLonRadiusToCartesian(end[1], end[0], 1.0);
      const dot = Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z));
      const omega = Math.acos(dot);

      if (omega < 1e-7) continue;

      const angleDeg = radToDeg(omega);
      const subSteps = Math.max(1, Math.ceil(angleDeg / maxSegmentDeg));
      const sinOmega = Math.sin(omega);

      let prevX = a.x * radius;
      let prevY = a.y * radius;
      let prevZ = a.z * radius;

      for (let step = 1; step <= subSteps; step++) {
        const t = step / subSteps;
        let ux: number;
        let uy: number;
        let uz: number;

        if (sinOmega < 1e-6) {
          ux = a.x + (b.x - a.x) * t;
          uy = a.y + (b.y - a.y) * t;
          uz = a.z + (b.z - a.z) * t;
        } else {
          const wA = Math.sin((1 - t) * omega) / sinOmega;
          const wB = Math.sin(t * omega) / sinOmega;
          ux = a.x * wA + b.x * wB;
          uy = a.y * wA + b.y * wB;
          uz = a.z * wA + b.z * wB;
        }

        const len = Math.hypot(ux, uy, uz) || 1;
        const curX = (ux / len) * radius;
        const curY = (uy / len) * radius;
        const curZ = (uz / len) * radius;

        positions.push(prevX, prevY, prevZ, curX, curY, curZ);
        colors.push(color.r, color.g, color.b, color.r, color.g, color.b);

        prevX = curX;
        prevY = curY;
        prevZ = curZ;
        segmentCount += 1;
        emittedAny = true;
      }
    }
    return emittedAny;
  };

  for (const feature of features) {
    const geom = feature?.geometry;
    if (!geom) continue;

    const rawColor = feature.properties?.color;
    try {
      tmpColor.set(typeof rawColor === 'string' && rawColor.trim() ? rawColor : DEFAULT_CABLE_COLOR);
    } catch {
      tmpColor.set(DEFAULT_CABLE_COLOR);
    }

    let featureEmitted = false;
    if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      featureEmitted = appendPolyline(geom.coordinates, tmpColor);
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      for (const part of geom.coordinates) {
        if (Array.isArray(part) && appendPolyline(part, tmpColor)) {
          featureEmitted = true;
        }
      }
    }

    if (featureEmitted) {
      cableCount += 1;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geometry.computeBoundingSphere();

  return {
    geometry,
    cableCount,
    segmentCount,
    vertexCount: segmentCount * 2,
  };
}

/**
 * Compute magnitude-proportional maximum scene radius for an earthquake ripple ring.
 * Strictly increasing with magnitude while staying legible on an R=100 globe.
 */
export function computeEarthquakeMaxScale(magnitude: number): number {
  const safeMag = Number.isFinite(magnitude) ? Math.max(0, magnitude) : 1;
  return 0.9 + Math.max(0, safeMag - 1.5) * 1.15;
}

/**
 * Compute instantaneous ripple scale & opacity from normalized phase in [0, 1).
 * Scale expands monotonically with phase; opacity fades smoothly from 1.0 toward 0.0.
 */
export function evaluateRippleAtPhase(
  magnitude: number,
  phase: number,
): { maxScale: number; scale: number; opacity: number } {
  const clampedPhase = Math.max(0, Math.min(1, Number.isFinite(phase) ? phase : 0));
  const maxScale = computeEarthquakeMaxScale(magnitude);
  const scale = maxScale * (0.2 + 0.8 * clampedPhase);
  const opacity = Math.pow(1 - clampedPhase, 1.35);
  return { maxScale, scale, opacity };
}

function getEarthquakeColor(magnitude: number, target: THREE.Color): THREE.Color {
  if (magnitude >= 6.0) return target.set('#ef4444'); // crimson alert
  if (magnitude >= 5.0) return target.set('#f97316'); // high-energy orange
  return target.set('#f59e0b'); // amber tremor
}

interface InternalRippleRecord {
  event: EarthquakeEvent;
  phase: number;
  maxScale: number;
  scale: number;
  opacity: number;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  color: THREE.Color;
}

function pointToSegmentDistSq2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return (px - ax) ** 2 + (py - ay) ** 2;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

function buildCableIndex(
  geojson: SubmarineCableFeatureCollection,
  radius = EARTH_RADIUS_CABLES,
): IndexedCableRecord[] {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  const records: IndexedCableRecord[] = [];

  for (let fi = 0; fi < features.length; fi++) {
    const feature = features[fi];
    const geom = feature?.geometry;
    if (!geom) continue;

    const rawId =
      typeof feature.properties?.id === 'string' && feature.properties.id.trim().length > 0
        ? feature.properties.id.trim()
        : `cable-${fi + 1}`;
    const rawName =
      typeof feature.properties?.name === 'string' && feature.properties.name.trim().length > 0
        ? feature.properties.name.trim()
        : rawId;
    const rawColor =
      typeof feature.properties?.color === 'string' && feature.properties.color.trim().length > 0
        ? feature.properties.color.trim()
        : DEFAULT_CABLE_COLOR;

    const lines: CablePosition[][] =
      geom.type === 'LineString' && Array.isArray(geom.coordinates)
        ? [geom.coordinates]
        : geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)
          ? (geom.coordinates as unknown[]).filter((p): p is CablePosition[] => Array.isArray(p))
          : [];

    const segPos: number[] = [];
    let totalKm = 0;
    let totalSegs = 0;
    const midCandidates: Array<{ lat: number; lon: number }> = [];

    for (const line of lines) {
      for (let i = 0; i < line.length - 1; i++) {
        const a = line[i];
        const b = line[i + 1];
        if (!isValidCoordinate(a) || !isValidCoordinate(b)) continue;
        const pA = latLonRadiusToCartesian(a[1], a[0], radius);
        const pB = latLonRadiusToCartesian(b[1], b[0], radius);
        segPos.push(pA.x, pA.y, pA.z, pB.x, pB.y, pB.z);
        totalKm += haversineKm(a[1], a[0], b[1], b[0]);
        totalSegs += 1;
        midCandidates.push({ lat: (a[1] + b[1]) * 0.5, lon: (a[0] + b[0]) * 0.5 });
      }
    }

    if (totalSegs === 0) continue;
    const mid = midCandidates[Math.floor(midCandidates.length / 2)] ?? { lat: 0, lon: 0 };

    records.push({
      summary: {
        id: rawId,
        name: rawName,
        color: rawColor,
        segmentCount: totalSegs,
        estimatedLengthKm: Math.round(totalKm),
        midpointLat: mid.lat,
        midpointLon: mid.lon,
      },
      segmentPositions: new Float32Array(segPos),
    });
  }

  return records;
}

/**
 * Pure Three.js StaticLayers managing:
 *   1. Submarine fiber-optic cables in a single THREE.LineSegments draw call (r = 100.08)
 *   2. USGS earthquake 3D expanding/fading ripple rings in a single InstancedMesh draw call (r = 100.15)
 *   3. Click-only picking & crisp highlight overlays for selected cables and earthquakes
 */
export class StaticLayers {
  public readonly group: THREE.Group;
  /** Single LineSegments draw call for all submarine fiber cables. */
  public readonly cablesLine: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  /** Single InstancedMesh draw call for all USGS earthquake ripple rings. */
  public earthquakeMesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly selectionGroup: THREE.Group;
  private readonly selectedCableLine: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly selectedQuakeReticle: THREE.LineLoop<THREE.BufferGeometry, THREE.LineBasicMaterial>;

  private readonly rippleCycleMs: number;
  private readonly quadGeometry: THREE.PlaneGeometry;
  private readonly rippleMaterial: THREE.ShaderMaterial;

  private earthquakeCapacity: number;
  private opacityArray: Float32Array;
  private colorArray: Float32Array;
  private opacityAttr!: THREE.InstancedBufferAttribute;
  private colorAttr!: THREE.InstancedBufferAttribute;

  private cableCount = 0;
  private cableSegmentCount = 0;
  private cableIndex: IndexedCableRecord[] = [];
  private cableById = new Map<string, IndexedCableRecord>();
  private selectedCableId: string | null = null;
  private selectedEarthquakeId: string | null = null;
  private ripples: InternalRippleRecord[] = [];
  private disposed = false;

  // Scratch vectors/matrices reused across updates
  private readonly tmpEast = new THREE.Vector3();
  private readonly tmpNorth = new THREE.Vector3();
  private readonly tmpBasis = new THREE.Matrix4();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly viewProjectionMatrix = new THREE.Matrix4();

  constructor(options: StaticLayersOptions = {}) {
    this.rippleCycleMs = Math.max(500, options.rippleCycleMs ?? DEFAULT_RIPPLE_CYCLE_MS);
    this.earthquakeCapacity = Math.max(
      16,
      options.initialEarthquakeCapacity ?? DEFAULT_EARTHQUAKE_CAPACITY,
    );

    this.group = new THREE.Group();
    this.group.name = 'meridian-static-layers-group';

    // 1. Submarine cables (single LineSegments)
    const initialGeoJson = options.cablesGeoJson ?? FALLBACK_SUBMARINE_CABLES_GEOJSON;
    const initialCables = buildSubmarineCableGeometry(initialGeoJson);
    this.cableCount = initialCables.cableCount;
    this.cableSegmentCount = initialCables.segmentCount;
    this.rebuildCableIndex(initialGeoJson);

    const cableMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.cablesLine = new THREE.LineSegments(initialCables.geometry, cableMaterial);
    this.cablesLine.name = 'meridian-submarine-cables';
    this.cablesLine.frustumCulled = false;
    this.group.add(this.cablesLine);

    // 1b. Selection highlight sub-group (kept nested so direct group children keep <= 1 LineSegments & InstancedMesh)
    this.selectionGroup = new THREE.Group();
    this.selectionGroup.name = 'meridian-static-selection-highlights';

    const selCableGeom = new THREE.BufferGeometry();
    selCableGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    const selCableMat = new THREE.LineBasicMaterial({
      color: '#f8fafc',
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
    });
    this.selectedCableLine = new THREE.LineSegments(selCableGeom, selCableMat);
    this.selectedCableLine.name = 'meridian-selected-cable-highlight';
    this.selectedCableLine.frustumCulled = false;
    this.selectedCableLine.visible = false;
    this.selectionGroup.add(this.selectedCableLine);

    const reticleSegments = 48;
    const reticleVerts = new Float32Array(reticleSegments * 3);
    for (let i = 0; i < reticleSegments; i++) {
      const a = (i / reticleSegments) * Math.PI * 2;
      reticleVerts[i * 3] = Math.cos(a);
      reticleVerts[i * 3 + 1] = 0;
      reticleVerts[i * 3 + 2] = Math.sin(a);
    }
    const reticleGeom = new THREE.BufferGeometry();
    reticleGeom.setAttribute('position', new THREE.BufferAttribute(reticleVerts, 3));
    const reticleMat = new THREE.LineBasicMaterial({
      color: '#fef08a',
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    this.selectedQuakeReticle = new THREE.LineLoop(reticleGeom, reticleMat);
    this.selectedQuakeReticle.name = 'meridian-selected-earthquake-reticle';
    this.selectedQuakeReticle.frustumCulled = false;
    this.selectedQuakeReticle.visible = false;
    this.selectionGroup.add(this.selectedQuakeReticle);
    this.group.add(this.selectionGroup);

    // 2. Earthquake ripples (single InstancedMesh using tangent-aligned XZ quad + GLSL shockwave shader)
    this.quadGeometry = new THREE.PlaneGeometry(2, 2);
    // Rotate plane from XY to XZ so local +Y aligns with Earth outward normal
    this.quadGeometry.rotateX(-Math.PI / 2);

    this.opacityArray = new Float32Array(this.earthquakeCapacity);
    this.colorArray = new Float32Array(this.earthquakeCapacity * 3);
    this.attachRippleInstanceAttributes();

    this.rippleMaterial = new THREE.ShaderMaterial({
      vertexShader: RIPPLE_VERT_SHADER,
      fragmentShader: RIPPLE_FRAG_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    this.earthquakeMesh = this.createEarthquakeInstancedMesh(this.earthquakeCapacity);
    this.group.add(this.earthquakeMesh);

    if (options.earthquakes) {
      this.setEarthquakes(options.earthquakes, { staggerPhases: options.staggerPhases });
    }
  }

  private attachRippleInstanceAttributes(): void {
    this.opacityAttr = new THREE.InstancedBufferAttribute(this.opacityArray, 1);
    this.opacityAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colorArray, 3);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.quadGeometry.setAttribute('aOpacity', this.opacityAttr);
    this.quadGeometry.setAttribute('aRippleColor', this.colorAttr);
  }

  private createEarthquakeInstancedMesh(
    capacity: number,
  ): THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
    const mesh = new THREE.InstancedMesh(this.quadGeometry, this.rippleMaterial, capacity);
    mesh.name = 'meridian-earthquake-ripples';
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    return mesh;
  }

  private ensureEarthquakeCapacity(required: number): void {
    if (required <= this.earthquakeCapacity) return;

    let nextCapacity = this.earthquakeCapacity;
    while (nextCapacity < required) {
      nextCapacity *= 2;
    }

    const wasVisible = this.earthquakeMesh.visible;
    this.group.remove(this.earthquakeMesh);
    this.earthquakeMesh.dispose();

    this.earthquakeCapacity = nextCapacity;
    this.opacityArray = new Float32Array(this.earthquakeCapacity);
    this.colorArray = new Float32Array(this.earthquakeCapacity * 3);
    this.attachRippleInstanceAttributes();

    this.earthquakeMesh = this.createEarthquakeInstancedMesh(this.earthquakeCapacity);
    this.earthquakeMesh.visible = wasVisible;
    this.group.add(this.earthquakeMesh);
  }

  private rebuildCableIndex(geojson: SubmarineCableFeatureCollection): void {
    this.cableIndex = buildCableIndex(geojson, EARTH_RADIUS_CABLES);
    this.cableById.clear();
    for (const rec of this.cableIndex) {
      this.cableById.set(rec.summary.id, rec);
    }
    if (this.selectedCableId) {
      this.setSelectedCableId(this.selectedCableId);
    }
  }

  public setCables(geojson: SubmarineCableFeatureCollection): void {
    if (this.disposed) return;

    const built = buildSubmarineCableGeometry(geojson);
    const oldGeometry = this.cablesLine.geometry;
    this.cablesLine.geometry = built.geometry;
    oldGeometry.dispose();

    this.cableCount = built.cableCount;
    this.cableSegmentCount = built.segmentCount;
    this.rebuildCableIndex(geojson);
  }

  public getCableSummaries(): readonly SubmarineCableSummary[] {
    return this.cableIndex.map((r) => r.summary);
  }

  public getCableSummaryById(cableId: string): SubmarineCableSummary | undefined {
    return this.cableById.get(cableId)?.summary;
  }

  public setSelectedCableId(cableId: string | null): void {
    if (this.disposed) return;
    this.selectedCableId = cableId;
    if (!cableId) {
      this.selectedCableLine.visible = false;
      return;
    }
    const rec = this.cableById.get(cableId);
    if (!rec) {
      this.selectedCableLine.visible = false;
      return;
    }
    // Elevate highlighted cable slightly above normal cables for crystal-clear contrast
    const boost = (EARTH_RADIUS_CABLES + 0.03) / EARTH_RADIUS_CABLES;
    const boosted = new Float32Array(rec.segmentPositions.length);
    for (let i = 0; i < rec.segmentPositions.length; i++) {
      boosted[i] = rec.segmentPositions[i]! * boost;
    }
    this.selectedCableLine.geometry.setAttribute('position', new THREE.BufferAttribute(boosted, 3));
    this.selectedCableLine.geometry.computeBoundingSphere();
    this.selectedCableLine.visible = this.cablesLine.visible;
  }

  public setSelectedEarthquakeId(earthquakeId: string | null): void {
    if (this.disposed) return;
    this.selectedEarthquakeId = earthquakeId;
    if (!earthquakeId) {
      this.selectedQuakeReticle.visible = false;
      return;
    }
    const match = this.ripples.find((r) => r.event.id === earthquakeId);
    if (!match) {
      this.selectedQuakeReticle.visible = false;
      return;
    }
    const reticleRadius = match.maxScale * 1.15;
    this.selectedQuakeReticle.position
      .copy(match.position)
      .multiplyScalar((EARTH_RADIUS_EARTHQUAKES + 0.04) / EARTH_RADIUS_EARTHQUAKES);
    this.selectedQuakeReticle.quaternion.copy(match.quaternion);
    this.selectedQuakeReticle.scale.set(reticleRadius, 1, reticleRadius);
    this.selectedQuakeReticle.visible = this.earthquakeMesh.visible;
  }

  /**
   * Click-only screen-space earthquake picker with Earth-sphere occlusion culling.
   */
  public pickEarthquakeAtScreenPoint(
    screenX: number,
    screenY: number,
    viewportWidth: number,
    viewportHeight: number,
    camera: THREE.Camera,
  ): PickedEarthquake | null {
    if (this.disposed || !this.earthquakeMesh.visible || this.ripples.length === 0) return null;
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
    const earthOccludeSq = (EARTH_RADIUS_SCENE * 0.995) ** 2;

    let best: PickedEarthquake | null = null;
    for (const r of this.ripples) {
      const px = r.position.x;
      const py = r.position.y;
      const pz = r.position.z;
      const dx = px - camX;
      const dy = py - camY;
      const dz = pz - camZ;
      const segLenSq = dx * dx + dy * dy + dz * dz;
      if (segLenSq > 1e-6) {
        const t = Math.max(0, Math.min(1, -(camX * dx + camY * dy + camZ * dz) / segLenSq));
        const cx = camX + t * dx;
        const cy = camY + t * dy;
        const cz = camZ + t * dz;
        if (cx * cx + cy * cy + cz * cz < earthOccludeSq) continue;
      }

      const clipX = m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!;
      const clipY = m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!;
      const clipZ = m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!;
      const clipW = m[3]! * px + m[7]! * py + m[11]! * pz + m[15]!;
      if (clipW <= 0) continue;
      const invW = 1 / clipW;
      const ndcZ = clipZ * invW;
      if (ndcZ < -1 || ndcZ > 1) continue;

      const sx = (clipX * invW * 0.5 + 0.5) * viewportWidth;
      const sy = (1 - (clipY * invW * 0.5 + 0.5)) * viewportHeight;
      const distPx = Math.hypot(sx - screenX, sy - screenY);
      const hitThreshold = Math.max(14, Math.min(28, 10 + r.event.magnitude * 2.5));
      if (distPx <= hitThreshold && (!best || distPx < best.distancePx)) {
        best = { event: r.event, distancePx: distPx };
      }
    }
    return best;
  }

  /**
   * Click-only 2D screen-space segment distance picker across all submarine cables
   * with Earth hemisphere occlusion culling.
   */
  public pickCableAtScreenPoint(
    screenX: number,
    screenY: number,
    viewportWidth: number,
    viewportHeight: number,
    camera: THREE.Camera,
    thresholdPx = 10,
  ): PickedCable | null {
    if (this.disposed || !this.cablesLine.visible || this.cableIndex.length === 0) return null;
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
    const camLen = Math.hypot(camX, camY, camZ) || 1;
    // Points on sphere of radius R are visible from camera distance D iff dot(p_unit, cam_unit) >= R / D
    const horizonCos = (EARTH_RADIUS_SCENE / Math.max(EARTH_RADIUS_SCENE + 0.1, camLen)) - 0.03;
    const camUx = camX / camLen;
    const camUy = camY / camLen;
    const camUz = camZ / camLen;
    const invCableR = 1 / EARTH_RADIUS_CABLES;
    const thresholdSq = thresholdPx * thresholdPx;

    let bestCable: SubmarineCableSummary | null = null;
    let bestDistSq = thresholdSq;

    for (const rec of this.cableIndex) {
      const segs = rec.segmentPositions;
      for (let i = 0; i < segs.length; i += 6) {
        const ax = segs[i]!;
        const ay = segs[i + 1]!;
        const az = segs[i + 2]!;
        const bx = segs[i + 3]!;
        const by = segs[i + 4]!;
        const bz = segs[i + 5]!;

        // Fast horizon backface cull
        const dotA = (ax * camUx + ay * camUy + az * camUz) * invCableR;
        const dotB = (bx * camUx + by * camUy + bz * camUz) * invCableR;
        if (dotA < horizonCos && dotB < horizonCos) continue;

        const wA = m[3]! * ax + m[7]! * ay + m[11]! * az + m[15]!;
        const wB = m[3]! * bx + m[7]! * by + m[11]! * bz + m[15]!;
        if (wA <= 0 || wB <= 0) continue;

        const invWA = 1 / wA;
        const invWB = 1 / wB;
        const sax = ((m[0]! * ax + m[4]! * ay + m[8]! * az + m[12]!) * invWA * 0.5 + 0.5) * viewportWidth;
        const say = (1 - ((m[1]! * ax + m[5]! * ay + m[9]! * az + m[13]!) * invWA * 0.5 + 0.5)) * viewportHeight;
        const sbx = ((m[0]! * bx + m[4]! * by + m[8]! * bz + m[12]!) * invWB * 0.5 + 0.5) * viewportWidth;
        const sby = (1 - ((m[1]! * bx + m[5]! * by + m[9]! * bz + m[13]!) * invWB * 0.5 + 0.5)) * viewportHeight;

        const dSq = pointToSegmentDistSq2D(screenX, screenY, sax, say, sbx, sby);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestCable = rec.summary;
        }
      }
    }

    return bestCable ? { cable: bestCable, distancePx: Math.sqrt(bestDistSq) } : null;
  }

  public setEarthquakes(
    events: readonly EarthquakeEvent[],
    options: { staggerPhases?: boolean } = {},
  ): void {
    if (this.disposed) return;

    const validEvents = events.filter(
      (ev) =>
        Number.isFinite(ev.lat) &&
        Number.isFinite(ev.lon) &&
        Number.isFinite(ev.magnitude) &&
        ev.lat >= -90 &&
        ev.lat <= 90,
    );

    this.ensureEarthquakeCapacity(validEvents.length);

    const stagger = options.staggerPhases ?? true;
    const prevPhases = new Map<string, number>();
    for (const r of this.ripples) {
      prevPhases.set(r.event.id, r.phase);
    }

    this.ripples = validEvents.map((ev, index) => {
      const posObj = latLonRadiusToCartesian(ev.lat, ev.lon, EARTH_RADIUS_EARTHQUAKES);
      const position = new THREE.Vector3(posObj.x, posObj.y, posObj.z);
      const normal = position.clone().normalize();

      // Polar-safe local tangent frame: X = east, Y = outward normal, Z = north
      this.tmpEast.crossVectors(WORLD_UP_Y, normal);
      if (this.tmpEast.lengthSq() < 1e-10) {
        this.tmpEast.crossVectors(POLE_FALLBACK_AXIS, normal);
      }
      this.tmpEast.normalize();
      this.tmpNorth.crossVectors(normal, this.tmpEast).normalize();
      this.tmpBasis.makeBasis(this.tmpEast, normal, this.tmpNorth);
      const quaternion = new THREE.Quaternion().setFromRotationMatrix(this.tmpBasis);

      const initialPhase = prevPhases.get(ev.id) ?? (stagger ? (index * 0.23) % 1 : 0);
      const evalState = evaluateRippleAtPhase(ev.magnitude, initialPhase);
      const color = getEarthquakeColor(ev.magnitude, new THREE.Color());

      return {
        event: ev,
        phase: initialPhase,
        maxScale: evalState.maxScale,
        scale: evalState.scale,
        opacity: evalState.opacity,
        position,
        quaternion,
        color,
      };
    });

    this.syncEarthquakeBuffers();
    if (this.selectedEarthquakeId) {
      this.setSelectedEarthquakeId(this.selectedEarthquakeId);
    }
  }

  /**
   * Advance earthquake ripple animations smoothly by `deltaMs` milliseconds.
   */
  public update(deltaMs: number): void {
    if (this.disposed || this.ripples.length === 0) return;

    const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    const phaseStep = safeDelta / this.rippleCycleMs;

    for (let i = 0; i < this.ripples.length; i++) {
      const r = this.ripples[i]!;
      if (phaseStep > 0) {
        r.phase = (r.phase + phaseStep) % 1;
      }
      const next = evaluateRippleAtPhase(r.event.magnitude, r.phase);
      r.maxScale = next.maxScale;
      r.scale = next.scale;
      r.opacity = next.opacity;
    }

    this.syncEarthquakeBuffers();
    if (this.selectedEarthquakeId) {
      this.setSelectedEarthquakeId(this.selectedEarthquakeId);
    }
  }

  private syncEarthquakeBuffers(): void {
    const count = this.ripples.length;
    for (let i = 0; i < count; i++) {
      const r = this.ripples[i]!;
      this.tmpScale.set(r.scale, 1, r.scale);
      this.tmpMatrix.compose(r.position, r.quaternion, this.tmpScale);
      this.earthquakeMesh.setMatrixAt(i, this.tmpMatrix);

      this.opacityArray[i] = r.opacity;
      const cOff = i * 3;
      this.colorArray[cOff] = r.color.r;
      this.colorArray[cOff + 1] = r.color.g;
      this.colorArray[cOff + 2] = r.color.b;
    }

    this.earthquakeMesh.count = count;
    this.earthquakeMesh.instanceMatrix.needsUpdate = true;
    this.opacityAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
  }

  public setCablesVisible(visible: boolean): void {
    this.cablesLine.visible = visible;
    this.selectedCableLine.visible = visible && this.selectedCableId !== null;
  }

  public setEarthquakesVisible(visible: boolean): void {
    this.earthquakeMesh.visible = visible;
    this.selectedQuakeReticle.visible = visible && this.selectedEarthquakeId !== null;
  }

  public getCableCount(): number {
    return this.cableCount;
  }

  public getCableSegmentCount(): number {
    return this.cableSegmentCount;
  }

  public getEarthquakeCount(): number {
    return this.ripples.length;
  }

  public getEarthquakeEvents(): readonly EarthquakeEvent[] {
    return this.ripples.map((r) => r.event);
  }

  public getRippleStates(): readonly EarthquakeRippleState[] {
    return this.ripples.map((r) => ({
      id: r.event.id,
      magnitude: r.event.magnitude,
      lat: r.event.lat,
      lon: r.event.lon,
      place: r.event.place,
      depthKm: r.event.depthKm,
      phase: r.phase,
      maxScale: r.maxScale,
      scale: r.scale,
      opacity: r.opacity,
      radiusScene: r.position.length(),
    }));
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.group.remove(this.cablesLine);
    this.cablesLine.geometry.dispose();
    this.cablesLine.material.dispose();

    this.group.remove(this.selectionGroup);
    this.selectedCableLine.geometry.dispose();
    this.selectedCableLine.material.dispose();
    this.selectedQuakeReticle.geometry.dispose();
    this.selectedQuakeReticle.material.dispose();

    this.group.remove(this.earthquakeMesh);
    this.earthquakeMesh.dispose();
    this.quadGeometry.dispose();
    this.rippleMaterial.dispose();

    this.cableIndex = [];
    this.cableById.clear();
    this.ripples = [];
  }
}
