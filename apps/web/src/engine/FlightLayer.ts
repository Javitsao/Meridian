import {
  EARTH_RADIUS_FLIGHTS_BASE,
  flightAltitudeMetersToSceneRadius,
} from '@meridian/shared';
import * as THREE from 'three';
import { DynamicEntityLayer } from './dynamicEntityLayer';

/**
 * Build a minimalist swept-wing aerospace aircraft dart centered at origin:
 *   +Z = nose (forward heading), +Y = dorsal normal (radially outward), +/-X = wingtips.
 */
function createAircraftGeometry(): THREE.BufferGeometry {
  const vertices = new Float32Array([
    // Port wing triangle
    0.0, 0.0, 1.0,
    -0.82, 0.0, -0.45,
    0.0, 0.06, -0.18,
    // Starboard wing triangle
    0.0, 0.0, 1.0,
    0.0, 0.06, -0.18,
    0.82, 0.0, -0.45,
    // Dorsal tail fin for clear 3D silhouette at oblique angles
    0.0, 0.04, 0.25,
    0.0, 0.32, -0.48,
    0.0, 0.0, -0.25,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  return geometry;
}

export interface FlightLayerOptions {
  initialCapacity?: number;
  defaultIntervalMs?: number;
}

/**
 * Pure Three.js FlightLayer rendering 5,000+ aircraft in <= 1 InstancedMesh draw call
 * with buffered spherical SLERP interpolation and altitude-scaled clearance.
 */
export class FlightLayer extends DynamicEntityLayer {
  constructor(options: FlightLayerOptions = {}) {
    super({
      layer: 'flights',
      groupName: 'meridian-flights-group',
      meshName: 'meridian-flights-instanced',
      minClearanceRadius: EARTH_RADIUS_FLIGHTS_BASE,
      defaultIntervalMs: options.defaultIntervalMs ?? 10_000,
      baseScale: 0.72,
      selectedScale: 1.45,
      baseColorHex: '#fbbf24',
      selectedColorHex: '#f8fafc',
      initialCapacity: options.initialCapacity ?? 10_000,
      createGeometry: createAircraftGeometry,
      computeRadius: (record) => flightAltitudeMetersToSceneRadius(record.alt),
    });
  }
}
