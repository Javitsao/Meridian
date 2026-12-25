import { EARTH_RADIUS_SHIPS } from '@meridian/shared';
import * as THREE from 'three';
import { DynamicEntityLayer } from './dynamicEntityLayer';

/**
 * Build a minimalist naval vessel hull chevron centered at origin:
 *   +Z = bow (forward heading), +Y = deck normal (radially outward), +/-X = hull beam.
 */
function createShipGeometry(): THREE.BufferGeometry {
  const vertices = new Float32Array([
    // Port bow hull
    0.0, 0.0, 0.9,
    -0.36, 0.0, 0.15,
    0.0, 0.05, -0.72,
    // Starboard bow hull
    0.0, 0.0, 0.9,
    0.0, 0.05, -0.72,
    0.36, 0.0, 0.15,
    // Port aft hull
    -0.36, 0.0, 0.15,
    -0.32, 0.0, -0.72,
    0.0, 0.05, -0.72,
    // Starboard aft hull
    0.36, 0.0, 0.15,
    0.0, 0.05, -0.72,
    0.32, 0.0, -0.72,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  return geometry;
}

export interface ShipLayerOptions {
  initialCapacity?: number;
  defaultIntervalMs?: number;
}

/**
 * Pure Three.js ShipLayer rendering 5,000+ maritime vessels in <= 1 InstancedMesh draw call
 * with buffered spherical SLERP interpolation at surface clearance EARTH_RADIUS_SHIPS.
 */
export class ShipLayer extends DynamicEntityLayer {
  constructor(options: ShipLayerOptions = {}) {
    super({
      layer: 'ships',
      groupName: 'meridian-ships-group',
      meshName: 'meridian-ships-instanced',
      minClearanceRadius: EARTH_RADIUS_SHIPS,
      defaultIntervalMs: options.defaultIntervalMs ?? 5_000,
      baseScale: 0.62,
      selectedScale: 1.35,
      baseColorHex: '#34d399',
      selectedColorHex: '#f8fafc',
      initialCapacity: options.initialCapacity ?? 10_000,
      createGeometry: createShipGeometry,
      computeRadius: () => EARTH_RADIUS_SHIPS,
    });
  }
}
