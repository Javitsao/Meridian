import {
  EARTH_RADIUS_CABLES,
  EARTH_RADIUS_EARTHQUAKES,
  latLonRadiusToCartesian,
  radToDeg,
  type EarthquakeEvent,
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

/**
 * Pure Three.js StaticLayers managing:
 *   1. Submarine fiber-optic cables in a single THREE.LineSegments draw call (r = 100.08)
 *   2. USGS earthquake 3D expanding/fading ripple rings in a single InstancedMesh draw call (r = 100.15)
 */
export class StaticLayers {
  public readonly group: THREE.Group;
  /** Single LineSegments draw call for all submarine fiber cables. */
  public readonly cablesLine: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  /** Single InstancedMesh draw call for all USGS earthquake ripple rings. */
  public earthquakeMesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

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
  private ripples: InternalRippleRecord[] = [];
  private disposed = false;

  // Scratch vectors/matrices reused across updates
  private readonly tmpEast = new THREE.Vector3();
  private readonly tmpNorth = new THREE.Vector3();
  private readonly tmpBasis = new THREE.Matrix4();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMatrix = new THREE.Matrix4();

  constructor(options: StaticLayersOptions = {}) {
    this.rippleCycleMs = Math.max(500, options.rippleCycleMs ?? DEFAULT_RIPPLE_CYCLE_MS);
    this.earthquakeCapacity = Math.max(
      16,
      options.initialEarthquakeCapacity ?? DEFAULT_EARTHQUAKE_CAPACITY,
    );

    this.group = new THREE.Group();
    this.group.name = 'meridian-static-layers-group';

    // 1. Submarine cables (single LineSegments)
    const initialCables = buildSubmarineCableGeometry(
      options.cablesGeoJson ?? FALLBACK_SUBMARINE_CABLES_GEOJSON,
    );
    this.cableCount = initialCables.cableCount;
    this.cableSegmentCount = initialCables.segmentCount;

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

  public setCables(geojson: SubmarineCableFeatureCollection): void {
    if (this.disposed) return;

    const built = buildSubmarineCableGeometry(geojson);
    const oldGeometry = this.cablesLine.geometry;
    this.cablesLine.geometry = built.geometry;
    oldGeometry.dispose();

    this.cableCount = built.cableCount;
    this.cableSegmentCount = built.segmentCount;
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
  }

  public setEarthquakesVisible(visible: boolean): void {
    this.earthquakeMesh.visible = visible;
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

    this.group.remove(this.earthquakeMesh);
    this.earthquakeMesh.dispose();
    this.quadGeometry.dispose();
    this.rippleMaterial.dispose();

    this.ripples = [];
  }
}
