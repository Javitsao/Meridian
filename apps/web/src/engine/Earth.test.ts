import {
  EARTH_RADIUS_ATMOSPHERE,
  EARTH_RADIUS_CLOUDS,
  EARTH_RADIUS_SCENE,
} from '@meridian/shared';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Earth, type TextureLoaderLike } from './Earth';

describe('Earth shader, atmosphere, clouds & procedural fallback (AC-05)', () => {
  it('constructs day/night globe shader, BackSide AdditiveBlending Fresnel atmosphere at 1.025R, and rotating clouds', () => {
    const initialUtc = Date.UTC(2026, 2, 20, 12, 0, 0);
    const earth = new Earth({ initialSimTimeMs: initialUtc, loadExternalTextures: false });

    // 1. Globe mesh + custom day/night shaders + uniforms
    expect(earth.globeMesh.geometry.parameters.radius).toBe(EARTH_RADIUS_SCENE);
    expect(earth.globeMesh.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(earth.globeMesh.material.fragmentShader).toContain('smoothstep(-0.15, 0.15');
    expect(earth.globeMesh.material.fragmentShader).toContain('uSunDirection');
    // Guard against GLSL ES pow(negative, y) and normalize(vec3(0.0)) UB on the night hemisphere
    expect(earth.globeMesh.material.fragmentShader).not.toMatch(/pow\s*\(\s*ndotl/);
    expect(earth.globeMesh.material.fragmentShader).not.toContain('normalize(sunDir + viewDir)');
    expect(earth.globeMesh.material.fragmentShader).toContain('halfLen > 1e-4');
    expect(earth.globeMesh.material.fragmentShader).toContain('1.0 / 2.2');
    expect(earth.globeMesh.material.fragmentShader).toContain('clamp(1.0 - max(dot(');
    expect(earth.atmosphereMesh.material.fragmentShader).toContain('clamp(1.0 - ndotv');
    expect(earth.globeUniforms.uDayMap.value).toBeInstanceOf(THREE.Texture);
    expect(earth.globeUniforms.uNightMap.value).toBeInstanceOf(THREE.Texture);
    expect(earth.globeUniforms.uSunDirection.value.length()).toBeCloseTo(1, 5);

    // 2. Fresnel atmosphere outer shell at radius 1.025 * R
    expect(earth.atmosphereMesh.geometry.parameters.radius).toBeCloseTo(
      1.025 * EARTH_RADIUS_SCENE,
      6,
    );
    expect(earth.atmosphereMesh.geometry.parameters.radius).toBe(EARTH_RADIUS_ATMOSPHERE);
    expect(earth.atmosphereMesh.material.side).toBe(THREE.BackSide);
    expect(earth.atmosphereMesh.material.blending).toBe(THREE.AdditiveBlending);
    expect(earth.atmosphereMesh.material.transparent).toBe(true);
    expect(earth.atmosphereMesh.material.depthWrite).toBe(false);
    expect(earth.atmosphereUniforms.uFresnelPower.value).toBeGreaterThanOrEqual(3.0);
    expect(earth.atmosphereUniforms.uFresnelPower.value).toBeLessThanOrEqual(4.5);

    // 3. Rotating cloud layer mesh
    expect(earth.cloudsMesh.geometry.parameters.radius).toBe(EARTH_RADIUS_CLOUDS);
    expect(earth.cloudsMesh.material.transparent).toBe(true);
    const initialRotY = earth.cloudsMesh.rotation.y;
    earth.update(initialUtc + 6 * 3_600_000, 6 * 3_600_000, true);
    expect(earth.cloudsMesh.rotation.y).toBeGreaterThan(initialRotY);

    // Sun direction rotates noticeably over 6 UTC hours (~90 deg)
    const sunAtNoon = new THREE.Vector3();
    const earthNoon = new Earth({ initialSimTimeMs: initialUtc, loadExternalTextures: false });
    sunAtNoon.copy(earthNoon.globeUniforms.uSunDirection.value);
    const angleDeg = THREE.MathUtils.radToDeg(
      sunAtNoon.angleTo(earth.globeUniforms.uSunDirection.value),
    );
    expect(angleDeg).toBeGreaterThan(85);
    expect(angleDeg).toBeLessThan(95);

    // Clouds visibility toggle & Day/Night lighting mode uniform toggle
    expect(earth.globeUniforms.uDayNightEnabled.value).toBe(1.0);
    expect(earth.cloudsUniforms.uDayNightEnabled.value).toBe(1.0);
    earth.update(initialUtc + 6 * 3_600_000, 0, false, false);
    expect(earth.cloudsMesh.visible).toBe(false);
    expect(earth.globeUniforms.uDayNightEnabled.value).toBe(0.0);
    expect(earth.cloudsUniforms.uDayNightEnabled.value).toBe(0.0);
    earth.update(initialUtc + 6 * 3_600_000, 0, true, true);
    expect(earth.globeUniforms.uDayNightEnabled.value).toBe(1.0);

    // Close-zoom cloud fade-out removes blurry cloud haze over street-level HD map tiles
    earth.update(initialUtc + 6 * 3_600_000, 0, true, true, 100.22);
    expect(earth.cloudsUniforms.uOpacity.value).toBe(0);
    expect(earth.cloudsMesh.visible).toBe(false);
    earth.update(initialUtc + 6 * 3_600_000, 0, true, true, 250);
    expect(earth.cloudsUniforms.uOpacity.value).toBeGreaterThan(0.4);
    expect(earth.cloudsMesh.visible).toBe(true);

    // Procedural fallback active when external 4K .webp textures are absent
    expect(earth.isUsingProceduralFallback()).toBe(true);

    earthNoon.dispose();
    earth.dispose();
    earth.dispose(); // idempotent
    expect(earth.isDisposed()).toBe(true);
  });

  it('retains procedural fallback textures cleanly with zero unhandled rejections when external texture loading fails', () => {
    const failingLoader: TextureLoaderLike = {
      load: vi.fn((_url, _onLoad, _onProgress, onError) => {
        onError?.(new Error('404 Not Found'));
        return new THREE.Texture();
      }),
    };

    const earth = new Earth({
      texturePaths: {
        day: '/textures/earth_day_4k.webp',
        night: '/textures/earth_night_4k.webp',
        clouds: '/textures/earth_clouds_4k.webp',
      },
      textureLoader: failingLoader,
    });

    expect(failingLoader.load).toHaveBeenCalledTimes(3);
    expect(earth.isUsingProceduralFallback()).toBe(true);
    expect(earth.globeUniforms.uDayMap.value).toBeInstanceOf(THREE.Texture);
    expect(earth.globeUniforms.uNightMap.value).toBeInstanceOf(THREE.Texture);
    expect(earth.cloudsUniforms.uCloudMap.value).toBeInstanceOf(THREE.Texture);

    earth.dispose();
  });

  it('upgrades to external textures when texture loader succeeds', () => {
    const loadedDay = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    const successLoader: TextureLoaderLike = {
      load: vi.fn((_url, onLoad) => {
        onLoad?.(loadedDay);
        return loadedDay;
      }),
    };

    const earth = new Earth({
      texturePaths: { day: '/textures/earth_day_4k.webp' },
      textureLoader: successLoader,
    });

    expect(earth.isUsingProceduralFallback()).toBe(false);
    expect(earth.globeUniforms.uDayMap.value).toBe(loadedDay);
    earth.dispose();
  });
});
