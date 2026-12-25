import { EARTH_RADIUS_SCENE } from '@meridian/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  cartesianToLatLonAlt,
  latLonToVector3,
  slerpOnSphere,
  subsolarDirectionToVector3,
} from './coordinates';

describe('Web coordinate utilities (AC-04)', () => {
  it('converts calibration cities to Three.js Vector3 at R=100 and round-trips cleanly', () => {
    const taipei = latLonToVector3(25.033, 121.5654, 0);
    expect(taipei.length()).toBeCloseTo(EARTH_RADIUS_SCENE, 5);
    const taipeiBack = cartesianToLatLonAlt(taipei.x, taipei.y, taipei.z);
    expect(Math.abs(taipeiBack.lat - 25.033)).toBeLessThan(1e-3);
    expect(Math.abs(taipeiBack.lon - 121.5654)).toBeLessThan(1e-3);

    const london = latLonToVector3(51.5074, 0, 0);
    expect(london.length()).toBeCloseTo(EARTH_RADIUS_SCENE, 5);
    expect(london.z).toBeCloseTo(0, 5);
    expect(london.x).toBeLessThan(0);
    expect(london.y).toBeGreaterThan(0);
  });

  it('produces unit-length subsolar Vector3 matching UTC time', () => {
    const vec = subsolarDirectionToVector3(Date.UTC(2026, 2, 20, 12, 0, 0));
    expect(vec.length()).toBeCloseTo(1, 6);
    // Prime Meridian at noon on equinox points roughly toward (-1, 0, 0)
    expect(vec.x).toBeLessThan(-0.98);
    expect(Math.abs(vec.y)).toBeLessThan(0.05);
  });

  it('interpolates along great-circle arc across the antimeridian without radius dip', () => {
    const westOfDateLine = latLonToVector3(0, 175, 0);
    const eastOfDateLine = latLonToVector3(0, -175, 0);
    const midpoint = slerpOnSphere(westOfDateLine, eastOfDateLine, 0.5, 100.5);

    expect(midpoint.length()).toBeCloseTo(100.5, 5);
    const geo = cartesianToLatLonAlt(midpoint.x, midpoint.y, midpoint.z);
    expect(Math.abs(geo.lat)).toBeLessThan(1e-3);
    expect(Math.abs(Math.abs(geo.lon) - 180)).toBeLessThan(1e-3);

    // Ensure target parameter is mutated in-place
    const reused = new THREE.Vector3();
    const returned = slerpOnSphere(westOfDateLine, eastOfDateLine, 0.25, 100.5, reused);
    expect(returned).toBe(reused);
  });
});
