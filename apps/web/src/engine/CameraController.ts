import { EARTH_RADIUS_SCENE, MIN_CAMERA_DISTANCE, type LockedTarget } from '@meridian/shared';
import * as THREE from 'three';

export type { LockedTarget };

export interface ControlsLike {
  enabled?: boolean;
  target?: THREE.Vector3;
  enableDamping: boolean;
  dampingFactor: number;
  minDistance: number;
  maxDistance: number;
  rotateSpeed?: number;
  zoomSpeed?: number;
  enablePan?: boolean;
  update(): void;
  dispose(): void;
}

export interface CameraFollowOffsets {
  back: number;
  up: number;
}

export interface CameraControllerOptions {
  positionSmoothing?: number;
  lookSmoothing?: number;
  upSmoothing?: number;
  minSurfaceClearance?: number;
  offsets?: Partial<Record<LockedTarget['kind'], CameraFollowOffsets>>;
}

const DEFAULT_POSITION_SMOOTHING = 5.5;
const DEFAULT_LOOK_SMOOTHING = 8.5;
const DEFAULT_UP_SMOOTHING = 6.0;
const DEFAULT_MIN_CLEARANCE = 5.0;
const SWOOP_SLERP_ANGLE_RAD = 0.25;
export const MIN_SURFACE_ROTATE_SPEED = 0.0002;
export const MAX_SURFACE_ROTATE_SPEED = 0.75;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const FALLBACK_AXIS = new THREE.Vector3(1, 0, 0);

/**
 * Compute the OrbitControls `rotateSpeed` so dragging the pointer translates the
 * Earth surface directly beneath the camera 1:1 with cursor movement at any zoom level:
 *   rotateSpeed(d) = ((d - R) * fovRad) / (2 * PI * R)
 */
export function computeSurfaceTrackedRotateSpeed(
  cameraDistance: number,
  fovDeg: number,
  earthRadius = EARTH_RADIUS_SCENE,
): number {
  if (!Number.isFinite(cameraDistance) || !Number.isFinite(fovDeg) || earthRadius <= 0) {
    return 0.25;
  }
  const altitude = Math.max(0.2, cameraDistance - earthRadius);
  const fovRad = THREE.MathUtils.degToRad(Math.max(10, Math.min(120, fovDeg)));
  const exact = (altitude * fovRad) / (Math.PI * 2 * earthRadius);
  return Math.max(MIN_SURFACE_ROTATE_SPEED, Math.min(MAX_SURFACE_ROTATE_SPEED, exact));
}

/**
 * Smoothly moderate OrbitControls zoom speed near the Earth surface so ultra-close
 * zooming down to ~14 km altitude feels silky and controllable.
 */
export function computeSurfaceTrackedZoomSpeed(
  cameraDistance: number,
  earthRadius = EARTH_RADIUS_SCENE,
): number {
  if (!Number.isFinite(cameraDistance) || earthRadius <= 0) return 0.75;
  const altitude = Math.max(0.12, cameraDistance - earthRadius);
  if (altitude >= 40) return 0.85;
  return Math.max(0.22, 0.22 + (altitude / 40) * 0.63);
}

const DEFAULT_OFFSETS: Record<LockedTarget['kind'], CameraFollowOffsets> = {
  satellite: { back: 20, up: 11 },
  flights: { back: 14, up: 9 },
  ships: { back: 13, up: 8.5 },
};

function isFiniteVector3(v: THREE.Vector3 | null | undefined): v is THREE.Vector3 {
  return (
    v !== null &&
    v !== undefined &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  );
}

/**
 * Pure Three.js CameraController coordinating free OrbitControls and smooth,
 * polar-safe third-person Lock-On target tracking without gimbal lock or NaN.
 */
export class CameraController {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly controls: ControlsLike;

  private readonly positionSmoothing: number;
  private readonly lookSmoothing: number;
  private readonly upSmoothing: number;
  private readonly minSafeRadius: number;
  private readonly offsets: Record<LockedTarget['kind'], CameraFollowOffsets>;

  private lockedTarget: LockedTarget | null = null;
  private prevTargetPos = new THREE.Vector3();
  private hasPrevTargetPos = false;
  private lastForward = new THREE.Vector3(0, 0, 1);
  private hasLastForward = false;
  private currentLookAt = new THREE.Vector3(0, 0, 0);
  private currentUp = new THREE.Vector3(0, 1, 0);
  private disposed = false;

  // Scratch vectors reused each frame to avoid per-frame allocations
  private readonly tmpRadialUp = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpDesiredPos = new THREE.Vector3();
  private readonly tmpCamDir = new THREE.Vector3();
  private readonly tmpDesiredDir = new THREE.Vector3();
  private readonly tmpSlerpDir = new THREE.Vector3();
  private readonly tmpOrth = new THREE.Vector3();
  private readonly tmpLookDir = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();

  constructor(
    camera: THREE.PerspectiveCamera,
    controls: ControlsLike,
    options: CameraControllerOptions = {},
  ) {
    this.camera = camera;
    this.controls = controls;
    this.positionSmoothing = Math.max(0.5, options.positionSmoothing ?? DEFAULT_POSITION_SMOOTHING);
    this.lookSmoothing = Math.max(0.5, options.lookSmoothing ?? DEFAULT_LOOK_SMOOTHING);
    this.upSmoothing = Math.max(0.5, options.upSmoothing ?? DEFAULT_UP_SMOOTHING);
    this.minSafeRadius = EARTH_RADIUS_SCENE + Math.max(2, options.minSurfaceClearance ?? DEFAULT_MIN_CLEARANCE);
    this.offsets = {
      satellite: options.offsets?.satellite ?? DEFAULT_OFFSETS.satellite,
      flights: options.offsets?.flights ?? DEFAULT_OFFSETS.flights,
      ships: options.offsets?.ships ?? DEFAULT_OFFSETS.ships,
    };
    this.syncSurfaceTrackedRotateSpeed();
  }

  private syncSurfaceTrackedRotateSpeed(): void {
    const distance = this.camera.position.length();
    if (Number.isFinite(distance) && distance > 0) {
      this.controls.rotateSpeed = computeSurfaceTrackedRotateSpeed(distance, this.camera.fov);
      this.controls.zoomSpeed = computeSurfaceTrackedZoomSpeed(distance);
      // Dynamically tighten near plane when diving close to surface (stays >= 0.1 per SPEC)
      const desiredNear = Math.max(0.1, Math.min(0.5, (distance - EARTH_RADIUS_SCENE) * 0.2));
      if (Math.abs(this.camera.near - desiredNear) > 0.02) {
        this.camera.near = desiredNear;
        this.camera.updateProjectionMatrix();
      }
    }
  }

  public isLocked(): boolean {
    return this.lockedTarget !== null;
  }

  public getLockedTarget(): LockedTarget | null {
    return this.lockedTarget;
  }

  /**
   * Enter smooth third-person Lock-On camera tracking for the specified target.
   * Disables OrbitControls until unlocked.
   */
  public lock(target: LockedTarget): void {
    if (this.disposed) return;

    const sameTarget =
      this.lockedTarget !== null &&
      this.lockedTarget.kind === target.kind &&
      ((target.kind === 'satellite' &&
        this.lockedTarget.kind === 'satellite' &&
        this.lockedTarget.noradId === target.noradId) ||
        (target.kind !== 'satellite' &&
          this.lockedTarget.kind !== 'satellite' &&
          this.lockedTarget.entityId === target.entityId));

    if (!sameTarget) {
      this.hasPrevTargetPos = false;
      this.hasLastForward = false;
      if (this.controls.target && isFiniteVector3(this.controls.target)) {
        this.currentLookAt.copy(this.controls.target);
      } else {
        this.currentLookAt.set(0, 0, 0);
      }
      this.currentUp.copy(this.camera.up);
      if (this.currentUp.lengthSq() < 1e-6) {
        this.currentUp.copy(WORLD_UP);
      } else {
        this.currentUp.normalize();
      }
    }

    this.lockedTarget = target;
    this.controls.enabled = false;
  }

  /**
   * Release Lock-On tracking and cleanly restore free OrbitControls centered on Earth.
   */
  public unlock(): void {
    if (this.disposed) return;

    const wasLocked = this.lockedTarget !== null;
    this.lockedTarget = null;
    this.hasPrevTargetPos = false;
    this.hasLastForward = false;

    this.camera.up.copy(WORLD_UP);
    this.currentUp.copy(WORLD_UP);
    this.currentLookAt.set(0, 0, 0);

    // Avoid OrbitControls polar singularity if camera unlocked directly above exact North/South Pole
    const horiz = Math.hypot(this.camera.position.x, this.camera.position.z);
    if (horiz < 1e-3) {
      this.camera.position.z += 0.05;
    }

    // Ensure unlocked camera distance respects OrbitControls min/max bounds
    const currentLen = this.camera.position.length();
    const minD = this.controls.minDistance > 0 ? this.controls.minDistance : MIN_CAMERA_DISTANCE;
    const maxD = this.controls.maxDistance > minD ? this.controls.maxDistance : EARTH_RADIUS_SCENE * 8;
    if (!Number.isFinite(currentLen) || currentLen < 1) {
      this.camera.position.set(125, 105, 252).setLength(EARTH_RADIUS_SCENE * 3);
    } else if (currentLen < minD) {
      this.camera.position.setLength(minD);
    } else if (currentLen > maxD) {
      this.camera.position.setLength(maxD);
    }

    if (this.controls.target) {
      this.controls.target.set(0, 0, 0);
    }
    this.controls.enabled = true;
    this.syncSurfaceTrackedRotateSpeed();
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();

    if (wasLocked) {
      this.controls.update();
    }
  }

  /**
   * One-shot orientation toward a target's hemisphere while staying in free OrbitControls mode.
   */
  public focusOnPosition(worldPos: THREE.Vector3, targetDistance?: number): void {
    if (this.disposed || !isFiniteVector3(worldPos) || worldPos.lengthSq() < 1) return;

    const minD = this.controls.minDistance > 0 ? this.controls.minDistance : MIN_CAMERA_DISTANCE;
    const fallbackDist = Math.max(
      minD,
      Math.min(EARTH_RADIUS_SCENE * 4.5, this.camera.position.length() || EARTH_RADIUS_SCENE * 3),
    );
    const currentDist =
      targetDistance !== undefined && Number.isFinite(targetDistance)
        ? Math.max(minD, Math.min(EARTH_RADIUS_SCENE * 4.5, targetDistance))
        : fallbackDist;
    this.camera.position.copy(worldPos).normalize().multiplyScalar(currentDist);
    if (Math.hypot(this.camera.position.x, this.camera.position.z) < 1e-3) {
      this.camera.position.z += 0.05;
    }
    this.camera.up.copy(WORLD_UP);
    if (this.controls.target) {
      this.controls.target.set(0, 0, 0);
    }
    this.syncSurfaceTrackedRotateSpeed();
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    this.controls.update();
  }

  /**
   * Keyboard-accessible spherical orbit rotation around Earth (ignored while locked).
   */
  public nudgeOrbit(deltaAzimuthRad: number, deltaPolarRad: number): void {
    if (this.disposed || this.lockedTarget !== null) return;
    const spherical = new THREE.Spherical().setFromVector3(this.camera.position);
    spherical.theta += deltaAzimuthRad;
    spherical.phi = Math.max(0.08, Math.min(Math.PI - 0.08, spherical.phi + deltaPolarRad));
    this.camera.position.setFromSpherical(spherical);
    this.camera.up.copy(WORLD_UP);
    if (this.controls.target) {
      this.controls.target.set(0, 0, 0);
    }
    this.syncSurfaceTrackedRotateSpeed();
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    this.controls.update();
  }

  /**
   * Keyboard-accessible altitude-proportional camera zoom within OrbitControls min/max bounds.
   * Scales altitude above Earth surface `(d - R)` so +/- zooms smoothly through every tile level
   * instead of slamming into `minDistance` from regional altitude.
   */
  public nudgeZoom(scaleFactor: number): void {
    if (this.disposed || this.lockedTarget !== null || !Number.isFinite(scaleFactor) || scaleFactor <= 0) {
      return;
    }
    const minD = this.controls.minDistance > 0 ? this.controls.minDistance : MIN_CAMERA_DISTANCE;
    const maxD = this.controls.maxDistance > minD ? this.controls.maxDistance : EARTH_RADIUS_SCENE * 8;
    const currentDist = this.camera.position.length();
    if (currentDist > 1e-6) {
      const currentAlt = Math.max(0.05, currentDist - EARTH_RADIUS_SCENE);
      const nextDist = Math.max(minD, Math.min(maxD, EARTH_RADIUS_SCENE + currentAlt * scaleFactor));
      this.camera.position.setLength(nextDist);
    }
    this.syncSurfaceTrackedRotateSpeed();
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    this.controls.update();
  }

  /**
   * Compute desired third-person chase position for a locked target.
   * Exposed for deterministic convergence testing.
   */
  public computeDesiredFollowPosition(
    targetPos: THREE.Vector3,
    forwardTangent: THREE.Vector3,
    kind: LockedTarget['kind'],
    out = new THREE.Vector3(),
  ): THREE.Vector3 {
    const offset = this.offsets[kind];
    const radialUp = this.tmpRadialUp.copy(targetPos).normalize();
    out
      .copy(targetPos)
      .addScaledVector(forwardTangent, -offset.back)
      .addScaledVector(radialUp, offset.up);

    const r = out.length();
    if (r < this.minSafeRadius) {
      out.normalize().multiplyScalar(this.minSafeRadius);
    }
    return out;
  }

  /**
   * Advance one camera frame.
   * When unlocked: updates free OrbitControls.
   * When locked: smoothly tracks `targetPos` with polar-safe parallel-transport frame.
   */
  public update(
    deltaRealMs: number,
    targetPos?: THREE.Vector3 | null,
    forwardHint?: THREE.Vector3 | null,
  ): void {
    if (this.disposed) return;

    if (!this.lockedTarget) {
      this.syncSurfaceTrackedRotateSpeed();
      this.controls.update();
      return;
    }

    if (!isFiniteVector3(targetPos) || targetPos.lengthSq() < 1) {
      // Target temporarily unavailable: keep current camera orientation safely without NaN
      return;
    }

    const dtSec =
      Number.isFinite(deltaRealMs) && deltaRealMs > 0 ? Math.min(0.25, deltaRealMs / 1000) : 0;

    // 1. Outward radial normal at target (always well-defined everywhere on the sphere, including poles)
    const radialUp = this.tmpRadialUp.copy(targetPos).normalize();

    // 2. Determine tangent forward vector via hint -> motion delta -> parallel transport -> polar fallback
    const resolvedForward = this.resolveTangentForward(targetPos, radialUp, forwardHint);

    // 3. Compute desired chase camera position
    const desiredPos = this.computeDesiredFollowPosition(
      targetPos,
      resolvedForward,
      this.lockedTarget.kind,
      this.tmpDesiredPos,
    );

    // 4. Smoothly interpolate camera position (spherical-safe swoop if far around globe)
    const posAlpha = dtSec > 0 ? 1 - Math.exp(-this.positionSmoothing * dtSec) : 0;
    const lookAlpha = dtSec > 0 ? 1 - Math.exp(-this.lookSmoothing * dtSec) : 0;
    const upAlpha = dtSec > 0 ? 1 - Math.exp(-this.upSmoothing * dtSec) : 0;

    if (posAlpha > 0) {
      const camRadius = this.camera.position.length();
      const desiredRadius = desiredPos.length();
      if (camRadius > 1 && desiredRadius > 1) {
        this.tmpCamDir.copy(this.camera.position).divideScalar(camRadius);
        this.tmpDesiredDir.copy(desiredPos).divideScalar(desiredRadius);
        const dot = Math.max(-1, Math.min(1, this.tmpCamDir.dot(this.tmpDesiredDir)));
        const angle = Math.acos(dot);

        if (angle > SWOOP_SLERP_ANGLE_RAD) {
          this.slerpUnitDirections(this.tmpCamDir, this.tmpDesiredDir, dot, posAlpha, this.tmpSlerpDir);
          const nextRadius = Math.max(
            this.minSafeRadius,
            camRadius + (desiredRadius - camRadius) * posAlpha,
          );
          this.camera.position.copy(this.tmpSlerpDir).multiplyScalar(nextRadius);
        } else {
          this.camera.position.lerp(desiredPos, posAlpha);
          const nextRadius = this.camera.position.length();
          if (nextRadius < this.minSafeRadius && nextRadius > 1e-6) {
            this.camera.position.multiplyScalar(this.minSafeRadius / nextRadius);
          }
        }
      } else {
        this.camera.position.copy(desiredPos);
      }
    }

    // 5. Smoothly interpolate look target & local zenith camera.up (immune to polar gimbal lock)
    if (lookAlpha > 0) {
      this.currentLookAt.lerp(targetPos, lookAlpha);
    } else if (!this.hasPrevTargetPos) {
      this.currentLookAt.copy(targetPos);
    }

    if (upAlpha > 0) {
      const upDot = this.currentUp.dot(radialUp);
      if (upDot < -0.995) {
        // Antipodal up vectors: step via tangent forward to avoid zero-length lerp cancelation
        this.currentUp.addScaledVector(resolvedForward, upAlpha).normalize();
      } else {
        this.currentUp.lerp(radialUp, upAlpha).normalize();
      }
    }

    // Final collinearity guard so camera.lookAt never encounters parallel look & up vectors
    this.tmpLookDir.copy(this.currentLookAt).sub(this.camera.position);
    if (this.tmpLookDir.lengthSq() > 1e-8) {
      this.tmpLookDir.normalize();
      if (Math.abs(this.tmpLookDir.dot(this.currentUp)) > 0.998) {
        this.tmpRight.crossVectors(this.tmpLookDir, resolvedForward);
        if (this.tmpRight.lengthSq() < 1e-8) {
          this.tmpRight.crossVectors(this.tmpLookDir, FALLBACK_AXIS);
        }
        if (this.tmpRight.lengthSq() < 1e-8) {
          this.tmpRight.crossVectors(this.tmpLookDir, WORLD_UP);
        }
        this.tmpRight.normalize();
        this.currentUp.crossVectors(this.tmpRight, this.tmpLookDir).normalize();
      }
    }

    this.camera.up.copy(this.currentUp);
    this.camera.lookAt(this.currentLookAt);
    this.camera.updateMatrixWorld();

    this.prevTargetPos.copy(targetPos);
    this.hasPrevTargetPos = true;
    this.lastForward.copy(resolvedForward);
    this.hasLastForward = true;
  }

  private resolveTangentForward(
    targetPos: THREE.Vector3,
    radialUp: THREE.Vector3,
    forwardHint?: THREE.Vector3 | null,
  ): THREE.Vector3 {
    // 1. Explicit forward tangent hint (e.g., entity velocity/heading vector)
    if (isFiniteVector3(forwardHint) && forwardHint.lengthSq() > 1e-8) {
      this.tmpForward.copy(forwardHint).addScaledVector(radialUp, -forwardHint.dot(radialUp));
      if (this.tmpForward.lengthSq() > 1e-8) {
        return this.tmpForward.normalize();
      }
    }

    // 2. Motion delta from previous frame projected onto local tangent plane
    if (this.hasPrevTargetPos) {
      this.tmpForward.copy(targetPos).sub(this.prevTargetPos);
      this.tmpForward.addScaledVector(radialUp, -this.tmpForward.dot(radialUp));
      if (this.tmpForward.lengthSq() > 1e-7) {
        this.tmpForward.normalize();
        if (this.hasLastForward) {
          // Parallel-transport previous forward and gently damp sudden heading noise
          this.tmpOrth.copy(this.lastForward).addScaledVector(radialUp, -this.lastForward.dot(radialUp));
          if (this.tmpOrth.lengthSq() > 1e-8) {
            this.tmpOrth.normalize();
            if (this.tmpOrth.dot(this.tmpForward) > -0.5) {
              this.tmpForward.lerp(this.tmpOrth, 0.35).normalize();
            }
          }
        }
        return this.tmpForward;
      }
    }

    // 3. Parallel transport previous tangent forward onto new radial tangent plane
    if (this.hasLastForward) {
      this.tmpForward.copy(this.lastForward).addScaledVector(radialUp, -this.lastForward.dot(radialUp));
      if (this.tmpForward.lengthSq() > 1e-8) {
        return this.tmpForward.normalize();
      }
    }

    // 4. Deterministic polar-safe orthogonal fallback when stationary on first frame
    const refAxis = Math.abs(radialUp.dot(WORLD_UP)) < 0.9 ? WORLD_UP : FALLBACK_AXIS;
    this.tmpForward.crossVectors(refAxis, radialUp).normalize();
    return this.tmpForward;
  }

  private slerpUnitDirections(
    a: THREE.Vector3,
    b: THREE.Vector3,
    dot: number,
    t: number,
    out: THREE.Vector3,
  ): THREE.Vector3 {
    if (dot > 0.999995) {
      return out.copy(a).lerp(b, t).normalize();
    }
    if (dot < -0.999995) {
      const refAxis = Math.abs(a.dot(WORLD_UP)) < 0.9 ? WORLD_UP : FALLBACK_AXIS;
      this.tmpOrth.crossVectors(refAxis, a).normalize();
      const theta = Math.PI * t;
      return out
        .copy(a)
        .multiplyScalar(Math.cos(theta))
        .addScaledVector(this.tmpOrth, Math.sin(theta))
        .normalize();
    }
    const omega = Math.acos(dot);
    const sinOmega = Math.sin(omega);
    const wA = Math.sin((1 - t) * omega) / sinOmega;
    const wB = Math.sin(t * omega) / sinOmega;
    return out
      .set(a.x * wA + b.x * wB, a.y * wA + b.y * wB, a.z * wA + b.z * wB)
      .normalize();
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lockedTarget = null;
    this.controls.dispose();
  }
}
