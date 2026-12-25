import {
  EARTH_RADIUS_KM,
  EARTH_RADIUS_RADAR,
  cartesianToLatLonAlt,
  haversineKm,
  radToDeg,
} from '@meridian/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { RadarLayer } from '../engine/RadarLayer';
import {
  buildGeodesicCirclePoints,
  executeSpatialRadarQuery,
  intersectScreenPointWithEarth,
} from './spatialRadar';

/** Compute latitude north of (0, lon) at an exact surface arc distance in km. */
function latNorthFromEquatorKm(distanceKm: number): number {
  return radToDeg(distanceKm / EARTH_RADIUS_KM);
}

describe('Spatial Radar Query 500 km Surface Radius & Geodesic Ring (AC-15)', () => {
  it('returns exact boundary matches: 499 km and 500 km included, 501 km excluded across satellites, flights, and ships', () => {
    const centerLat = 0;
    const centerLon = 0;

    const lat499 = latNorthFromEquatorKm(499);
    const lat500 = latNorthFromEquatorKm(500);
    const lat501 = latNorthFromEquatorKm(501);

    // Sanity check exact Haversine distances
    expect(haversineKm(centerLat, centerLon, lat499, 0)).toBeCloseTo(499, 5);
    expect(haversineKm(centerLat, centerLon, lat500, 0)).toBeCloseTo(500, 5);
    expect(haversineKm(centerLat, centerLon, lat501, 0)).toBeCloseTo(501, 5);

    const out = executeSpatialRadarQuery({
      centerLat,
      centerLon,
      radiusKm: 500,
      satellites: [
        { noradId: 25544, name: 'ISS (ZARYA)', group: 'STATIONS', lat: lat499, lon: 0, altKm: 420 },
        { noradId: 48274, name: 'CSS (TIANHE)', group: 'STATIONS', lat: lat500, lon: 0, altKm: 390 },
        { noradId: 20580, name: 'HST', group: 'ACTIVE', lat: lat501, lon: 0, altKm: 540 },
      ],
      flights: [
        { entityId: 0x899001, lat: -lat499, lon: 0, alt: 10_500, callsign: 'EVA101' },
        { entityId: 0x899002, lat: -lat501, lon: 0, alt: 11_000, callsign: 'ANA202' },
      ],
      ships: [
        { entityId: 987_654_321, lat: 0, lon: latNorthFromEquatorKm(499), name: 'EVER VOYAGER' },
        { entityId: 416_123_456, lat: 0, lon: latNorthFromEquatorKm(501), name: 'OUTSIDE SHIP' },
      ],
    });

    expect(out.result.centerLat).toBe(0);
    expect(out.result.centerLon).toBe(0);
    expect(out.result.radiusKm).toBe(500);

    // Exact set match: 499 km & 500 km included, 501 km strictly excluded
    expect(out.result.satellites).toEqual([25544, 48274]);
    expect(out.result.flights).toEqual([0x899001]);
    expect(out.result.ships).toEqual([987_654_321]);

    expect(out.satelliteHits.map((h) => h.id)).toEqual([25544, 48274]);
    expect(out.flightHits[0]!.label).toBe('EVA101');
    expect(out.shipHits[0]!.label).toBe('EVER VOYAGER');
  });

  it('handles antimeridian (+/-180 deg) wrap-around accurately with zero false negatives or false positives', () => {
    // Center at (0, 179.5 E).
    // At equator, 1 deg longitude = ~111.195 km.
    // -179.5 W is 1.0 deg away (~111 km -> INSIDE 500 km).
    // -176.5 W is 4.0 deg away (~445 km -> INSIDE 500 km).
    // -175.0 W is 5.5 deg away (~611 km -> OUTSIDE 500 km).
    const out = executeSpatialRadarQuery({
      centerLat: 0,
      centerLon: 179.5,
      radiusKm: 500,
      satellites: [
        { noradId: 10001, name: 'SAT-NEAR-DATELINE', group: 'STARLINK', lat: 0, lon: -179.5, altKm: 550 },
        { noradId: 10002, name: 'SAT-FAR-DATELINE', group: 'STARLINK', lat: 0, lon: -175.0, altKm: 550 },
      ],
      flights: [
        { entityId: 111, lat: 0, lon: -176.5, alt: 10_000, callsign: 'UAL888' },
        { entityId: 222, lat: 0, lon: -174.5, alt: 10_000, callsign: 'UAL999' },
      ],
      ships: [
        { entityId: 900_000_001, lat: 0.2, lon: -179.8, name: 'DATELINE MARU' },
        { entityId: 900_000_002, lat: 0.2, lon: 0.0, name: 'PRIME MERIDIAN SHIP' },
      ],
    });

    expect(out.result.satellites).toEqual([10001]);
    expect(out.result.flights).toEqual([111]);
    expect(out.result.ships).toEqual([900_000_001]);
    expect(out.satelliteHits[0]!.distanceKm).toBeLessThan(120);
    expect(out.flightHits[0]!.distanceKm).toBeGreaterThan(400);
    expect(out.flightHits[0]!.distanceKm).toBeLessThan(500);
  });

  it('generates geodesic 500 km scan ring points at accurate surface distance (including antimeridian & pole) and animates RadarLayer cleanly', () => {
    const testCenters: Array<[number, number]> = [
      [25.033, 121.5654], // Taipei
      [35.0, 179.5], // Antimeridian crossing
      [90.0, 0.0], // Exact North Pole
    ];

    for (const [cLat, cLon] of testCenters) {
      const pts = buildGeodesicCirclePoints(cLat, cLon, 500, 64, EARTH_RADIUS_RADAR);
      expect(pts.length).toBe(64 * 3);

      for (let i = 0; i < 64; i++) {
        const x = pts[i * 3]!;
        const y = pts[i * 3 + 1]!;
        const z = pts[i * 3 + 2]!;
        expect(Math.hypot(x, y, z)).toBeCloseTo(EARTH_RADIUS_RADAR, 4);

        const geo = cartesianToLatLonAlt(x, y, z, EARTH_RADIUS_RADAR);
        const distKm = haversineKm(cLat, cLon, geo.lat, geo.lon);
        expect(distKm).toBeCloseTo(500, 1);
      }
    }

    // RadarLayer lifecycle, pulse animation, and zero-VBO-leak BufferAttribute reuse
    const radar = new RadarLayer();
    expect(radar.isActive()).toBe(false);

    const outerAttrInitial = radar.outerRing.geometry.getAttribute('position');
    const pulseAttrInitial = radar.pulseRing.geometry.getAttribute('position');
    const reticleAttrInitial = radar.reticle.geometry.getAttribute('position');

    radar.setScan(25.033, 121.5654, 500);
    expect(radar.isActive()).toBe(true);
    expect(radar.outerRing.geometry.getAttribute('position').count).toBe(128);
    expect(radar.outerRing.geometry.getAttribute('position')).toBe(outerAttrInitial);
    expect(radar.pulseRing.geometry.getAttribute('position')).toBe(pulseAttrInitial);
    expect(radar.reticle.geometry.getAttribute('position')).toBe(reticleAttrInitial);

    const initialOpacity = radar.pulseRing.material.opacity;
    radar.update(1_100);
    radar.update(500);
    expect(radar.pulseRing.material.opacity).toBeLessThan(initialOpacity);
    expect(radar.pulseRing.geometry.getAttribute('position')).toBe(pulseAttrInitial);

    // Re-targeting scan reuses all BufferAttributes in place (never leaks GPU VBOs)
    radar.setScan(51.5074, 0, 500);
    expect(radar.outerRing.geometry.getAttribute('position')).toBe(outerAttrInitial);
    expect(radar.pulseRing.geometry.getAttribute('position')).toBe(pulseAttrInitial);
    expect(radar.reticle.geometry.getAttribute('position')).toBe(reticleAttrInitial);

    radar.clearScan();
    expect(radar.isActive()).toBe(false);

    radar.dispose();
    radar.dispose();
    expect(radar.isDisposed()).toBe(true);
  });

  it('intersects screen click with Earth sphere accurately and returns null for off-globe space clicks', () => {
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 5000);
    // Looking directly at (lat=0, lon=0) which lies at (-100, 0, 0)
    camera.position.set(-300, 0, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    const centerHit = intersectScreenPointWithEarth(640, 360, 1280, 720, camera);
    expect(centerHit).not.toBeNull();
    expect(centerHit!.lat).toBeCloseTo(0, 2);
    expect(centerHit!.lon).toBeCloseTo(0, 2);

    // Clicking empty space corner misses Earth
    expect(intersectScreenPointWithEarth(5, 5, 1280, 720, camera)).toBeNull();
  });
});
