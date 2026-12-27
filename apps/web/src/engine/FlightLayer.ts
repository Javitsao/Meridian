import {
  EARTH_RADIUS_FLIGHTS_BASE,
  flightAltitudeMetersToSceneRadius,
} from '@meridian/shared';
import * as THREE from 'three';
import { DynamicEntityLayer } from './dynamicEntityLayer';
import { ShadedGeometryBuilder } from './meshBuilder';

/**
 * Build a recognizable 3D swept-wing commercial jet airliner centered at origin:
 *   +Z = nose (forward heading), +Y = dorsal normal (radially outward), +/-X = wingspan.
 * Uses per-part vertex shading so fuselage, swept wings, winglets, twin engines,
 * cockpit windshield, and tail empennage read crisply in a single InstancedMesh draw call.
 */
export function createAircraftGeometry(): THREE.BufferGeometry {
  const b = new ShadedGeometryBuilder();

  const crown: readonly [number, number, number] = [1.0, 1.0, 1.0];
  const wingTop: readonly [number, number, number] = [0.94, 0.95, 0.98];
  const flank: readonly [number, number, number] = [0.76, 0.78, 0.82];
  const belly: readonly [number, number, number] = [0.64, 0.66, 0.70];
  const engine: readonly [number, number, number] = [0.54, 0.58, 0.64];
  const cockpit: readonly [number, number, number] = [0.34, 0.42, 0.50];
  const tailFin: readonly [number, number, number] = [1.0, 0.92, 0.80];

  // 1. Nose radome & cockpit windshield (+Z = +1.05 -> +0.62)
  b.addMirroredTri([0.0, 0.04, 1.05], [0.09, 0.04, 0.68], [0.0, 0.13, 0.76], crown);
  b.addMirroredQuad(
    [0.0, 0.13, 0.76],
    [0.09, 0.04, 0.68],
    [0.11, 0.05, 0.56],
    [0.0, 0.16, 0.58],
    cockpit,
  );
  b.addMirroredTri([0.0, 0.04, 1.05], [0.0, -0.02, 0.68], [0.09, 0.04, 0.68], belly);

  // 2. Main streamlined cylindrical/faceted fuselage (+0.58 -> -0.66)
  b.addMirroredQuad(
    [0.0, 0.16, 0.58],
    [0.11, 0.09, 0.56],
    [0.10, 0.09, -0.64],
    [0.0, 0.15, -0.66],
    crown,
  );
  b.addMirroredQuad(
    [0.11, 0.09, 0.56],
    [0.10, 0.0, 0.56],
    [0.09, 0.0, -0.64],
    [0.10, 0.09, -0.64],
    flank,
  );
  b.addMirroredQuad(
    [0.10, 0.0, 0.56],
    [0.0, -0.03, 0.56],
    [0.0, -0.02, -0.64],
    [0.09, 0.0, -0.64],
    belly,
  );

  // 3. Tapered tail cone (-0.64 -> -1.02)
  b.addMirroredTri([0.0, 0.15, -0.66], [0.10, 0.09, -0.64], [0.0, 0.08, -1.02], crown);
  b.addMirroredTri([0.10, 0.09, -0.64], [0.09, 0.0, -0.64], [0.0, 0.08, -1.02], flank);
  b.addMirroredTri([0.09, 0.0, -0.64], [0.0, -0.02, -0.64], [0.0, 0.08, -1.02], belly);

  // 4. Swept-back main wings with dihedral + upturned winglets
  // Inner wing section (root -> mid-wing)
  b.addMirroredQuad(
    [0.10, 0.06, 0.30],
    [0.52, 0.075, -0.02],
    [0.52, 0.075, -0.26],
    [0.10, 0.06, -0.18],
    wingTop,
  );
  // Outer wing section (mid-wing -> wingtip)
  b.addMirroredQuad(
    [0.52, 0.075, -0.02],
    [0.98, 0.10, -0.36],
    [0.98, 0.10, -0.49],
    [0.52, 0.075, -0.26],
    wingTop,
  );
  // Upturned winglet tips
  b.addMirroredQuad(
    [0.98, 0.10, -0.36],
    [1.02, 0.21, -0.43],
    [1.02, 0.21, -0.51],
    [0.98, 0.10, -0.49],
    tailFin,
  );

  // 5. Twin underwing jet engine nacelles (mounted symmetrically at x = +/-0.36)
  b.addBox(0.36, -0.02, 0.065, -0.10, 0.22, 0.055, flank, engine);
  b.addBox(-0.36, -0.02, 0.065, -0.10, 0.22, 0.055, flank, engine);

  // 6. Swept horizontal tail stabilizers
  b.addMirroredQuad(
    [0.05, 0.09, -0.68],
    [0.39, 0.11, -0.89],
    [0.39, 0.11, -0.99],
    [0.03, 0.09, -0.96],
    wingTop,
  );

  // 7. Prominent swept vertical tail fin (rudder)
  b.addMirroredQuad(
    [0.015, 0.13, -0.56],
    [0.015, 0.44, -0.86],
    [0.015, 0.44, -0.99],
    [0.015, 0.09, -0.97],
    tailFin,
  );

  return b.build();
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
      baseScale: 0.78,
      selectedScale: 1.45,
      baseColorHex: '#fbbf24',
      selectedColorHex: '#f8fafc',
      initialCapacity: options.initialCapacity ?? 10_000,
      createGeometry: createAircraftGeometry,
      computeRadius: (record) => flightAltitudeMetersToSceneRadius(record.alt),
    });
  }
}
