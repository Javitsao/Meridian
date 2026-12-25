import { DEFAULT_BLOOM_CONFIG, type BloomConfig } from '@meridian/shared';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';

export interface DirectRendererLike {
  render(scene: THREE.Scene, camera: THREE.Camera): void;
}

export interface BloomPassLike {
  enabled: boolean;
  strength: number;
  radius: number;
  threshold: number;
  dispose(): void;
}

export interface PostProcessingPipelineLike {
  readonly bloomPass: BloomPassLike;
  render(deltaSec?: number): void;
  setSize(width: number, height: number): void;
  setPixelRatio(ratio: number): void;
  dispose(): void;
}

export interface PostProcessingOptions {
  renderer: DirectRendererLike;
  scene: THREE.Scene;
  camera: THREE.Camera;
  width: number;
  height: number;
  pixelRatio?: number;
  bloom?: Partial<BloomConfig>;
  /** Optional pipeline factory for deterministic unit tests without a WebGL2 context. */
  createPipeline?: (params: {
    renderer: DirectRendererLike;
    scene: THREE.Scene;
    camera: THREE.Camera;
    width: number;
    height: number;
    pixelRatio: number;
    bloom: BloomConfig;
  }) => PostProcessingPipelineLike | null;
}

function clampNonNegative(value: number | undefined, fallback: number, max?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const nonNeg = Math.max(0, value);
  return max !== undefined ? Math.min(max, nonNeg) : nonNeg;
}

function createDefaultThreePipeline(params: {
  renderer: DirectRendererLike;
  scene: THREE.Scene;
  camera: THREE.Camera;
  width: number;
  height: number;
  pixelRatio: number;
  bloom: BloomConfig;
}): PostProcessingPipelineLike | null {
  if (!(params.renderer instanceof THREE.WebGLRenderer)) {
    return null;
  }

  try {
    const safeWidth = Math.max(1, Math.floor(params.width));
    const safeHeight = Math.max(1, Math.floor(params.height));
    const safeDpr = Math.max(0.5, params.pixelRatio);

    const composer = new EffectComposer(params.renderer);
    composer.setPixelRatio(safeDpr);
    composer.setSize(safeWidth, safeHeight);

    const renderPass = new RenderPass(params.scene, params.camera);
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(safeWidth, safeHeight),
      params.bloom.strength,
      params.bloom.radius,
      params.bloom.threshold,
    );
    bloomPass.enabled = params.bloom.enabled;

    // CopyShader writes the composited HDR/linear buffer directly to screen without
    // double-gamma washing out our custom Earth/atmosphere/cloud ShaderMaterials.
    const copyPass = new ShaderPass(CopyShader);
    copyPass.renderToScreen = true;

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(copyPass);

    return {
      bloomPass,
      render: (deltaSec?: number) => composer.render(deltaSec),
      setSize: (w: number, h: number) => composer.setSize(Math.max(1, w), Math.max(1, h)),
      setPixelRatio: (ratio: number) => composer.setPixelRatio(Math.max(0.5, ratio)),
      dispose: () => {
        // EffectComposer.dispose() does not dispose individual passes in Three.js r171.
        bloomPass.dispose();
        copyPass.dispose();
        renderPass.dispose();
        composer.dispose();
      },
    };
  } catch {
    // Gracefully degrade to direct rendering on constrained or software WebGL contexts.
    return null;
  }
}

/**
 * Pure Three.js post-processing pipeline providing configurable selective luminance Bloom
 * (for night city lights, orbit tracks, cables, satellites, and atmosphere rim) with
 * zero-overhead direct-render bypass when Bloom is disabled.
 */
export class PostProcessing {
  private readonly renderer: DirectRendererLike;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly pipeline: PostProcessingPipelineLike | null;

  private bloomConfig: BloomConfig;
  private width: number;
  private height: number;
  private pixelRatio: number;
  private disposed = false;

  constructor(options: PostProcessingOptions) {
    this.renderer = options.renderer;
    this.scene = options.scene;
    this.camera = options.camera;
    this.width = Math.max(1, Math.floor(options.width));
    this.height = Math.max(1, Math.floor(options.height));
    this.pixelRatio = clampNonNegative(options.pixelRatio, 1, 4) || 1;

    this.bloomConfig = {
      enabled: options.bloom?.enabled ?? DEFAULT_BLOOM_CONFIG.enabled,
      strength: clampNonNegative(options.bloom?.strength, DEFAULT_BLOOM_CONFIG.strength, 3),
      radius: clampNonNegative(options.bloom?.radius, DEFAULT_BLOOM_CONFIG.radius, 2),
      threshold: clampNonNegative(options.bloom?.threshold, DEFAULT_BLOOM_CONFIG.threshold, 2),
    };

    const factory = options.createPipeline ?? createDefaultThreePipeline;
    this.pipeline = factory({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      width: this.width,
      height: this.height,
      pixelRatio: this.pixelRatio,
      bloom: { ...this.bloomConfig },
    });

    this.syncBloomPass();
  }

  private syncBloomPass(): void {
    if (!this.pipeline) return;
    this.pipeline.bloomPass.enabled = this.bloomConfig.enabled;
    this.pipeline.bloomPass.strength = this.bloomConfig.strength;
    this.pipeline.bloomPass.radius = this.bloomConfig.radius;
    this.pipeline.bloomPass.threshold = this.bloomConfig.threshold;
  }

  public configureBloom(partial: Partial<BloomConfig>): BloomConfig {
    if (this.disposed) return { ...this.bloomConfig };

    this.bloomConfig = {
      enabled: partial.enabled ?? this.bloomConfig.enabled,
      strength: clampNonNegative(partial.strength, this.bloomConfig.strength, 3),
      radius: clampNonNegative(partial.radius, this.bloomConfig.radius, 2),
      threshold: clampNonNegative(partial.threshold, this.bloomConfig.threshold, 2),
    };
    this.syncBloomPass();
    return { ...this.bloomConfig };
  }

  public setBloomEnabled(enabled: boolean): void {
    if (this.disposed || this.bloomConfig.enabled === enabled) return;
    this.bloomConfig = { ...this.bloomConfig, enabled };
    this.syncBloomPass();
  }

  public isBloomEnabled(): boolean {
    return this.bloomConfig.enabled;
  }

  public getBloomConfig(): BloomConfig {
    return { ...this.bloomConfig };
  }

  public hasComposerPipeline(): boolean {
    return this.pipeline !== null;
  }

  /** True when the current render path actively executes the EffectComposer Bloom pass. */
  public isUsingComposer(): boolean {
    return !this.disposed && this.pipeline !== null && this.bloomConfig.enabled;
  }

  public setSize(width: number, height: number): void {
    if (this.disposed) return;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.pipeline?.setSize(this.width, this.height);
  }

  public setPixelRatio(ratio: number): void {
    if (this.disposed) return;
    this.pixelRatio = clampNonNegative(ratio, 1, 4) || 1;
    this.pipeline?.setPixelRatio(this.pixelRatio);
  }

  public getPixelRatio(): number {
    return this.pixelRatio;
  }

  public render(deltaSec?: number): void {
    if (this.disposed) return;

    if (this.pipeline && this.bloomConfig.enabled) {
      this.pipeline.render(deltaSec);
    } else {
      // Bypass offscreen render targets completely when Bloom is disabled.
      this.renderer.render(this.scene, this.camera);
    }
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pipeline?.dispose();
  }
}
