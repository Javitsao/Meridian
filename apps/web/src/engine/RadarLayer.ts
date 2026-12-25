import {
  DEFAULT_RADAR_RADIUS_KM,
  EARTH_RADIUS_RADAR,
  latLonRadiusToCartesian,
} from '@meridian/shared';
import * as THREE from 'three';
import { buildGeodesicCirclePoints } from '../utils/spatialRadar';

export interface ActiveRadarScan {
  centerLat: number;
  centerLon: number;
  radiusKm: number;
}

const DEFAULT_SWEEP_PERIOD_MS = 2_200;
const RING_SEGMENTS = 128;
const RETICLE_FLOATS = 12;

/**
 * Pure Three.js RadarLayer rendering a geodesic surface scan ring (`radius = 500 km`),
 * animated expanding pulse wave, and center reticle above the Earth sphere.
 * Reuses pre-allocated DynamicDrawUsage BufferAttributes in-place to guarantee zero GPU VBO leaks.
 */
export class RadarLayer {
  public readonly group: THREE.Group;
  public readonly outerRing: THREE.LineLoop<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  public readonly pulseRing: THREE.LineLoop<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  public readonly reticle: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;

  private readonly outerPositions = new Float32Array(RING_SEGMENTS * 3);
  private readonly pulsePositions = new Float32Array(RING_SEGMENTS * 3);
  private readonly reticlePositions = new Float32Array(RETICLE_FLOATS);

  private readonly outerPosAttr: THREE.BufferAttribute;
  private readonly pulsePosAttr: THREE.BufferAttribute;
  private readonly reticlePosAttr: THREE.BufferAttribute;

  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpRef = new THREE.Vector3();
  private readonly tmpEast = new THREE.Vector3();
  private readonly tmpNorth = new THREE.Vector3();
  private readonly tmpCenter = new THREE.Vector3();

  private activeScan: ActiveRadarScan | null = null;
  private sweepPhase = 0;
  private disposed = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'meridian-radar-group';
    this.group.visible = false;

    this.outerPosAttr = new THREE.BufferAttribute(this.outerPositions, 3);
    this.outerPosAttr.setUsage(THREE.DynamicDrawUsage);
    const outerGeo = new THREE.BufferGeometry();
    outerGeo.setAttribute('position', this.outerPosAttr);
    const outerMat = new THREE.LineBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.outerRing = new THREE.LineLoop(outerGeo, outerMat);
    this.outerRing.name = 'meridian-radar-outer-ring';
    this.outerRing.frustumCulled = false;
    this.group.add(this.outerRing);

    this.pulsePosAttr = new THREE.BufferAttribute(this.pulsePositions, 3);
    this.pulsePosAttr.setUsage(THREE.DynamicDrawUsage);
    const pulseGeo = new THREE.BufferGeometry();
    pulseGeo.setAttribute('position', this.pulsePosAttr);
    const pulseMat = new THREE.LineBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    });
    this.pulseRing = new THREE.LineLoop(pulseGeo, pulseMat);
    this.pulseRing.name = 'meridian-radar-pulse-ring';
    this.pulseRing.frustumCulled = false;
    this.group.add(this.pulseRing);

    this.reticlePosAttr = new THREE.BufferAttribute(this.reticlePositions, 3);
    this.reticlePosAttr.setUsage(THREE.DynamicDrawUsage);
    const reticleGeo = new THREE.BufferGeometry();
    reticleGeo.setAttribute('position', this.reticlePosAttr);
    const reticleMat = new THREE.LineBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.reticle = new THREE.LineSegments(reticleGeo, reticleMat);
    this.reticle.name = 'meridian-radar-reticle';
    this.reticle.frustumCulled = false;
    this.group.add(this.reticle);
  }

  public setScan(
    centerLat: number,
    centerLon: number,
    radiusKm: number = DEFAULT_RADAR_RADIUS_KM,
  ): void {
    if (this.disposed) return;

    this.activeScan = { centerLat, centerLon, radiusKm };
    this.sweepPhase = 0;

    buildGeodesicCirclePoints(
      centerLat,
      centerLon,
      radiusKm,
      RING_SEGMENTS,
      EARTH_RADIUS_RADAR,
      this.outerPositions,
    );
    this.outerPosAttr.needsUpdate = true;
    this.outerRing.geometry.computeBoundingSphere();

    this.updatePulseGeometry();
    this.updateReticleGeometry(centerLat, centerLon);
    this.group.visible = true;
  }

  private updatePulseGeometry(): void {
    if (!this.activeScan) return;
    const pulseRadiusKm = Math.max(10, this.activeScan.radiusKm * (0.08 + 0.92 * this.sweepPhase));
    buildGeodesicCirclePoints(
      this.activeScan.centerLat,
      this.activeScan.centerLon,
      pulseRadiusKm,
      RING_SEGMENTS,
      EARTH_RADIUS_RADAR + 0.01,
      this.pulsePositions,
    );
    this.pulsePosAttr.needsUpdate = true;
    this.pulseRing.material.opacity = Math.max(0.05, 0.78 * (1 - this.sweepPhase));
  }

  private updateReticleGeometry(centerLat: number, centerLon: number): void {
    const center = latLonRadiusToCartesian(centerLat, centerLon, EARTH_RADIUS_RADAR + 0.02);
    this.tmpCenter.set(center.x, center.y, center.z);
    this.tmpNormal.copy(this.tmpCenter).normalize();
    if (Math.abs(this.tmpNormal.y) < 0.9) {
      this.tmpRef.set(0, 1, 0);
    } else {
      this.tmpRef.set(1, 0, 0);
    }
    this.tmpEast.crossVectors(this.tmpRef, this.tmpNormal).normalize();
    this.tmpNorth.crossVectors(this.tmpNormal, this.tmpEast).normalize();
    const arm = 1.1;

    const r = this.reticlePositions;
    r[0] = this.tmpCenter.x - this.tmpEast.x * arm;
    r[1] = this.tmpCenter.y - this.tmpEast.y * arm;
    r[2] = this.tmpCenter.z - this.tmpEast.z * arm;
    r[3] = this.tmpCenter.x + this.tmpEast.x * arm;
    r[4] = this.tmpCenter.y + this.tmpEast.y * arm;
    r[5] = this.tmpCenter.z + this.tmpEast.z * arm;
    r[6] = this.tmpCenter.x - this.tmpNorth.x * arm;
    r[7] = this.tmpCenter.y - this.tmpNorth.y * arm;
    r[8] = this.tmpCenter.z - this.tmpNorth.z * arm;
    r[9] = this.tmpCenter.x + this.tmpNorth.x * arm;
    r[10] = this.tmpCenter.y + this.tmpNorth.y * arm;
    r[11] = this.tmpCenter.z + this.tmpNorth.z * arm;
    this.reticlePosAttr.needsUpdate = true;
  }

  public update(deltaRealMs: number): void {
    if (this.disposed || !this.activeScan) return;
    const safeDelta = Number.isFinite(deltaRealMs) && deltaRealMs > 0 ? deltaRealMs : 0;
    if (safeDelta <= 0) return;

    this.sweepPhase = (this.sweepPhase + safeDelta / DEFAULT_SWEEP_PERIOD_MS) % 1;
    this.updatePulseGeometry();
  }

  public clearScan(): void {
    this.activeScan = null;
    this.group.visible = false;
  }

  public isActive(): boolean {
    return this.activeScan !== null && this.group.visible;
  }

  public getScanConfig(): ActiveRadarScan | null {
    return this.activeScan ? { ...this.activeScan } : null;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.group.remove(this.outerRing);
    this.outerRing.geometry.dispose();
    this.outerRing.material.dispose();

    this.group.remove(this.pulseRing);
    this.pulseRing.geometry.dispose();
    this.pulseRing.material.dispose();

    this.group.remove(this.reticle);
    this.reticle.geometry.dispose();
    this.reticle.material.dispose();

    this.activeScan = null;
  }
}
