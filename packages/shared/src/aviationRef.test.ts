import { describe, expect, it } from 'vitest';
import {
  estimateFlightSchedule,
  extractAirlineIcaoFromCallsign,
  formatAircraftModelDisplay,
  lookupAircraftModelByIcao,
  lookupAirlineByCallsign,
  lookupAirlineByIcao,
} from './aviationRef.js';

describe('aviationRef — Offline ICAO Airline & Aircraft Type Lookup', () => {
  it('extracts 3-letter ICAO airline codes from commercial callsigns without false positives on registrations', () => {
    expect(extractAirlineIcaoFromCallsign('EVA198')).toBe('EVA');
    expect(extractAirlineIcaoFromCallsign('cal008')).toBe('CAL');
    expect(extractAirlineIcaoFromCallsign('SJX800A')).toBe('SJX');
    expect(extractAirlineIcaoFromCallsign('N12345')).toBeNull();
    expect(extractAirlineIcaoFromCallsign('ICAO-899001')).toBeNull();
    expect(extractAirlineIcaoFromCallsign('')).toBeNull();
  });

  it('resolves localized airline metadata and IATA flight numbers for major global carriers', () => {
    const eva = lookupAirlineByCallsign('EVA198');
    expect(eva?.ref.en).toBe('EVA Air');
    expect(eva?.ref.zhTW).toBe('長榮航空');
    expect(eva?.ref.iata).toBe('BR');
    expect(eva?.flightNumber).toBe('BR198');

    const sjx = lookupAirlineByCallsign('SJX800');
    expect(sjx?.ref.zhTW).toBe('星宇航空');
    expect(sjx?.flightNumber).toBe('JX800');

    expect(lookupAirlineByIcao('CAL')?.zhTW).toBe('中華航空');
    expect(lookupAirlineByIcao('ANA')?.zhTW).toBe('全日空');
    expect(lookupAirlineByIcao('FDX')?.en).toBe('FedEx Express');
    expect(lookupAirlineByIcao('ZZZ')).toBeNull();
  });

  it('resolves canonical ICAO aircraft models and formats manufacturer + subtype strings cleanly', () => {
    expect(lookupAircraftModelByIcao('B77W')).toBe('Boeing 777-300ER');
    expect(lookupAircraftModelByIcao('A359')).toBe('Airbus A350-900');
    expect(lookupAircraftModelByIcao('B789')).toBe('Boeing 787-9 Dreamliner');
    expect(formatAircraftModelDisplay('B77W', '777 35EER', 'Boeing')).toBe('Boeing 777-35EER');
    expect(formatAircraftModelDisplay('B77W', 'Boeing 777-300ER', 'Boeing')).toBe(
      'Boeing 777-300ER',
    );
    expect(formatAircraftModelDisplay('A359', undefined, undefined)).toBe('Airbus A350-900');
  });

  it('estimates great-circle route progress, ETD/ETA/ETE, rejects off-corridor static routes, and preserves official AirLabs schedules', () => {
    const refMs = Date.UTC(2026, 11, 27, 9, 0, 0);
    const tpe = { iata: 'TPE', icao: 'RCTP', city: 'Taipei', lat: 25.0777, lon: 121.2328 };
    const nrt = { iata: 'NRT', icao: 'RJAA', city: 'Tokyo', lat: 35.7647, lon: 140.3864 };

    // Mid-flight near Okinawa (~45% of TPE -> NRT) at 250 m/s (900 km/h) cruising FL350
    const est = estimateFlightSchedule({
      lat: 29.8,
      lon: 130.0,
      speedMs: 250,
      altM: 10_668,
      onGround: false,
      referenceTimeMs: refMs,
      origin: tpe,
      destination: nrt,
    });
    expect(est).toBeDefined();
    expect(est!.source).toBe('estimated');
    expect(est!.status).toBe('en-route');
    expect(est!.totalDistanceKm).toBeGreaterThan(2000);
    expect(est!.totalDistanceKm).toBeLessThan(2300);
    expect(est!.progressRatio).toBeGreaterThan(0.35);
    expect(est!.progressRatio).toBeLessThan(0.6);
    expect(est!.remainingMinutes).toBeGreaterThan(60);
    expect(est!.remainingMinutes).toBeLessThan(120);
    expect(est!.departureEstimatedMs).toBeLessThan(refMs);
    expect(est!.arrivalEstimatedMs).toBeGreaterThan(refMs);

    // Off-corridor aircraft (over Europe with stale TPE->NRT callsign route) -> returns undefined (honest)
    const offCorridor = estimateFlightSchedule({
      lat: 51.5,
      lon: -0.1,
      speedMs: 240,
      altM: 10_500,
      referenceTimeMs: refMs,
      origin: tpe,
      destination: nrt,
    });
    expect(offCorridor).toBeUndefined();

    // Official AirLabs schedule preserves official timestamps & delays while adding live distance & progress
    const official = estimateFlightSchedule({
      lat: 29.8,
      lon: 130.0,
      speedMs: 250,
      altM: 10_668,
      referenceTimeMs: refMs,
      origin: tpe,
      destination: nrt,
      existingSchedule: {
        source: 'airlabs',
        status: 'en-route',
        departureScheduledMs: refMs - 90 * 60_000,
        departureActualMs: refMs - 75 * 60_000,
        arrivalScheduledMs: refMs + 80 * 60_000,
        arrivalEstimatedMs: refMs + 95 * 60_000,
        departureDelayMin: 15,
        arrivalDelayMin: 15,
      },
    });
    expect(official).toBeDefined();
    expect(official!.source).toBe('airlabs');
    expect(official!.departureActualMs).toBe(refMs - 75 * 60_000);
    expect(official!.arrivalEstimatedMs).toBe(refMs + 95 * 60_000);
    expect(official!.arrivalDelayMin).toBe(15);
    expect(official!.remainingMinutes).toBe(95);
    expect(official!.progressRatio).toBeGreaterThan(0.35);
  });
});
