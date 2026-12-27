import {
  AUTO_DEGRADE_FPS_THRESHOLD,
  AUTO_DEGRADE_WINDOW_MS,
  QUALITY_PROFILES,
  type QualityOverride,
  type QualityProfile,
  type QualityTier,
} from '@meridian/shared';

export interface DeviceCapabilityHints {
  userAgent?: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  maxTouchPoints?: number;
}

export interface PerformanceMonitorOptions {
  /** Initial auto-mode quality tier (defaults to 'high'). */
  initialTier?: QualityTier;
  /** Initial user quality override (defaults to 'auto'). */
  initialOverride?: QualityOverride;
  /** FPS below this threshold counts toward sustained degradation (default 40). */
  fpsThreshold?: number;
  /** Sustained low-FPS duration required before stepping down a tier (default 5000 ms). */
  degradeWindowMs?: number;
  /** Short rolling FPS window to reject single-frame spikes (default 500 ms). */
  shortWindowMs?: number;
  /** Minimum frame count in the evaluation window before degrading (default 10). */
  minWindowSamples?: number;
  /** Upper clamp for individual frame delta so tab pauses cannot trigger false drops (default 250 ms). */
  maxSampleDeltaMs?: number;
}

export interface PerformanceSnapshot {
  tier: QualityTier;
  override: QualityOverride;
  profile: QualityProfile;
  autoDegraded: boolean;
  rollingFps: number;
  shortFps: number;
  sustainedLowFpsMs: number;
  changed: boolean;
}

interface FrameSample {
  deltaMs: number;
  endTimeMs: number;
}

const MOBILE_UA_PATTERN = /Android|iPhone|iPad|iPod|IEMobile|Opera Mini|Mobile/i;
const DEFAULT_SHORT_WINDOW_MS = 500;
const DEFAULT_MIN_WINDOW_SAMPLES = 10;
const DEFAULT_MAX_SAMPLE_DELTA_MS = 250;

/**
 * Pure heuristic detecting constrained mobile / low-core devices so Meridian can
 * start on a lighter visual profile when appropriate while keeping desktop on 'high'.
 */
export function detectRecommendedQualityTier(hints?: DeviceCapabilityHints): QualityTier {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;

  const userAgent = hints?.userAgent ?? nav?.userAgent ?? '';
  const cores = hints?.hardwareConcurrency ?? nav?.hardwareConcurrency;
  const memoryGb = hints?.deviceMemory ?? nav?.deviceMemory;

  if (
    (typeof cores === 'number' && Number.isFinite(cores) && cores > 0 && cores <= 2) ||
    (typeof memoryGb === 'number' && Number.isFinite(memoryGb) && memoryGb > 0 && memoryGb <= 2)
  ) {
    return 'low';
  }

  if (MOBILE_UA_PATTERN.test(userAgent)) {
    return 'medium';
  }

  return 'high';
}

function nextLowerTier(tier: QualityTier): QualityTier | null {
  if (tier === 'high') return 'medium';
  if (tier === 'medium') return 'low';
  return null;
}

/**
 * Deterministic rolling-window FPS monitor and quality-tier state machine (AC-17).
 *
 * - Steps down quality tier ('high' -> 'medium' -> 'low') after sustained < 40 FPS
 *   over a 5-second window, disabling Bloom and capping DPR <= 1.25.
 * - Rejects transient single-frame spikes via short + full rolling windows and per-frame
 *   delta clamping so quality never flaps under normal load.
 * - Strictly respects explicit user quality overrides ('high' | 'medium' | 'low').
 */
export class PerformanceMonitor {
  public readonly fpsThreshold: number;
  public readonly degradeWindowMs: number;
  public readonly shortWindowMs: number;
  public readonly minWindowSamples: number;
  public readonly maxSampleDeltaMs: number;

  private readonly initialTier: QualityTier;
  private override: QualityOverride;
  private autoTier: QualityTier;

  private elapsedMs = 0;
  private shortSamples: FrameSample[] = [];
  private shortSumMs = 0;
  private windowSamples: FrameSample[] = [];
  private windowSumMs = 0;
  private sustainedLowFpsMs = 0;
  private rollingFps = 60;
  private shortFps = 60;

  constructor(options: PerformanceMonitorOptions = {}) {
    this.initialTier = options.initialTier ?? 'high';
    this.autoTier = this.initialTier;
    this.override = options.initialOverride ?? 'auto';
    this.fpsThreshold =
      options.fpsThreshold !== undefined &&
      Number.isFinite(options.fpsThreshold) &&
      options.fpsThreshold > 0
        ? options.fpsThreshold
        : AUTO_DEGRADE_FPS_THRESHOLD;
    this.degradeWindowMs =
      options.degradeWindowMs !== undefined &&
      Number.isFinite(options.degradeWindowMs) &&
      options.degradeWindowMs >= 500
        ? options.degradeWindowMs
        : AUTO_DEGRADE_WINDOW_MS;
    this.shortWindowMs =
      options.shortWindowMs !== undefined &&
      Number.isFinite(options.shortWindowMs) &&
      options.shortWindowMs >= 100
        ? Math.min(options.shortWindowMs, this.degradeWindowMs)
        : Math.min(DEFAULT_SHORT_WINDOW_MS, this.degradeWindowMs);
    this.minWindowSamples =
      options.minWindowSamples !== undefined &&
      Number.isFinite(options.minWindowSamples) &&
      options.minWindowSamples >= 1
        ? Math.floor(options.minWindowSamples)
        : DEFAULT_MIN_WINDOW_SAMPLES;
    this.maxSampleDeltaMs =
      options.maxSampleDeltaMs !== undefined &&
      Number.isFinite(options.maxSampleDeltaMs) &&
      options.maxSampleDeltaMs >= 50
        ? options.maxSampleDeltaMs
        : DEFAULT_MAX_SAMPLE_DELTA_MS;
  }

  public getActiveTier(): QualityTier {
    return this.override === 'auto' ? this.autoTier : this.override;
  }

  public getOverride(): QualityOverride {
    return this.override;
  }

  public getActiveProfile(): QualityProfile {
    return QUALITY_PROFILES[this.getActiveTier()];
  }

  public isAutoDegraded(): boolean {
    return this.override === 'auto' && this.autoTier !== 'high';
  }

  public getSnapshot(changed = false): PerformanceSnapshot {
    const tier = this.getActiveTier();
    return {
      tier,
      override: this.override,
      profile: QUALITY_PROFILES[tier],
      autoDegraded: this.isAutoDegraded(),
      rollingFps: this.rollingFps,
      shortFps: this.shortFps,
      sustainedLowFpsMs: this.sustainedLowFpsMs,
      changed,
    };
  }

  public setOverride(override: QualityOverride): PerformanceSnapshot {
    const prevTier = this.getActiveTier();
    const prevAutoDegraded = this.isAutoDegraded();
    const overrideChanged = this.override !== override;

    this.override = override;
    if (override === 'auto') {
      // Returning to 'auto' starts from initialTier on healthy GPUs, or avoids an immediate
      // Bloom hitch if recent measured FPS is already severely constrained (< 30 FPS).
      const recentlyConstrained =
        this.windowSamples.length >= this.minWindowSamples &&
        this.rollingFps < Math.min(30, this.fpsThreshold);
      this.autoTier = recentlyConstrained && this.initialTier === 'high' ? 'medium' : this.initialTier;
      this.resetWindow();
    } else {
      this.sustainedLowFpsMs = 0;
    }

    const changed =
      overrideChanged ||
      prevTier !== this.getActiveTier() ||
      prevAutoDegraded !== this.isAutoDegraded();
    return this.getSnapshot(changed);
  }

  public resetWindow(): void {
    this.shortSamples = [];
    this.shortSumMs = 0;
    this.windowSamples = [];
    this.windowSumMs = 0;
    this.sustainedLowFpsMs = 0;
  }

  /**
   * Feed a frame-time sample (ms) into the monitor and evaluate quality-tier transitions.
   */
  public recordFrame(deltaMs: number): PerformanceSnapshot {
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) {
      return this.getSnapshot(false);
    }

    const clampedDelta = Math.max(1, Math.min(this.maxSampleDeltaMs, deltaMs));
    this.elapsedMs += clampedDelta;

    const sample: FrameSample = { deltaMs: clampedDelta, endTimeMs: this.elapsedMs };
    this.shortSamples.push(sample);
    this.shortSumMs += clampedDelta;
    while (
      this.shortSamples.length > 1 &&
      this.shortSamples[0]!.endTimeMs <= this.elapsedMs - this.shortWindowMs
    ) {
      const removed = this.shortSamples.shift()!;
      this.shortSumMs = Math.max(0, this.shortSumMs - removed.deltaMs);
    }

    this.windowSamples.push(sample);
    this.windowSumMs += clampedDelta;
    while (
      this.windowSamples.length > 1 &&
      this.windowSamples[0]!.endTimeMs <= this.elapsedMs - this.degradeWindowMs
    ) {
      const removed = this.windowSamples.shift()!;
      this.windowSumMs = Math.max(0, this.windowSumMs - removed.deltaMs);
    }

    this.shortFps = this.shortSumMs > 0 ? (this.shortSamples.length * 1000) / this.shortSumMs : 60;
    this.rollingFps =
      this.windowSumMs > 0 ? (this.windowSamples.length * 1000) / this.windowSumMs : 60;

    // Explicit user quality overrides disable automatic tier changes completely.
    if (this.override !== 'auto') {
      this.sustainedLowFpsMs = 0;
      return this.getSnapshot(false);
    }

    const frameFps = 1000 / clampedDelta;
    if (frameFps < this.fpsThreshold || this.shortFps < this.fpsThreshold) {
      this.sustainedLowFpsMs += clampedDelta;
    } else {
      this.sustainedLowFpsMs = 0;
      return this.getSnapshot(false);
    }

    if (
      this.sustainedLowFpsMs >= this.degradeWindowMs &&
      this.windowSamples.length >= this.minWindowSamples &&
      this.rollingFps < this.fpsThreshold
    ) {
      const lower = nextLowerTier(this.autoTier);
      if (lower !== null) {
        this.autoTier = lower;
        this.resetWindow();
        return this.getSnapshot(true);
      }
    }

    return this.getSnapshot(false);
  }
}
