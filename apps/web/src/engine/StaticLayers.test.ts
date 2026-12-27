import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  EARTH_RADIUS_CABLES,
  EARTH_RADIUS_EARTHQUAKES,
  EARTH_RADIUS_SCENE,
  type EarthquakeEvent,
} from '@meridian/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  FALLBACK_SUBMARINE_CABLES_GEOJSON,
  type SubmarineCableFeatureCollection,
} from '../data/fallbackCables';
import { createFallbackEarthquakes } from '../data/fallbackEarthquakes';
import {
  StaticLayers,
  buildSubmarineCableGeometry,
  computeEarthquakeMaxScale,
} from './StaticLayers';

describe('StaticLayers — Submarine Cables & USGS Earthquake Ripples (AC-13)', () => {
  it('converts bundled submarine cable GeoJSON into a single LineSegments draw call above Earth surface (r > 100)', () => {
    const built = buildSubmarineCableGeometry(FALLBACK_SUBMARINE_CABLES_GEOJSON);

    // Verify RFC 7946 §3.1.9 antimeridian splitting across bundled submarine cables (zero |dLon| > 180)
    for (const feature of FALLBACK_SUBMARINE_CABLES_GEOJSON.features) {
      const geom = feature.geometry!;
      const lines = geom.type === 'LineString' ? [geom.coordinates] : geom.coordinates;
      for (const line of lines) {
        for (let i = 1; i < line.length; i++) {
          const dLon = Math.abs(line[i]![0] - line[i - 1]![0]);
          expect(dLon).toBeLessThanOrEqual(180);
        }
      }
    }

    expect(built.cableCount).toBe(FALLBACK_SUBMARINE_CABLES_GEOJSON.features.length);
    expect(built.segmentCount).toBeGreaterThan(100);
    expect(built.vertexCount).toBe(built.segmentCount * 2);

    const posAttr = built.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(posAttr.count).toBe(built.vertexCount);

    // Every emitted vertex must be finite and lie cleanly at EARTH_RADIUS_CABLES (> 100)
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      const r = Math.hypot(x, y, z);
      expect(r).toBeGreaterThan(EARTH_RADIUS_SCENE);
      expect(r).toBeCloseTo(EARTH_RADIUS_CABLES, 4);
    }

    built.geometry.dispose();
  });

  it('handles antimeridian cable crossings along the short great-circle arc and ignores malformed GeoJSON features safely', () => {
    const customGeoJson: SubmarineCableFeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { id: 'pacific-dateline', color: '#22d3ee' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [179.0, 30.0],
              [-179.0, 30.0],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { id: 'malformed' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [Number.NaN, 10],
              [120, 25],
            ],
          },
        },
      ],
    };

    const built = buildSubmarineCableGeometry(customGeoJson, { maxSegmentDeg: 2 });
    expect(built.cableCount).toBe(1);
    expect(built.segmentCount).toBeGreaterThanOrEqual(1);
    expect(built.segmentCount).toBeLessThanOrEqual(2); // ~1.73 deg arc, NOT ~358 deg wrap!

    const posAttr = built.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      // Near +/-180 longitude, x = -r*cos(lat)*cos(180) > 0
      expect(posAttr.getX(i)).toBeGreaterThan(75);
    }

    built.geometry.dispose();
  });

  it('renders cables in <= 1 LineSegments draw call and updates magnitude-proportional expanding/fading USGS earthquake ripples over time', () => {
    const eqEvents: EarthquakeEvent[] = [
      {
        id: 'eq-small',
        lat: 25.033,
        lon: 121.5654,
        depthKm: 12,
        magnitude: 4.0,
        place: 'Taipei Offshore',
        timeMs: 1_766_700_000_000,
      },
      {
        id: 'eq-large',
        lat: 37.75,
        lon: 141.62,
        depthKm: 35,
        magnitude: 6.8,
        place: 'Japan Trench',
        timeMs: 1_766_700_000_000,
      },
      {
        id: 'eq-pole',
        lat: 90,
        lon: 0,
        depthKm: 10,
        magnitude: 5.0,
        place: 'Arctic Ridge',
        timeMs: 1_766_700_000_000,
      },
    ];

    const layers = new StaticLayers({
      cablesGeoJson: FALLBACK_SUBMARINE_CABLES_GEOJSON,
      earthquakes: eqEvents,
      rippleCycleMs: 3_000,
      staggerPhases: false,
    });

    // Strictly <= 1 LineSegments and <= 1 InstancedMesh draw call
    const lineSegments = layers.group.children.filter((c) => c instanceof THREE.LineSegments);
    const instancedMeshes = layers.group.children.filter((c) => c instanceof THREE.InstancedMesh);
    expect(lineSegments).toHaveLength(1);
    expect(instancedMeshes).toHaveLength(1);
    expect(layers.earthquakeMesh.count).toBe(3);

    const t0 = layers.getRippleStates();
    expect(t0).toHaveLength(3);

    const smallT0 = t0.find((r) => r.id === 'eq-small')!;
    const largeT0 = t0.find((r) => r.id === 'eq-large')!;
    expect(smallT0.radiusScene).toBeCloseTo(EARTH_RADIUS_EARTHQUAKES, 4);
    expect(largeT0.radiusScene).toBeCloseTo(EARTH_RADIUS_EARTHQUAKES, 4);
    expect(largeT0.maxScale).toBeGreaterThan(smallT0.maxScale);
    expect(largeT0.maxScale).toBeCloseTo(computeEarthquakeMaxScale(6.8), 5);
    expect(largeT0.scale).toBeGreaterThan(smallT0.scale);
    expect(smallT0.opacity).toBeCloseTo(1.0, 5);

    // Advance 750 ms (phase 0.0 -> 0.25): scale expands, opacity fades smoothly
    layers.update(750);
    const t1 = layers.getRippleStates();
    const smallT1 = t1.find((r) => r.id === 'eq-small')!;
    const largeT1 = t1.find((r) => r.id === 'eq-large')!;
    expect(smallT1.phase).toBeCloseTo(0.25, 5);
    expect(smallT1.scale).toBeGreaterThan(smallT0.scale);
    expect(smallT1.opacity).toBeLessThan(smallT0.opacity);
    expect(smallT1.opacity).toBeGreaterThan(0);
    expect(largeT1.scale).toBeGreaterThan(smallT1.scale);

    // Advance another 1500 ms (phase 0.25 -> 0.75): continues expanding and fading
    layers.update(1_500);
    const t2 = layers.getRippleStates();
    const smallT2 = t2.find((r) => r.id === 'eq-small')!;
    expect(smallT2.phase).toBeCloseTo(0.75, 5);
    expect(smallT2.scale).toBeGreaterThan(smallT1.scale);
    expect(smallT2.opacity).toBeLessThan(smallT1.opacity);
    expect(smallT2.opacity).toBeGreaterThan(0);

    // Verify matrix transforms on InstancedMesh (including exact North Pole) are finite & at r = 100.15
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (let i = 0; i < 3; i++) {
      layers.earthquakeMesh.getMatrixAt(i, mat);
      mat.decompose(pos, quat, scale);
      expect(pos.length()).toBeCloseTo(EARTH_RADIUS_EARTHQUAKES, 4);
      expect(Number.isFinite(quat.x) && Number.isFinite(quat.w)).toBe(true);
      expect(scale.x).toBeGreaterThan(0);
    }

    // Visibility toggles directly update mesh.visible (AC-16)
    layers.setCablesVisible(false);
    expect(layers.cablesLine.visible).toBe(false);
    layers.setEarthquakesVisible(false);
    expect(layers.earthquakeMesh.visible).toBe(false);

    // Replacing earthquakes dynamically with fallback list works cleanly
    layers.setEarthquakes(createFallbackEarthquakes());
    expect(layers.getEarthquakeCount()).toBe(10);
    expect(layers.earthquakeMesh.count).toBe(10);

    layers.dispose();
    layers.dispose(); // idempotent
    expect(layers.isDisposed()).toBe(true);
  });

  it('builds the complete bundled TeleGeography global submarine cable dataset (>= 500 cables) cleanly into one LineSegments geometry', () => {
    const geojsonPath = resolve(process.cwd(), 'public/data/submarine_cables.geojson');
    const fullGeoJson = JSON.parse(
      readFileSync(geojsonPath, 'utf8'),
    ) as SubmarineCableFeatureCollection;

    expect(fullGeoJson.type).toBe('FeatureCollection');
    expect(fullGeoJson.features.length).toBeGreaterThanOrEqual(500);

    const startMs = performance.now();
    const built = buildSubmarineCableGeometry(fullGeoJson);
    const elapsedMs = performance.now() - startMs;

    expect(built.cableCount).toBeGreaterThanOrEqual(500);
    expect(built.segmentCount).toBeGreaterThan(5_000);
    expect(elapsedMs).toBeLessThan(1_000);

    const posAttr = built.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(posAttr.count).toBe(built.vertexCount);
    // Spot-check vertices across the entire global cable buffer for finiteness and exact surface clearance
    const stride = Math.max(1, Math.floor(posAttr.count / 200));
    for (let i = 0; i < posAttr.count; i += stride) {
      const r = Math.hypot(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
      expect(Number.isFinite(r)).toBe(true);
      expect(r).toBeCloseTo(EARTH_RADIUS_CABLES, 3);
    }

    built.geometry.dispose();
  });

  it('picks front-facing earthquakes and submarine cables by screen coordinates while culling occluded far-side features', () => {
    const testCables: SubmarineCableFeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { id: 'front-cable', name: 'Front Atlantic Cable', color: '#22d3ee' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [-5, 0],
              [5, 0],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { id: 'back-cable', name: 'Occluded Pacific Cable', color: '#38bdf8' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [175, 0],
              [-175, 0],
            ],
          },
        },
      ],
    };

    const testQuakes: EarthquakeEvent[] = [
      {
        id: 'front-eq',
        lat: 0,
        lon: 0,
        depthKm: 15,
        magnitude: 5.8,
        place: 'Front Epicenter',
        timeMs: 1_766_700_000_000,
      },
      {
        id: 'back-eq',
        lat: 0,
        lon: 180,
        depthKm: 20,
        magnitude: 6.2,
        place: 'Far Side Epicenter',
        timeMs: 1_766_700_000_000,
      },
    ];

    const layers = new StaticLayers({
      cablesGeoJson: testCables,
      earthquakes: testQuakes,
    });

    const camera = new THREE.PerspectiveCamera(45, 1280 / 720, 0.1, 5000);
    // Camera facing lon=0, lat=0 (-X axis)
    camera.position.set(-260, 0, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    // Direct center hits front earthquake (not occluded back earthquake)
    const pickedEq = layers.pickEarthquakeAtScreenPoint(640, 360, 1280, 720, camera);
    expect(pickedEq).not.toBeNull();
    expect(pickedEq!.event.id).toBe('front-eq');

    // Direct center hits front cable (not occluded back cable)
    const pickedCable = layers.pickCableAtScreenPoint(640, 360, 1280, 720, camera, 10);
    expect(pickedCable).not.toBeNull();
    expect(pickedCable!.cable.id).toBe('front-cable');
    expect(pickedCable!.cable.name).toBe('Front Atlantic Cable');
    expect(pickedCable!.cable.estimatedLengthKm).toBeGreaterThan(500);

    // Highlight setters toggle overlays cleanly without adding extra top-level LineSegments
    layers.setSelectedCableId('front-cable');
    layers.setSelectedEarthquakeId('front-eq');
    expect(layers.group.children.filter((c) => c instanceof THREE.LineSegments)).toHaveLength(1);

    // Clicking empty sky picks nothing
    expect(layers.pickEarthquakeAtScreenPoint(10, 10, 1280, 720, camera)).toBeNull();
    expect(layers.pickCableAtScreenPoint(10, 10, 1280, 720, camera, 10)).toBeNull();

    layers.dispose();
  });
});
