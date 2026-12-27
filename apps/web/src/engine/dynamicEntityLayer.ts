import {
  EARTH_RADIUS_SCENE,
  cartesianToLatLonAlt,
  degToRad,
  latLonRadiusToCartesian,
  type BinaryEntityRecord,
  type EntityIndexEntry,
  type TelemetryFrame,
  type TelemetryLayer,
} from '@meridian/shared';
import * as THREE from 'three';
import type { EntityLabelInfo } from '../utils/entityFilters';
import type { DynamicRadarInput } from '../utils/spatialRadar';

export interface PickedDynamicEntity {
  index: number;
  entityId: number;
  layer: TelemetryLayer;
  distancePx: number;
  record: BinaryEntityRecord;
}

interface SnapshotBuffer {
  readonly timestampMs: number;
  readonly receiveTimeMs: number;
  readonly count: number;
  readonly ids: Uint32Array;
  readonly unitDirs: Float32Array;
  readonly radii: Float32Array;
  readonly headings: Float32Array;
  readonly records: BinaryEntityRecord[];
  readonly idToIndex: Map<number, number>;
}

export interface DynamicEntityLayerConfig {
  readonly layer: TelemetryLayer;
  readonly groupName: string;
  readonly meshName: string;
  readonly minClearanceRadius: number;
  readonly defaultIntervalMs: number;
  readonly baseScale: number;
  readonly selectedScale: number;
  readonly baseColorHex: string;
  readonly selectedColorHex: string;
  readonly initialCapacity?: number;
  readonly createGeometry: () => THREE.BufferGeometry;
  readonly computeRadius: (record: BinaryEntityRecord) => number;
}

const DEFAULT_CAPACITY = 10_000;
const MIN_MOVEMENT_SQ = 1e-10;
const WORLD_UP_Y = new THREE.Vector3(0, 1, 0);
const POLE_FALLBACK_AXIS = new THREE.Vector3(1, 0, 0);
export const REFERENCE_ENTITY_VIEW_DISTANCE = 200;
export const MIN_ZOOM_SCALE_MULTIPLIER = 0.008;
export const MAX_ZOOM_SCALE_MULTIPLIER = 1.25;

/**
 * Compute a camera-distance-compensated world scale multiplier so aircraft and ships
 * maintain a consistent, comfortable on-screen size across zoom levels instead of
 * blowing up proportionally when zooming in close to the Earth surface.
 */
export function computeZoomCompensatedScale(
  distanceToCamera: number,
  referenceDistance = REFERENCE_ENTITY_VIEW_DISTANCE,
): number {
  if (!Number.isFinite(distanceToCamera) || distanceToCamera <= 0 || referenceDistance <= 0) {
    return 1.0;
  }
  const ratio = distanceToCamera / referenceDistance;
  const compensated = Math.pow(ratio, 0.92);
  return Math.max(MIN_ZOOM_SCALE_MULTIPLIER, Math.min(MAX_ZOOM_SCALE_MULTIPLIER, compensated));
}

function interpolateHeadingDeg(fromDeg: number, toDeg: number, alpha: number): number {
  const delta = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  return fromDeg + delta * alpha;
}

/**
 * Shared pure-Three.js InstancedMesh layer for high-density dynamic entities
 * (flights and ships) with <= 1 draw call, buffered great-circle SLERP interpolation,
 * antimeridian/pole-safe tangent orientation, and click-only screen-space picking.
 */
export class DynamicEntityLayer {
  public readonly layer: TelemetryLayer;
  public readonly group: THREE.Group;
  public mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

  private readonly config: DynamicEntityLayerConfig;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly baseColor: THREE.Color;
  private readonly selectedColor: THREE.Color;

  private capacity: number;
  private prevSnapshot: SnapshotBuffer | null = null;
  private currSnapshot: SnapshotBuffer | null = null;
  private prevIndexForCurr = new Int32Array(0);
  private interpolationIntervalMs: number;
  private renderedPositions = new Float32Array(0);
  private renderedForwards = new Float32Array(0);
  private visibleSlotToSnapshotIndex = new Int32Array(0);
  private snapshotIndexToVisibleSlot = new Int32Array(0);
  private entityLabels = new Map<number, EntityLabelInfo>();
  private filterPredicate:
    | ((record: BinaryEntityRecord, label: EntityLabelInfo | undefined) => boolean)
    | null = null;
  private activeCount = 0;
  private totalCount = 0;
  private selectedEntityId: number | null = null;
  private lastAlpha = 1;
  private lastCameraPos = new THREE.Vector3();
  private hasLastCameraPos = false;
  private disposed = false;

  // Scratch objects reused every frame to avoid GC churn across 5,000+ instances
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpEast = new THREE.Vector3();
  private readonly tmpNorth = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpBasis = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly viewProjectionMatrix = new THREE.Matrix4();

  constructor(config: DynamicEntityLayerConfig) {
    this.config = config;
    this.layer = config.layer;
    this.interpolationIntervalMs = config.defaultIntervalMs;
    this.capacity = Math.max(64, config.initialCapacity ?? DEFAULT_CAPACITY);
    this.baseColor = new THREE.Color(config.baseColorHex);
    this.selectedColor = new THREE.Color(config.selectedColorHex);

    this.group = new THREE.Group();
    this.group.name = config.groupName;

    this.geometry = config.createGeometry();
    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      toneMapped: false,
      vertexColors: this.geometry.hasAttribute('color'),
    });

    this.mesh = this.createInstancedMesh(this.capacity);
    this.group.add(this.mesh);
  }

  private createInstancedMesh(
    capacity: number,
  ): THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
    const instanced = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    instanced.name = this.config.meshName;
    instanced.count = 0;
    instanced.frustumCulled = false;
    instanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Pre-initialize instanceColor attribute so per-instance selection highlighting works cleanly
    instanced.setColorAt(0, this.baseColor);
    if (instanced.instanceColor) {
      instanced.instanceColor.needsUpdate = true;
    }
    return instanced;
  }

  private ensureCapacity(requiredCount: number): void {
    if (requiredCount <= this.capacity) return;

    let nextCapacity = this.capacity;
    while (nextCapacity < requiredCount) {
      nextCapacity *= 2;
    }

    const wasVisible = this.mesh.visible;
    this.group.remove(this.mesh);
    this.mesh.dispose();

    this.capacity = nextCapacity;
    this.mesh = this.createInstancedMesh(this.capacity);
    this.mesh.visible = wasVisible;
    this.group.add(this.mesh);
  }

  /**
   * Push a newly decoded TelemetryFrame snapshot for buffered interpolation.
   * `receiveTimeMs` defaults to `frame.timestampMs` for deterministic testing;
   * live browser loops pass `performance.now()` to avoid server/client clock skew.
   */
  public pushFrame(frame: TelemetryFrame, receiveTimeMs: number = frame.timestampMs): void {
    if (this.disposed || frame.layer !== this.layer) return;

    const count = frame.entities.length;
    this.ensureCapacity(count);

    const ids = new Uint32Array(count);
    const unitDirs = new Float32Array(count * 3);
    const radii = new Float32Array(count);
    const headings = new Float32Array(count);
    const idToIndex = new Map<number, number>();

    for (let i = 0; i < count; i++) {
      const entity = frame.entities[i]!;
      ids[i] = entity.entityId;
      idToIndex.set(entity.entityId, i);

      const unit = latLonRadiusToCartesian(entity.lat, entity.lon, 1.0);
      const offset = i * 3;
      unitDirs[offset] = unit.x;
      unitDirs[offset + 1] = unit.y;
      unitDirs[offset + 2] = unit.z;

      radii[i] = Math.max(this.config.minClearanceRadius, this.config.computeRadius(entity));
      headings[i] = entity.heading;
    }

    const nextSnapshot: SnapshotBuffer = {
      timestampMs: frame.timestampMs,
      receiveTimeMs: Number.isFinite(receiveTimeMs) ? receiveTimeMs : frame.timestampMs,
      count,
      ids,
      unitDirs,
      radii,
      headings,
      records: frame.entities,
      idToIndex,
    };

    const prev = this.currSnapshot;
    this.prevSnapshot = prev;
    this.currSnapshot = nextSnapshot;

    // Precompute prev-index lookup once per frame receipt (zero Map lookups in RAF loop)
    if (this.prevIndexForCurr.length < count) {
      this.prevIndexForCurr = new Int32Array(count);
    }
    if (prev) {
      for (let i = 0; i < count; i++) {
        const match = prev.idToIndex.get(ids[i]!);
        this.prevIndexForCurr[i] = match !== undefined ? match : -1;
      }
      const frameDt = nextSnapshot.timestampMs - prev.timestampMs;
      const recvDt = nextSnapshot.receiveTimeMs - prev.receiveTimeMs;
      this.interpolationIntervalMs =
        frameDt > 0 ? frameDt : recvDt > 0 ? recvDt : this.config.defaultIntervalMs;
    } else {
      this.prevIndexForCurr.fill(-1, 0, count);
      this.interpolationIntervalMs = this.config.defaultIntervalMs;
    }

    if (this.renderedPositions.length < count * 3) {
      this.renderedPositions = new Float32Array(count * 3);
    }
    if (this.renderedForwards.length < count * 3) {
      this.renderedForwards = new Float32Array(count * 3);
    }
    if (this.visibleSlotToSnapshotIndex.length < count) {
      this.visibleSlotToSnapshotIndex = new Int32Array(count);
    }
    if (this.snapshotIndexToVisibleSlot.length < count) {
      this.snapshotIndexToVisibleSlot = new Int32Array(count);
    }
    this.totalCount = count;

    // Render immediately at start of new buffer interval (or alpha=1 if first snapshot)
    this.update(nextSnapshot.receiveTimeMs, this.hasLastCameraPos ? this.lastCameraPos : null);
  }

  public setEntityLabels(entries: readonly EntityIndexEntry[]): void {
    if (this.disposed) return;
    this.entityLabels.clear();
    for (const entry of entries) {
      this.entityLabels.set(entry.entityId, {
        callsign: entry.callsign,
        name: entry.name,
      });
    }
    if (this.filterPredicate && this.currSnapshot) {
      this.update(
        this.currSnapshot.receiveTimeMs + this.lastAlpha * this.interpolationIntervalMs,
        this.hasLastCameraPos ? this.lastCameraPos : null,
      );
    }
  }

  public getEntityLabel(entityId: number): EntityLabelInfo | undefined {
    return this.entityLabels.get(entityId);
  }

  /**
   * Apply a live filter predicate over dynamic entities while preserving <= 1 InstancedMesh draw call.
   * Returns the updated count of visible entities.
   */
  public setFilterPredicate(
    predicate: ((record: BinaryEntityRecord, label: EntityLabelInfo | undefined) => boolean) | null,
  ): number {
    if (this.disposed) return 0;
    this.filterPredicate = predicate;
    if (this.currSnapshot) {
      this.update(
        this.currSnapshot.receiveTimeMs + this.lastAlpha * this.interpolationIntervalMs,
        this.hasLastCameraPos ? this.lastCameraPos : null,
      );
    }
    return this.activeCount;
  }

  /**
   * Compute buffered interpolation progress alpha = clamp((tRender - t1) / (t1 - t0), 0, 1),
   * update all InstancedMesh matrices via spherical SLERP + tangent/heading orientation.
   * When `cameraPos` is supplied, applies distance-compensated scaling so icons stay crisp
   * and screen-size-consistent when zooming in or out.
   */
  public update(renderTimeMs: number, cameraPos?: THREE.Vector3 | null): void {
    if (this.disposed) return;

    const useCameraScale =
      cameraPos !== null &&
      cameraPos !== undefined &&
      Number.isFinite(cameraPos.x) &&
      Number.isFinite(cameraPos.y) &&
      Number.isFinite(cameraPos.z);
    if (useCameraScale) {
      this.lastCameraPos.copy(cameraPos);
      this.hasLastCameraPos = true;
    }
    const camX = useCameraScale ? cameraPos.x : 0;
    const camY = useCameraScale ? cameraPos.y : 0;
    const camZ = useCameraScale ? cameraPos.z : 0;

    const curr = this.currSnapshot;
    if (!curr || curr.count === 0) {
      this.activeCount = 0;
      this.totalCount = 0;
      this.mesh.count = 0;
      return;
    }

    const prev = this.prevSnapshot;
    let alpha = 1;
    if (prev !== null) {
      const elapsed = renderTimeMs - curr.receiveTimeMs;
      alpha = Math.max(0, Math.min(1, elapsed / Math.max(1, this.interpolationIntervalMs)));
    }
    this.lastAlpha = alpha;

    const count = curr.count;
    this.totalCount = count;
    const currDirs = curr.unitDirs;
    const currRadii = curr.radii;
    const currHeadings = curr.headings;
    const currIds = curr.ids;
    const currRecords = curr.records;
    const prevDirs = prev?.unitDirs ?? null;
    const prevRadii = prev?.radii ?? null;
    const prevHeadings = prev?.headings ?? null;

    const minR = this.config.minClearanceRadius;
    let visibleSlot = 0;

    for (let i = 0; i < count; i++) {
      const off = i * 3;
      const bx = currDirs[off]!;
      const by = currDirs[off + 1]!;
      const bz = currDirs[off + 2]!;
      const rb = currRadii[i]!;

      const prevIdx = prev ? this.prevIndexForCurr[i]! : -1;

      let ux = bx;
      let uy = by;
      let uz = bz;
      let radius = rb;
      let hasMovementTangent = false;

      if (prevIdx >= 0 && prevDirs && prevRadii) {
        const pOff = prevIdx * 3;
        const ax = prevDirs[pOff]!;
        const ay = prevDirs[pOff + 1]!;
        const az = prevDirs[pOff + 2]!;
        const ra = prevRadii[prevIdx]!;

        // Spherical linear interpolation (SLERP) along the shortest great-circle arc
        const dot = Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz));
        if (alpha <= 0) {
          ux = ax;
          uy = ay;
          uz = az;
        } else if (alpha >= 1) {
          ux = bx;
          uy = by;
          uz = bz;
        } else if (dot > 0.999999) {
          ux = ax + (bx - ax) * alpha;
          uy = ay + (by - ay) * alpha;
          uz = az + (bz - az) * alpha;
        } else if (dot < -0.999999) {
          // Antipodal degenerate case: pick deterministic orthogonal axis on great circle
          const orthX = Math.abs(ay) < 0.9 ? -az : 0;
          const orthY = Math.abs(ay) < 0.9 ? 0 : -az;
          const orthZ = Math.abs(ay) < 0.9 ? ax : ay;
          const orthLen = Math.hypot(orthX, orthY, orthZ) || 1;
          const theta = Math.PI * alpha;
          const cosT = Math.cos(theta);
          const sinT = Math.sin(theta);
          ux = ax * cosT + (orthX / orthLen) * sinT;
          uy = ay * cosT + (orthY / orthLen) * sinT;
          uz = az * cosT + (orthZ / orthLen) * sinT;
        } else {
          const omega = Math.acos(dot);
          const sinOmega = Math.sin(omega);
          const wA = Math.sin((1 - alpha) * omega) / sinOmega;
          const wB = Math.sin(alpha * omega) / sinOmega;
          ux = ax * wA + bx * wB;
          uy = ay * wA + by * wB;
          uz = az * wA + bz * wB;
        }

        const uLen = Math.hypot(ux, uy, uz);
        if (uLen > 1e-12) {
          ux /= uLen;
          uy /= uLen;
          uz /= uLen;
        } else {
          ux = bx;
          uy = by;
          uz = bz;
        }

        radius = Math.max(minR, ra + (rb - ra) * alpha);

        // Compute forward great-circle tangent by projecting (b - a) onto tangent plane at u
        const dx = bx - ax;
        const dy = by - ay;
        const dz = bz - az;
        if (dx * dx + dy * dy + dz * dz > MIN_MOVEMENT_SQ) {
          const proj = dx * ux + dy * uy + dz * uz;
          const fx = dx - proj * ux;
          const fy = dy - proj * uy;
          const fz = dz - proj * uz;
          const fLen = Math.hypot(fx, fy, fz);
          if (fLen > 1e-7) {
            this.tmpForward.set(fx / fLen, fy / fLen, fz / fLen);
            hasMovementTangent = true;
          }
        }
      }

      this.tmpDir.set(ux, uy, uz);

      // Fall back to heading-derived local tangent when entity is stationary or single-frame
      if (!hasMovementTangent) {
        const headingDeg =
          prevIdx >= 0 && prevHeadings
            ? interpolateHeadingDeg(prevHeadings[prevIdx]!, currHeadings[i]!, alpha)
            : currHeadings[i]!;
        this.computeHeadingTangent(this.tmpDir, headingDeg, this.tmpForward);
      }

      // Build right-handed orthonormal frame: X = right, Y = outward normal, Z = forward nose
      this.tmpRight.crossVectors(this.tmpDir, this.tmpForward);
      if (this.tmpRight.lengthSq() < 1e-10) {
        this.computeHeadingTangent(this.tmpDir, currHeadings[i]!, this.tmpForward);
        this.tmpRight.crossVectors(this.tmpDir, this.tmpForward);
      }
      this.tmpRight.normalize();
      this.tmpForward.crossVectors(this.tmpRight, this.tmpDir).normalize();

      const px = ux * radius;
      const py = uy * radius;
      const pz = uz * radius;
      this.renderedPositions[off] = px;
      this.renderedPositions[off + 1] = py;
      this.renderedPositions[off + 2] = pz;
      this.renderedForwards[off] = this.tmpForward.x;
      this.renderedForwards[off + 1] = this.tmpForward.y;
      this.renderedForwards[off + 2] = this.tmpForward.z;

      const record = currRecords[i]!;
      const entityId = currIds[i]!;
      const passesFilter =
        this.filterPredicate === null ||
        this.filterPredicate(record, this.entityLabels.get(entityId));

      if (!passesFilter) {
        this.snapshotIndexToVisibleSlot[i] = -1;
        continue;
      }

      this.tmpBasis.makeBasis(this.tmpRight, this.tmpDir, this.tmpForward);
      this.tmpQuat.setFromRotationMatrix(this.tmpBasis);

      const isSelected = this.selectedEntityId !== null && entityId === this.selectedEntityId;
      const baseScale = isSelected ? this.config.selectedScale : this.config.baseScale;
      const zoomMultiplier = useCameraScale
        ? computeZoomCompensatedScale(Math.hypot(px - camX, py - camY, pz - camZ))
        : 1.0;
      const scale = baseScale * zoomMultiplier;
      this.tmpPos.set(px, py, pz);
      this.tmpScale.set(scale, scale, scale);
      this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);

      this.mesh.setMatrixAt(visibleSlot, this.tmpMatrix);
      this.mesh.setColorAt(visibleSlot, isSelected ? this.selectedColor : this.baseColor);
      this.visibleSlotToSnapshotIndex[visibleSlot] = i;
      this.snapshotIndexToVisibleSlot[i] = visibleSlot;
      visibleSlot += 1;
    }

    this.activeCount = visibleSlot;
    this.mesh.count = visibleSlot;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  private computeHeadingTangent(
    outwardNormal: THREE.Vector3,
    headingDeg: number,
    target: THREE.Vector3,
  ): void {
    // True East = normalize(WorldY x outwardNormal); fallback cleanly at exact poles
    this.tmpEast.crossVectors(WORLD_UP_Y, outwardNormal);
    if (this.tmpEast.lengthSq() < 1e-10) {
      this.tmpEast.crossVectors(POLE_FALLBACK_AXIS, outwardNormal);
    }
    this.tmpEast.normalize();
    // True North = outwardNormal x East
    this.tmpNorth.crossVectors(outwardNormal, this.tmpEast).normalize();

    const theta = degToRad(Number.isFinite(headingDeg) ? headingDeg : 0);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    target
      .set(
        this.tmpNorth.x * cosT + this.tmpEast.x * sinT,
        this.tmpNorth.y * cosT + this.tmpEast.y * sinT,
        this.tmpNorth.z * cosT + this.tmpEast.z * sinT,
      )
      .normalize();
  }

  /**
   * Click-only screen-space entity picker with Earth-sphere occlusion culling.
   */
  public pickAtScreenPoint(
    screenX: number,
    screenY: number,
    viewportWidth: number,
    viewportHeight: number,
    camera: THREE.Camera,
    thresholdPx = 14,
  ): PickedDynamicEntity | null {
    if (this.disposed || !this.mesh.visible || this.activeCount === 0 || !this.currSnapshot) {
      return null;
    }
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

    const earthOccludeRadiusSq = (EARTH_RADIUS_SCENE * 0.995) ** 2;
    const thresholdSq = thresholdPx * thresholdPx;

    let bestIndex = -1;
    let bestDistSq = thresholdSq;
    let bestNdcZ = Number.POSITIVE_INFINITY;

    const positions = this.renderedPositions;
    for (let slot = 0; slot < this.activeCount; slot++) {
      const snapIdx = this.visibleSlotToSnapshotIndex[slot]!;
      const off = snapIdx * 3;
      const px = positions[off]!;
      const py = positions[off + 1]!;
      const pz = positions[off + 2]!;
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;

      const dx = px - camX;
      const dy = py - camY;
      const dz = pz - camZ;
      const segLenSq = dx * dx + dy * dy + dz * dz;
      if (segLenSq > 1e-6) {
        const t = Math.max(0, Math.min(1, -(camX * dx + camY * dy + camZ * dz) / segLenSq));
        const cx = camX + t * dx;
        const cy = camY + t * dy;
        const cz = camZ + t * dz;
        if (cx * cx + cy * cy + cz * cz < earthOccludeRadiusSq) {
          continue;
        }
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

      const distX = sx - screenX;
      const distY = sy - screenY;
      const distSq = distX * distX + distY * distY;

      if (distSq < bestDistSq - 0.25 || (Math.abs(distSq - bestDistSq) <= 0.25 && ndcZ < bestNdcZ)) {
        bestDistSq = distSq;
        bestNdcZ = ndcZ;
        bestIndex = snapIdx;
      }
    }

    if (bestIndex < 0) return null;
    const record = this.currSnapshot.records[bestIndex];
    if (!record) return null;

    return {
      index: bestIndex,
      entityId: record.entityId,
      layer: this.layer,
      distancePx: Math.sqrt(bestDistSq),
      record,
    };
  }

  public setSelectedEntityId(entityId: number | null): void {
    if (this.selectedEntityId === entityId) return;
    this.selectedEntityId = entityId;
    if (this.currSnapshot) {
      this.update(
        this.currSnapshot.receiveTimeMs + this.lastAlpha * this.interpolationIntervalMs,
        this.hasLastCameraPos ? this.lastCameraPos : null,
      );
    }
  }

  public getSelectedEntityId(): number | null {
    return this.selectedEntityId;
  }

  public setVisible(visible: boolean): void {
    this.mesh.visible = visible;
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public getTotalCount(): number {
    return this.totalCount;
  }

  public getVisibleEntityIds(): number[] {
    if (!this.currSnapshot) return [];
    const ids: number[] = [];
    for (let slot = 0; slot < this.activeCount; slot++) {
      const snapIdx = this.visibleSlotToSnapshotIndex[slot]!;
      ids.push(this.currSnapshot.ids[snapIdx]!);
    }
    return ids;
  }

  public getCurrentRecords(): readonly BinaryEntityRecord[] {
    return this.currSnapshot?.records ?? [];
  }

  public isEntityVisible(entityId: number): boolean {
    const snapIdx = this.currSnapshot?.idToIndex.get(entityId);
    if (snapIdx === undefined || snapIdx >= this.totalCount) return false;
    const slot = this.snapshotIndexToVisibleSlot[snapIdx];
    return slot !== undefined && slot >= 0 && slot < this.activeCount;
  }

  /**
   * Build live Spatial Radar inputs using current interpolated surface coordinates.
   */
  public getRadarInputs(onlyVisible = false): DynamicRadarInput[] {
    if (!this.currSnapshot) return [];
    const out: DynamicRadarInput[] = [];
    const count = onlyVisible ? this.activeCount : this.currSnapshot.count;
    for (let idx = 0; idx < count; idx++) {
      const i = onlyVisible ? this.visibleSlotToSnapshotIndex[idx]! : idx;
      const rec = this.currSnapshot.records[i]!;
      const off = i * 3;
      const x = this.renderedPositions[off]!;
      const y = this.renderedPositions[off + 1]!;
      const z = this.renderedPositions[off + 2]!;
      let lat = rec.lat;
      let lon = rec.lon;
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && x * x + y * y + z * z > 1) {
        const geo = cartesianToLatLonAlt(x, y, z, EARTH_RADIUS_SCENE);
        lat = geo.lat;
        lon = geo.lon;
      }
      const label = this.entityLabels.get(rec.entityId);
      out.push({
        entityId: rec.entityId,
        lat,
        lon,
        alt: rec.alt,
        callsign: label?.callsign,
        name: label?.name,
      });
    }
    return out;
  }

  public getCapacity(): number {
    return this.capacity;
  }

  public getLastAlpha(): number {
    return this.lastAlpha;
  }

  public getEntityRecord(entityId: number): BinaryEntityRecord | undefined {
    const idx = this.currSnapshot?.idToIndex.get(entityId);
    if (idx === undefined) return undefined;
    return this.currSnapshot?.records[idx];
  }

  public getEntityMatrix(entityId: number, target = new THREE.Matrix4()): THREE.Matrix4 | null {
    const snapIdx = this.currSnapshot?.idToIndex.get(entityId);
    if (snapIdx === undefined || snapIdx >= this.totalCount) return null;
    const slot = this.snapshotIndexToVisibleSlot[snapIdx];
    if (slot === undefined || slot < 0 || slot >= this.activeCount) return null;
    this.mesh.getMatrixAt(slot, target);
    return target;
  }

  public getEntityPosition(entityId: number, target = new THREE.Vector3()): THREE.Vector3 | null {
    const snapIdx = this.currSnapshot?.idToIndex.get(entityId);
    if (snapIdx === undefined || snapIdx >= this.totalCount) return null;
    const off = snapIdx * 3;
    return target.set(
      this.renderedPositions[off]!,
      this.renderedPositions[off + 1]!,
      this.renderedPositions[off + 2]!,
    );
  }

  public getEntityForward(entityId: number, target = new THREE.Vector3()): THREE.Vector3 | null {
    const snapIdx = this.currSnapshot?.idToIndex.get(entityId);
    if (snapIdx === undefined || snapIdx >= this.totalCount) return null;
    const off = snapIdx * 3;
    const fx = this.renderedForwards[off]!;
    const fy = this.renderedForwards[off + 1]!;
    const fz = this.renderedForwards[off + 2]!;
    if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) return null;
    return target.set(fx, fy, fz);
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.group.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.prevSnapshot = null;
    this.currSnapshot = null;
    this.renderedPositions = new Float32Array(0);
    this.activeCount = 0;
  }
}
