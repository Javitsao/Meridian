import { EARTH_RADIUS_SCENE } from '@meridian/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CAMERA_FAR,
  DEFAULT_CAMERA_NEAR,
  MeridianEngine,
  type ControlsLike,
  type RendererLike,
} from './MeridianEngine';

function createMockDomElement() {
  const listeners = new Map<string, Set<EventListener>>();
  const canvas = {
    parentNode: null as unknown,
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
  } as unknown as HTMLCanvasElement;

  const container = {
    clientWidth: 1280,
    clientHeight: 720,
    appendChild: vi.fn((child: { parentNode: unknown }) => {
      child.parentNode = container;
      return child;
    }),
    removeChild: vi.fn((child: { parentNode: unknown }) => {
      child.parentNode = null;
      return child;
    }),
  } as unknown as HTMLElement;

  return { container, canvas, listeners };
}

describe('MeridianEngine baseline (AC-03)', () => {
  it('initializes depth-safe camera, reference globe at R=100, and disposes cleanly', () => {
    const { container, canvas, listeners } = createMockDomElement();
    const renderer: RendererLike = {
      domElement: canvas,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      render: vi.fn(),
      dispose: vi.fn(),
    };
    const controls: ControlsLike = {
      enableDamping: false,
      dampingFactor: 0,
      minDistance: 0,
      maxDistance: 0,
      update: vi.fn(),
      dispose: vi.fn(),
    };

    const engine = new MeridianEngine({
      container,
      createRenderer: () => renderer,
      createControls: () => controls,
    });

    expect(engine.camera.near).toBe(DEFAULT_CAMERA_NEAR);
    expect(engine.camera.near).toBeGreaterThanOrEqual(0.1);
    expect(engine.camera.far).toBe(DEFAULT_CAMERA_FAR);
    expect(controls.enableDamping).toBe(true);
    expect(controls.minDistance).toBeGreaterThan(EARTH_RADIUS_SCENE);
    expect(engine.scene.getObjectByName('meridian-reference-globe')).toBeDefined();
    expect(renderer.setSize).toHaveBeenCalledWith(1280, 720);
    expect(listeners.get('webglcontextlost')?.size).toBe(1);

    engine.dispose();
    // Idempotent second dispose should not double-call teardown
    engine.dispose();

    expect(engine.isDisposed()).toBe(true);
    expect(controls.dispose).toHaveBeenCalledTimes(1);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(listeners.get('webglcontextlost')?.size).toBe(0);
    expect(engine.scene.getObjectByName('meridian-reference-globe')).toBeUndefined();
  });
});
