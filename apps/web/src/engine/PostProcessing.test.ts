import {
  AUTO_DEGRADE_FPS_THRESHOLD,
  AUTO_DEGRADE_WINDOW_MS,
  DEFAULT_BLOOM_CONFIG,
  DEGRADED_MAX_DPR,
  QUALITY_PROFILES,
} from '@meridian/shared';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  PerformanceMonitor,
  detectRecommendedQualityTier,
} from './PerformanceMonitor';
import {
  PostProcessing,
  type BloomPassLike,
  type DirectRendererLike,
  type PostProcessingPipelineLike,
} from './PostProcessing';

function createMockPipeline() {
  const bloomPass: BloomPassLike = {
    enabled: true,
    strength: DEFAULT_BLOOM_CONFIG.strength,
    radius: DEFAULT_BLOOM_CONFIG.radius,
    threshold: DEFAULT_BLOOM_CONFIG.threshold,
    dispose: vi.fn(),
  };

  const pipeline: PostProcessingPipelineLike = {
    bloomPass,
    render: vi.fn(),
    setSize: vi.fn(),
    setPixelRatio: vi.fn(),
    dispose: vi.fn(),
  };

  return { pipeline, bloomPass };
}

describe('PostProcessing configurable Selective Bloom (AC-17)', () => {
  it('applies configurable Bloom through EffectComposer pipeline and bypasses directly when Bloom is disabled', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 5000);
    const renderer: DirectRendererLike = { render: vi.fn() };
    const { pipeline, bloomPass } = createMockPipeline();

    const post = new PostProcessing({
      renderer,
      scene,
      camera,
      width: 1280,
      height: 720,
      pixelRatio: 2,
      bloom: {
        enabled: true,
        strength: 0.55,
        radius: 0.45,
        threshold: 0.7,
      },
      createPipeline: () => pipeline,
    });

    expect(post.hasComposerPipeline()).toBe(true);
    expect(post.isBloomEnabled()).toBe(true);
    expect(post.isUsingComposer()).toBe(true);
    expect(bloomPass.enabled).toBe(true);
    expect(bloomPass.strength).toBeCloseTo(0.55, 6);
    expect(bloomPass.radius).toBeCloseTo(0.45, 6);
    expect(bloomPass.threshold).toBeCloseTo(0.7, 6);

    // Bloom enabled -> renders via EffectComposer pipeline, not raw direct render
    post.render(0.016);
    expect(pipeline.render).toHaveBeenCalledTimes(1);
    expect(renderer.render).not.toHaveBeenCalled();

    // Runtime reconfiguration updates Bloom pass uniforms
    post.configureBloom({ strength: 0.35, radius: 0.25, threshold: 0.8 });
    expect(bloomPass.strength).toBeCloseTo(0.35, 6);
    expect(bloomPass.radius).toBeCloseTo(0.25, 6);
    expect(bloomPass.threshold).toBeCloseTo(0.8, 6);

    // Resize & DPR propagate cleanly to composer pipeline
    post.setSize(1920, 1080);
    post.setPixelRatio(1.25);
    expect(pipeline.setSize).toHaveBeenCalledWith(1920, 1080);
    expect(pipeline.setPixelRatio).toHaveBeenCalledWith(1.25);
    expect(post.getPixelRatio()).toBeCloseTo(1.25, 6);

    // Disabling Bloom bypasses composer entirely to eliminate offscreen overhead
    post.setBloomEnabled(false);
    expect(post.isBloomEnabled()).toBe(false);
    expect(post.isUsingComposer()).toBe(false);
    expect(bloomPass.enabled).toBe(false);

    post.render(0.016);
    expect(pipeline.render).toHaveBeenCalledTimes(1);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.render).toHaveBeenCalledWith(scene, camera);

    // Idempotent dispose cleans up composer once
    post.dispose();
    post.dispose();
    expect(post.isDisposed()).toBe(true);
    expect(pipeline.dispose).toHaveBeenCalledTimes(1);
  });

  it('falls back cleanly to direct rendering when no WebGLRenderer composer is available', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 5000);
    const renderer: DirectRendererLike = { render: vi.fn() };

    const post = new PostProcessing({
      renderer,
      scene,
      camera,
      width: 800,
      height: 600,
    });

    expect(post.hasComposerPipeline()).toBe(false);
    expect(post.isUsingComposer()).toBe(false);
    expect(post.isBloomEnabled()).toBe(true);

    post.render(0.016);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    post.dispose();
    expect(post.isDisposed()).toBe(true);
  });
});

describe('PerformanceMonitor FPS Auto-Degradation State Machine (AC-17)', () => {
  it('stays at high quality under steady 16.6 ms (~60 FPS) and ignores transient single-frame spikes', () => {
    const monitor = new PerformanceMonitor();
    expect(monitor.fpsThreshold).toBe(AUTO_DEGRADE_FPS_THRESHOLD);
    expect(monitor.degradeWindowMs).toBe(AUTO_DEGRADE_WINDOW_MS);
    expect(monitor.getActiveTier()).toBe('high');
    expect(monitor.getActiveProfile().bloomEnabled).toBe(true);

    // 10 seconds of steady 16.6 ms frames (~60.2 FPS) with isolated heavy single-frame spikes
    for (let i = 0; i < 600; i++) {
      const deltaMs = i === 120 || i === 300 || i === 480 ? 220 : 16.6;
      const snap = monitor.recordFrame(deltaMs);
      expect(snap.tier).toBe('high');
      expect(snap.changed).toBe(false);
      expect(snap.profile.bloomEnabled).toBe(true);
      expect(snap.autoDegraded).toBe(false);
    }

    expect(monitor.getActiveTier()).toBe('high');
    expect(monitor.getSnapshot().rollingFps).toBeGreaterThan(50);
  });

  it('does not degrade if low FPS (< 40 FPS) recovers before completing the 5-second window', () => {
    const monitor = new PerformanceMonitor();

    // 4.5 seconds of 33.3 ms (~30 FPS) -> 135 frames = 4495.5 ms (< 5000 ms)
    for (let i = 0; i < 135; i++) {
      const snap = monitor.recordFrame(33.3);
      expect(snap.tier).toBe('high');
      expect(snap.changed).toBe(false);
    }

    // Recover to 60 FPS (16.6 ms) for 2 seconds -> sustainedLowFpsMs resets to 0
    for (let i = 0; i < 120; i++) {
      monitor.recordFrame(16.6);
    }
    expect(monitor.getActiveTier()).toBe('high');
    expect(monitor.getSnapshot().sustainedLowFpsMs).toBe(0);

    // Another 4.0 seconds of 33.3 ms (~30 FPS) still does not prematurely trigger
    for (let i = 0; i < 120; i++) {
      monitor.recordFrame(33.3);
    }
    expect(monitor.getActiveTier()).toBe('high');
  });

  it('deterministically steps down high -> medium (Bloom OFF, DPR <= 1.25) -> low after sustained 33.3 ms (~30 FPS) over 5s windows', () => {
    const monitor = new PerformanceMonitor();

    // First 150 frames * 33.3 ms = 4995 ms -> still 'high' just before 5s threshold
    for (let i = 0; i < 150; i++) {
      const snap = monitor.recordFrame(33.3);
      expect(snap.tier).toBe('high');
      expect(snap.changed).toBe(false);
    }

    // Frame 151 crosses 5000 ms (5028.3 ms) at ~30.03 FPS -> degrades high -> medium!
    const degradeSnap = monitor.recordFrame(33.3);
    expect(degradeSnap.changed).toBe(true);
    expect(degradeSnap.tier).toBe('medium');
    expect(degradeSnap.autoDegraded).toBe(true);
    expect(degradeSnap.profile.bloomEnabled).toBe(false);
    expect(degradeSnap.profile.maxDpr).toBeLessThanOrEqual(DEGRADED_MAX_DPR);
    expect(degradeSnap.profile.maxDpr).toBe(1.25);

    // Subsequent high-FPS frames do NOT flap back up automatically
    for (let i = 0; i < 200; i++) {
      const snap = monitor.recordFrame(16.6);
      expect(snap.tier).toBe('medium');
      expect(snap.changed).toBe(false);
    }

    // Sustained low FPS for another full 5-second window steps down medium -> low
    let steppedToLow = false;
    for (let i = 0; i < 180; i++) {
      const snap = monitor.recordFrame(33.3);
      if (snap.changed && snap.tier === 'low') {
        steppedToLow = true;
        expect(snap.profile.bloomEnabled).toBe(false);
        expect(snap.profile.maxDpr).toBeLessThanOrEqual(1.0);
        break;
      }
    }
    expect(steppedToLow).toBe(true);
    expect(monitor.getActiveTier()).toBe('low');
  });

  it('strictly respects explicit user quality overrides (high, medium, low) and cleanly resumes auto mode', () => {
    const monitor = new PerformanceMonitor();

    // User explicitly locks 'high' quality -> sustained 30 FPS for 15 seconds must NOT degrade
    const highSnap = monitor.setOverride('high');
    expect(highSnap.tier).toBe('high');
    expect(highSnap.override).toBe('high');
    expect(highSnap.profile.bloomEnabled).toBe(true);
    expect(highSnap.profile.maxDpr).toBe(QUALITY_PROFILES.high.maxDpr);

    for (let i = 0; i < 450; i++) {
      const snap = monitor.recordFrame(33.3);
      expect(snap.tier).toBe('high');
      expect(snap.changed).toBe(false);
      expect(snap.autoDegraded).toBe(false);
      expect(snap.profile.bloomEnabled).toBe(true);
    }

    // User explicitly forces 'low' even while running 60 FPS
    const lowSnap = monitor.setOverride('low');
    expect(lowSnap.changed).toBe(true);
    expect(lowSnap.tier).toBe('low');
    expect(lowSnap.autoDegraded).toBe(false);
    expect(lowSnap.profile.bloomEnabled).toBe(false);
    expect(lowSnap.profile.maxDpr).toBe(1.0);

    for (let i = 0; i < 120; i++) {
      expect(monitor.recordFrame(16.6).tier).toBe('low');
    }

    // Switching back to 'auto' resets to 'high' and resumes deterministic monitoring
    const autoSnap = monitor.setOverride('auto');
    expect(autoSnap.changed).toBe(true);
    expect(autoSnap.override).toBe('auto');
    expect(autoSnap.tier).toBe('high');
    expect(autoSnap.profile.bloomEnabled).toBe(true);
  });

  it('detects recommended initial quality tier for desktop, mobile, and low-resource devices', () => {
    expect(
      detectRecommendedQualityTier({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/131.0.0.0',
        hardwareConcurrency: 8,
        deviceMemory: 16,
      }),
    ).toBe('high');

    expect(
      detectRecommendedQualityTier({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
        hardwareConcurrency: 6,
        deviceMemory: 6,
      }),
    ).toBe('medium');

    expect(
      detectRecommendedQualityTier({
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0',
        hardwareConcurrency: 2,
        deviceMemory: 4,
      }),
    ).toBe('low');
  });
});
