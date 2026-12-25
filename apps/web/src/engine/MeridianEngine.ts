import { EARTH_RADIUS_SCENE } from '@meridian/shared';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export interface RendererLike {
  domElement: HTMLCanvasElement;
  setPixelRatio(ratio: number): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  render(scene: THREE.Scene, camera: THREE.Camera): void;
  dispose(): void;
}

export interface ControlsLike {
  enableDamping: boolean;
  dampingFactor: number;
  minDistance: number;
  maxDistance: number;
  update(): void;
  dispose(): void;
}

export interface MeridianEngineOptions {
  container: HTMLElement;
  onFpsSample?: (fps: number) => void;
  onFrameDelta?: (deltaMs: number) => void;
  createRenderer?: () => RendererLike;
  createControls?: (camera: THREE.PerspectiveCamera, domElement: HTMLElement) => ControlsLike;
}

export const DEFAULT_CAMERA_NEAR = 0.5;
export const DEFAULT_CAMERA_FAR = 5000;
export const DEFAULT_CAMERA_DISTANCE = EARTH_RADIUS_SCENE * 3;

export class MeridianEngine {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: RendererLike;
  public readonly controls: ControlsLike;

  private readonly container: HTMLElement;
  private readonly referenceGlobe: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly onFpsSample?: (fps: number) => void;
  private readonly onFrameDelta?: (deltaMs: number) => void;

  private rafId: number | null = null;
  private lastFrameTimeMs = 0;
  private fpsFrames = 0;
  private fpsWindowStartMs = 0;
  private disposed = false;

  private readonly handleResize = (): void => {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.stop();
  };

  private readonly handleContextRestored = (): void => {
    if (!this.disposed) {
      this.start();
    }
  };

  constructor(options: MeridianEngineOptions) {
    this.container = options.container;
    this.onFpsSample = options.onFpsSample;
    this.onFrameDelta = options.onFrameDelta;

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#020617');

    this.camera = new THREE.PerspectiveCamera(
      45,
      width / height,
      DEFAULT_CAMERA_NEAR,
      DEFAULT_CAMERA_FAR,
    );
    this.camera.position.set(0, 0, DEFAULT_CAMERA_DISTANCE);

    this.renderer =
      options.createRenderer?.() ??
      new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
      });

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.container.appendChild(this.renderer.domElement);

    this.controls =
      options.createControls?.(this.camera, this.renderer.domElement) ??
      new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = EARTH_RADIUS_SCENE * 1.15;
    this.controls.maxDistance = EARTH_RADIUS_SCENE * 8;

    // Phase 0 placeholder reference sphere (replaced by Earth.ts shaders in Phase 1).
    const globeGeo = new THREE.SphereGeometry(EARTH_RADIUS_SCENE, 48, 32);
    const globeMat = new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      wireframe: true,
      transparent: true,
      opacity: 0.25,
    });
    this.referenceGlobe = new THREE.Mesh(globeGeo, globeMat);
    this.referenceGlobe.name = 'meridian-reference-globe';
    this.scene.add(this.referenceGlobe);

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.handleResize);
    }
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  public start(): void {
    if (this.disposed || this.rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') return;

    this.lastFrameTimeMs = performance.now();
    this.fpsWindowStartMs = this.lastFrameTimeMs;
    this.fpsFrames = 0;

    const tick = (nowMs: number): void => {
      if (this.disposed) return;

      const deltaMs = Math.max(0, nowMs - this.lastFrameTimeMs);
      this.lastFrameTimeMs = nowMs;

      this.onFrameDelta?.(deltaMs);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);

      this.fpsFrames += 1;
      const elapsedMs = nowMs - this.fpsWindowStartMs;
      if (elapsedMs >= 500) {
        const fps = Math.round((this.fpsFrames * 1000) / elapsedMs);
        this.onFpsSample?.(fps);
        this.fpsFrames = 0;
        this.fpsWindowStartMs = nowMs;
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public stop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();

    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleResize);
    }
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener(
      'webglcontextrestored',
      this.handleContextRestored,
    );

    this.controls.dispose();
    this.referenceGlobe.geometry.dispose();
    this.referenceGlobe.material.dispose();
    this.scene.remove(this.referenceGlobe);
    this.renderer.dispose();

    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
