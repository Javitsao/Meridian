import { describe, expect, it } from 'vitest';
import { EARTH_RADIUS_KM, EARTH_RADIUS_SCENE } from './constants.js';
import {
  CALIBRATION_POINTS,
  altitudeKmToSceneRadius,
  cartesianToLatLonAlt,
  computeSubsolarPoint,
  degToRad,
  flightAltitudeMetersToSceneRadius,
  haversineKm,
  latLonAltToCartesian,
  normalizeDegrees360,
  normalizeLongitudeDeg,
} from './geo.js';

describe('Geodetic-to-3D coordinate calibration (AC-04)', () => {
  it('maps Equator/Prime Meridian, Poles, Taipei, and London to right-handed Y-up vectors at R=100 within 1e-4', () => {
    const equatorPrime = latLonAltToCartesian(0, 0, 0);
    expect(equatorPrime.x).toBeCloseTo(-100, 6);
    expect(equatorPrime.y).toBeCloseTo(0, 6);
    expect(equatorPrime.z).toBeCloseTo(0, 6);

    const northPole = latLonAltToCartesian(90, 0, 0);
    expect(northPole.x).toBeCloseTo(0, 6);
    expect(northPole.y).toBeCloseTo(100, 6);
    expect(northPole.z).toBeCloseTo(0, 6);

    const southPole = latLonAltToCartesian(-90, 0, 0);
    expect(southPole.x).toBeCloseTo(0, 6);
    expect(southPole.y).toBeCloseTo(-100, 6);
    expect(southPole.z).toBeCloseTo(0, 6);

    // Taipei (25.0330 N, 121.5654 E)
    const taipeiPhi = degToRad(25.033);
    const taipeiLambda = degToRad(121.5654);
    const taipei = latLonAltToCartesian(25.033, 121.5654, 0);
    expect(Math.abs(taipei.x - -100 * Math.cos(taipeiPhi) * Math.cos(taipeiLambda))).toBeLessThan(1e-4);
    expect(Math.abs(taipei.y - 100 * Math.sin(taipeiPhi))).toBeLessThan(1e-4);
    expect(Math.abs(taipei.z - 100 * Math.cos(taipeiPhi) * Math.sin(taipeiLambda))).toBeLessThan(1e-4);
    expect(Math.hypot(taipei.x, taipei.y, taipei.z)).toBeCloseTo(EARTH_RADIUS_SCENE, 6);
    // East of Prime Meridian lies in +Z hemisphere; >90E also has +X
    expect(taipei.x).toBeGreaterThan(0);
    expect(taipei.y).toBeGreaterThan(0);
    expect(taipei.z).toBeGreaterThan(0);

    // London (51.5074 N, 0 E)
    const londonPhi = degToRad(51.5074);
    const london = latLonAltToCartesian(51.5074, 0, 0);
    expect(Math.abs(london.x - -100 * Math.cos(londonPhi))).toBeLessThan(1e-4);
    expect(Math.abs(london.y - 100 * Math.sin(londonPhi))).toBeLessThan(1e-4);
    expect(Math.abs(london.z)).toBeLessThan(1e-4);
    expect(Math.hypot(london.x, london.y, london.z)).toBeCloseTo(EARTH_RADIUS_SCENE, 6);
  });

  it('round-trips inverse cartesianToLatLonAlt within 1e-3 deg across calibration points and orbital altitudes', () => {
    const samples = [
      ...CALIBRATION_POINTS,
      { name: 'ISS Orbit', lat: -33.8688, lon: 151.2093, altKm: 420 },
      { name: 'New York', lat: 40.7128, lon: -74.006, altKm: 10 },
      { name: 'Antimeridian East', lat: -16.5, lon: 179.95, altKm: 550 },
      { name: 'Antimeridian West', lat: 12.25, lon: -179.95, altKm: 20200 },
      { name: 'GEO Ring', lat: 0.05, lon: -137.0, altKm: 35786 },
    ];

    for (const point of samples) {
      const xyz = latLonAltToCartesian(point.lat, point.lon, point.altKm);
      const back = cartesianToLatLonAlt(xyz.x, xyz.y, xyz.z);

      expect(Math.abs(back.lat - point.lat)).toBeLessThan(1e-3);
      if (Math.abs(point.lat) < 89.999) {
        expect(Math.abs(back.lon - point.lon)).toBeLessThan(1e-3);
      }
      expect(Math.abs(back.altKm - point.altKm)).toBeLessThan(1e-3);
    }
  });

  it('scales satellite proportional radius accurately (ISS ~420 km -> r ~106.59)', () => {
    const r = altitudeKmToSceneRadius(420);
    expect(r).toBeCloseTo(100 * (1 + 420 / EARTH_RADIUS_KM), 6);
    expect(r).toBeCloseTo(106.5924, 3);
  });

  it('computes flight scene radius clearance per SPEC 3.1 without dipping below base clearance', () => {
    expect(flightAltitudeMetersToSceneRadius(0)).toBeCloseTo(100.35, 6);
    expect(flightAltitudeMetersToSceneRadius(-250)).toBeCloseTo(100.35, 6);
    expect(flightAltitudeMetersToSceneRadius(10_000)).toBeCloseTo(100.85, 6);
    expect(flightAltitudeMetersToSceneRadius(15_000)).toBeCloseTo(101.1, 6);
    expect(() => flightAltitudeMetersToSceneRadius(Number.NaN)).toThrow(RangeError);
  });

  it('computes accurate subsolar point across seasons and Earth rotation', () => {
    // Vernal equinox near 12:00 UTC: Sun near (0 deg lat, 0 deg lon)
    const equinoxNoon = computeSubsolarPoint(Date.UTC(2026, 2, 20, 12, 0, 0));
    expect(Math.abs(equinoxNoon.lat)).toBeLessThan(1.0);
    expect(Math.abs(equinoxNoon.lon)).toBeLessThan(3.0);
    expect(
      Math.hypot(equinoxNoon.direction.x, equinoxNoon.direction.y, equinoxNoon.direction.z),
    ).toBeCloseTo(1.0, 6);

    // June solstice: solar declination near +23.44 deg
    const juneSolstice = computeSubsolarPoint(Date.UTC(2026, 5, 21, 12, 0, 0));
    expect(juneSolstice.lat).toBeGreaterThan(23.0);
    expect(juneSolstice.lat).toBeLessThan(23.6);

    // December solstice: solar declination near -23.44 deg
    const decSolstice = computeSubsolarPoint(Date.UTC(2026, 11, 21, 12, 0, 0));
    expect(decSolstice.lat).toBeLessThan(-23.0);
    expect(decSolstice.lat).toBeGreaterThan(-23.6);

    // 6 hours later (18:00 UTC): subsolar longitude moves ~90 deg west
    const equinoxEvening = computeSubsolarPoint(Date.UTC(2026, 2, 20, 18, 0, 0));
    expect(equinoxEvening.lon).toBeGreaterThan(-94);
    expect(equinoxEvening.lon).toBeLessThan(-86);
  });

  it('computes Haversine great-circle distance accurately', () => {
    // Taipei to London is approximately 9,800 km
    const dist = haversineKm(25.033, 121.5654, 51.5074, 0);
    expect(dist).toBeGreaterThan(9700);
    expect(dist).toBeLessThan(9900);

    // Zero distance for identical points
    expect(haversineKm(25.033, 121.5654, 25.033, 121.5654)).toBeCloseTo(0, 6);
  });

  it('enforces boundary contracts on angle normalizers, negative altitudes, non-finite inputs, and frozen constants', () => {
    // normalizeLongitudeDeg: strictly (-180, 180] and never -0
    expect(normalizeLongitudeDeg(-180)).toBe(180);
    expect(normalizeLongitudeDeg(-540)).toBe(180);
    expect(normalizeLongitudeDeg(180)).toBe(180);
    expect(Object.is(normalizeLongitudeDeg(-0), 0)).toBe(true);

    // normalizeDegrees360: strictly [0, 360) and never -0 or 360
    expect(normalizeDegrees360(-1e-16)).toBe(0);
    expect(Object.is(normalizeDegrees360(-0), 0)).toBe(true);
    expect(Object.is(normalizeDegrees360(-360), 0)).toBe(true);

    // Negative altitude below Earth center clamps to radius 0 instead of flipping to antipode
    expect(altitudeKmToSceneRadius(-10_000)).toBe(0);
    expect(latLonAltToCartesian(0, 0, -10_000)).toEqual({ x: 0, y: 0, z: 0 });

    // Out-of-range latitudes clamp to poles instead of folding across pole
    expect(latLonAltToCartesian(120, 0, 0).y).toBeCloseTo(EARTH_RADIUS_SCENE, 6);
    expect(latLonAltToCartesian(-120, 0, 0).y).toBeCloseTo(-EARTH_RADIUS_SCENE, 6);

    // computeSubsolarPoint defaults to Date.now() and rejects non-finite timestamps
    const nowSun = computeSubsolarPoint();
    expect(Math.hypot(nowSun.direction.x, nowSun.direction.y, nowSun.direction.z)).toBeCloseTo(1, 6);
    expect(() => computeSubsolarPoint(Number.NaN)).toThrow(RangeError);
    expect(() => computeSubsolarPoint(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => latLonAltToCartesian(Number.NaN, 0, 0)).toThrow(RangeError);
    expect(() => cartesianToLatLonAlt(0, Number.POSITIVE_INFINITY, 0)).toThrow(RangeError);

    // Exported constant collections are immutable
    expect(Object.isFrozen(CALIBRATION_POINTS)).toBe(true);
    expect(Object.isFrozen(CALIBRATION_POINTS[0])).toBe(true);
  });
});
