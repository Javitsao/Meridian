import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENTITY_FILTERS,
  filterFlights,
  filterSatellites,
  filterShips,
  matchesCableSearch,
  matchesEarthquakeSearch,
  matchesFlightFilter,
  matchesSatelliteFilter,
  matchesShipFilter,
  type EntityLabelInfo,
} from './entityFilters';

describe('Entity Filter Predicates — Satellite Group, Flight Min Altitude & Unified Search (AC-16)', () => {
  const satellites = [
    { noradId: 25544, name: 'ISS (ZARYA)', group: 'STATIONS' },
    { noradId: 44713, name: 'STARLINK-1007', group: 'STARLINK' },
    { noradId: 44714, name: 'STARLINK-1008', group: 'STARLINK' },
    { noradId: 43013, name: 'NOAA 20 (JPSS-1)', group: 'EARTH-OBS' },
    { noradId: 24876, name: 'GPS BIIR-2 (PRN 13)', group: 'GPS' },
  ];

  const flights = [
    { entityId: 0x899001, alt: 8_500 },
    { entityId: 0x899002, alt: 10_000 },
    { entityId: 0x899003, alt: 12_400 },
  ];
  const flightLabels = new Map<number, EntityLabelInfo>([
    [0x899001, { callsign: 'EVA101', name: 'EVA101 Commercial' }],
    [0x899002, { callsign: 'ANA202', name: 'ANA202 Commercial' }],
    [0x899003, { callsign: 'BAW303', name: 'BAW303 Commercial' }],
  ]);

  const ships = [
    { entityId: 987_654_321 },
    { entityId: 416_123_456 },
  ];
  const shipLabels = new Map<number, EntityLabelInfo>([
    [987_654_321, { callsign: 'M654321', name: 'EVER VOYAGER 102' }],
    [416_123_456, { callsign: 'M123456', name: 'MAERSK VOYAGER 101' }],
  ]);

  it('filters satellites accurately by group/name (e.g., STARLINK) and NORAD ID search', () => {
    expect(filterSatellites(satellites, DEFAULT_ENTITY_FILTERS)).toHaveLength(5);

    const starlinkOnly = filterSatellites(satellites, {
      ...DEFAULT_ENTITY_FILTERS,
      satelliteGroup: 'STARLINK',
    });
    expect(starlinkOnly.map((s) => s.noradId)).toEqual([44713, 44714]);

    const noradSearch = filterSatellites(satellites, {
      ...DEFAULT_ENTITY_FILTERS,
      searchQuery: '25544',
    });
    expect(noradSearch.map((s) => s.noradId)).toEqual([25544]);

    // Combined group + search intersection
    expect(
      matchesSatelliteFilter(satellites[1]!, {
        satelliteGroup: 'STARLINK',
        minFlightAltitudeM: 0,
        searchQuery: '1007',
      }),
    ).toBe(true);
    expect(
      matchesSatelliteFilter(satellites[2]!, {
        satelliteGroup: 'STARLINK',
        minFlightAltitudeM: 0,
        searchQuery: '1007',
      }),
    ).toBe(false);
  });

  it('filters flights accurately by minimum altitude (>= 10,000 m) and callsign/ICAO24 search', () => {
    const highAlt = filterFlights(flights, flightLabels, {
      ...DEFAULT_ENTITY_FILTERS,
      minFlightAltitudeM: 10_000,
    });
    expect(highAlt.map((f) => f.entityId)).toEqual([0x899002, 0x899003]);

    const byCallsign = filterFlights(flights, flightLabels, {
      ...DEFAULT_ENTITY_FILTERS,
      searchQuery: 'eva101',
    });
    expect(byCallsign.map((f) => f.entityId)).toEqual([0x899001]);

    // Hex ICAO24 matching works even without metadata label
    expect(
      matchesFlightFilter({ entityId: 0x899003, alt: 12_400 }, undefined, {
        ...DEFAULT_ENTITY_FILTERS,
        searchQuery: '899003',
      }),
    ).toBe(true);

    // Combined altitude + callsign filter excludes low-altitude match
    expect(
      matchesFlightFilter(flights[0]!, flightLabels.get(0x899001), {
        satelliteGroup: 'ALL',
        minFlightAltitudeM: 10_000,
        searchQuery: 'EVA101',
      }),
    ).toBe(false);
  });

  it('filters ships accurately by 9-digit MMSI, callsign, or vessel name', () => {
    expect(filterShips(ships, shipLabels, DEFAULT_ENTITY_FILTERS)).toHaveLength(2);

    const byMmsi = filterShips(ships, shipLabels, {
      ...DEFAULT_ENTITY_FILTERS,
      searchQuery: '987654321',
    });
    expect(byMmsi.map((s) => s.entityId)).toEqual([987_654_321]);

    const byName = filterShips(ships, shipLabels, {
      ...DEFAULT_ENTITY_FILTERS,
      searchQuery: 'maersk',
    });
    expect(byName.map((s) => s.entityId)).toEqual([416_123_456]);

    expect(
      matchesShipFilter({ entityId: 987_654_321 }, undefined, {
        ...DEFAULT_ENTITY_FILTERS,
        searchQuery: '987654',
      }),
    ).toBe(true);
  });

  it('matches submarine cables and earthquakes cleanly in unified search predicates', () => {
    const cable = { id: 'asia-pacific-gateway-apg', name: 'Asia Pacific Gateway (APG)' };
    expect(matchesCableSearch(cable, 'APG')).toBe(true);
    expect(matchesCableSearch(cable, 'pacific-gateway')).toBe(true);
    expect(matchesCableSearch(cable, 'transatlantic')).toBe(false);
    expect(matchesCableSearch(cable, '   ')).toBe(false);

    const quake = {
      id: 'us7000m9g4',
      place: '15 km S of Hualien City, Taiwan',
      magnitude: 7.4,
    };
    expect(matchesEarthquakeSearch(quake, 'hualien')).toBe(true);
    expect(matchesEarthquakeSearch(quake, '花蓮')).toBe(true);
    expect(matchesEarthquakeSearch(quake, '台灣')).toBe(true);
    expect(matchesCableSearch(cable, '太平洋')).toBe(true);
    expect(matchesEarthquakeSearch(quake, 'M7.4')).toBe(true);
    expect(matchesEarthquakeSearch(quake, 'M 7')).toBe(true);
    expect(matchesEarthquakeSearch(quake, 'us7000m9g4')).toBe(true);
    expect(matchesEarthquakeSearch(quake, 'Iceland')).toBe(false);
    expect(matchesEarthquakeSearch(quake, '')).toBe(false);
  });
});
