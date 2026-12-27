import { EARTH_RADIUS_SHIPS } from '@meridian/shared';
import * as THREE from 'three';
import { DynamicEntityLayer } from './dynamicEntityLayer';
import { ShadedGeometryBuilder } from './meshBuilder';

/**
 * Build a recognizable 3D ocean cargo / container ship centered at origin:
 *   +Z = pointed bow (forward heading), +Y = deck/superstructure normal, +/-X = hull beam.
 * Uses per-part vertex shading so hull freeboard, forecastle bow, stacked cargo
 * container bays, bridge superstructure with wing overhangs, and funnel read crisply
 * in a single InstancedMesh draw call.
 */
export function createShipGeometry(): THREE.BufferGeometry {
  const b = new ShadedGeometryBuilder();

  const hullSide: readonly [number, number, number] = [0.54, 0.64, 0.62];
  const deck: readonly [number, number, number] = [0.80, 0.88, 0.86];
  const bowDeck: readonly [number, number, number] = [0.88, 0.94, 0.92];
  const cargoA: readonly [number, number, number] = [0.74, 0.90, 0.84];
  const cargoB: readonly [number, number, number] = [0.60, 0.78, 0.74];
  const cargoSide: readonly [number, number, number] = [0.48, 0.64, 0.60];
  const bridgeTop: readonly [number, number, number] = [1.0, 1.0, 1.0];
  const bridgeSide: readonly [number, number, number] = [0.86, 0.92, 0.90];
  const funnelTop: readonly [number, number, number] = [0.42, 0.56, 0.52];
  const funnelSide: readonly [number, number, number] = [0.34, 0.46, 0.44];

  // 1. Streamlined 3D ship hull: pointed bow (+1.08) -> midship beam (+/-0.30) -> transom stern (-1.00)
  // Bow flare deck (raised forecastle)
  b.addMirroredTri([0.0, 0.17, 1.08], [0.30, 0.14, 0.48], [0.0, 0.14, 0.48], bowDeck);
  // Bow freeboard sides
  b.addMirroredQuad(
    [0.0, 0.0, 1.00],
    [0.27, 0.0, 0.48],
    [0.30, 0.14, 0.48],
    [0.0, 0.17, 1.08],
    hullSide,
  );

  // Midship main deck & hull sides (+0.48 -> -0.74)
  b.addMirroredQuad(
    [0.0, 0.14, 0.48],
    [0.30, 0.14, 0.48],
    [0.29, 0.14, -0.74],
    [0.0, 0.14, -0.74],
    deck,
  );
  b.addMirroredQuad(
    [0.27, 0.0, 0.48],
    [0.26, 0.0, -0.74],
    [0.29, 0.14, -0.74],
    [0.30, 0.14, 0.48],
    hullSide,
  );

  // Tapered stern deck & transom (-0.74 -> -1.00)
  b.addMirroredQuad(
    [0.0, 0.14, -0.74],
    [0.29, 0.14, -0.74],
    [0.21, 0.14, -1.00],
    [0.0, 0.14, -1.00],
    deck,
  );
  b.addMirroredQuad(
    [0.26, 0.0, -0.74],
    [0.18, 0.0, -1.00],
    [0.21, 0.14, -1.00],
    [0.29, 0.14, -0.74],
    hullSide,
  );
  b.addQuad(
    [-0.18, 0.0, -1.00],
    [0.18, 0.0, -1.00],
    [0.21, 0.14, -1.00],
    [-0.21, 0.14, -1.00],
    hullSide,
  );

  // 2. Stacked container cargo bays along main deck (+0.42 -> -0.38)
  b.addBox(0.0, 0.14, 0.27, 0.16, 0.42, 0.21, cargoA, cargoSide);
  b.addBox(0.0, 0.14, 0.29, -0.11, 0.12, 0.22, cargoB, cargoSide);
  b.addBox(0.0, 0.14, 0.28, -0.38, -0.15, 0.22, cargoA, cargoSide);

  // 3. Aft bridge superstructure tower + navigation bridge wings (-0.44 -> -0.74)
  b.addBox(0.0, 0.14, 0.42, -0.72, -0.46, 0.20, bridgeTop, bridgeSide);
  // Navigation bridge wings overhanging port & starboard
  b.addBox(0.0, 0.34, 0.40, -0.62, -0.49, 0.33, bridgeTop, bridgeSide);

  // 4. Exhaust funnel stack aft of bridge (-0.75 -> -0.90)
  b.addBox(0.0, 0.14, 0.46, -0.90, -0.75, 0.08, funnelTop, funnelSide);

  return b.build();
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
      selectedScale: 1.2,
      baseColorHex: '#34d399',
      selectedColorHex: '#f8fafc',
      initialCapacity: options.initialCapacity ?? 10_000,
      createGeometry: createShipGeometry,
      computeRadius: () => EARTH_RADIUS_SHIPS,
    });
  }
}
