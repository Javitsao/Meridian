import {
  BINARY_PROTOCOL_VERSION,
  EARTH_RADIUS_KM,
  degToRad,
  lookupAircraftModelByIcao,
  lookupAirlineByCallsign,
  normalizeDegrees360,
  normalizeLongitudeDeg,
  radToDeg,
  type BinaryEntityRecord,
  type EarthquakeEvent,
  type EntityMetadata,
  type FlightAirportInfo,
  type TelemetryFrame,
} from '@meridian/shared';

/**
 * Compact embedded fallback TLE catalog used only when neither upstream CelesTrak,
 * local disk cache, nor apps/web/public/data/satellites.tle is available.
 */
export const INLINE_FALLBACK_TLE_TEXT = `ISS (ZARYA)
1 25544U 98067A   26360.00000000  .00001200  00000-0  10000-4 0  9995
2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49815350000018
CSS (TIANHE)
1 48274U 21035A   26360.00000000  .00001200  00000-0  10000-4 0  9998
2 48274  41.4744 112.3180 0005200  84.1200 195.4400 15.59520000000019
HST
1 20580U 90037B   26360.00000000  .00001200  00000-0  10000-4 0  9999
2 20580  28.4692 318.1450 0002600 210.4500  62.1200 15.10950000000018
FORMOSAT-5
1 42920U 17049A   26360.00000000  .00001200  00000-0  10000-4 0  9990
2 42920  98.2800 294.1200 0001500  92.3000 267.8000 14.51450000000012
NOAA 20 (JPSS-1)
1 43013U 17073A   26360.00000000  .00001200  00000-0  10000-4 0  9995
2 43013  98.7420 326.5500 0001400  78.2000 281.9000 14.19560000000011
GPS BIIR-2 (PRN 13)
1 24876U 97035A   26360.00000000  .00001200  00000-0  10000-4 0  9994
2 24876  55.0200 145.2000 0003200  44.1000 315.9000  2.00563500000013
GALILEO-FM1
1 37846U 11060A   26360.00000000  .00001200  00000-0  10000-4 0  9991
2 37846  56.0400  22.8000 0002400  30.5000 110.2000  1.70475000000015
GOES 18
1 51850U 22021A   26360.00000000  .00001200  00000-0  10000-4 0  9996
2 51850   0.0450  84.1000 0001500 120.0000 145.0000  1.00271000000017
HIMAWARI-9
1 41836U 16064A   26360.00000000  .00001200  00000-0  10000-4 0  9996
2 41836   0.0350 210.4000 0001400  45.0000 290.0000  1.00270000000018
`;

export function countTleSatellites(tleText: string): number {
  const lines = tleText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  let count = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i]!.startsWith('1 ') && lines[i + 1]!.startsWith('2 ')) {
      count += 1;
      i += 1;
    }
  }
  return count;
}

export function createFallbackEarthquakes(referenceMs: number = Date.now()): EarthquakeEvent[] {
  return [
    {
      id: 'meridian-eq-001',
      lat: 23.81,
      lon: 121.65,
      depthKm: 18.4,
      magnitude: 5.4,
      place: '14 km SE of Hualien City, Taiwan',
      timeMs: referenceMs - 18 * 60_000,
    },
    {
      id: 'meridian-eq-002',
      lat: 37.75,
      lon: 141.62,
      depthKm: 42.0,
      magnitude: 5.8,
      place: '58 km E of Namie, Japan',
      timeMs: referenceMs - 45 * 60_000,
    },
    {
      id: 'meridian-eq-003',
      lat: -33.04,
      lon: -71.92,
      depthKm: 31.2,
      magnitude: 5.1,
      place: '29 km W of Valparaiso, Chile',
      timeMs: referenceMs - 95 * 60_000,
    },
    {
      id: 'meridian-eq-004',
      lat: 51.88,
      lon: -176.65,
      depthKm: 26.5,
      magnitude: 4.9,
      place: 'Adak, Aleutian Islands, Alaska',
      timeMs: referenceMs - 140 * 60_000,
    },
    {
      id: 'meridian-eq-005',
      lat: -2.18,
      lon: 100.34,
      depthKm: 35.0,
      magnitude: 5.6,
      place: '84 km SSW of Padang, Indonesia',
      timeMs: referenceMs - 210 * 60_000,
    },
    {
      id: 'meridian-eq-006',
      lat: 35.77,
      lon: -117.59,
      depthKm: 9.8,
      magnitude: 4.2,
      place: '18 km NE of Ridgecrest, California',
      timeMs: referenceMs - 275 * 60_000,
    },
    {
      id: 'meridian-eq-007',
      lat: 38.22,
      lon: 37.98,
      depthKm: 12.1,
      magnitude: 4.7,
      place: '22 km W of Malatya, Turkey',
      timeMs: referenceMs - 340 * 60_000,
    },
    {
      id: 'meridian-eq-008',
      lat: -30.12,
      lon: -177.84,
      depthKm: 52.0,
      magnitude: 6.1,
      place: 'Kermadec Islands, New Zealand',
      timeMs: referenceMs - 420 * 60_000,
    },
    {
      id: 'meridian-eq-009',
      lat: 63.89,
      lon: -22.43,
      depthKm: 6.2,
      magnitude: 3.9,
      place: '4 km N of Grindavik, Iceland',
      timeMs: referenceMs - 510 * 60_000,
    },
    {
      id: 'meridian-eq-010',
      lat: -19.82,
      lon: -174.12,
      depthKm: 22.0,
      magnitude: 5.3,
      place: '65 km ENE of Pangai, Tonga',
      timeMs: referenceMs - 620 * 60_000,
    },
  ];
}

interface CorridorDef {
  lat: number;
  lon: number;
  heading: number;
  spreadLat: number;
  spreadLon: number;
  originCountry: string;
  callsignPrefix: string;
  routeOrigin?: FlightAirportInfo;
  routeDestination?: FlightAirportInfo;
}

const FLIGHT_CORRIDORS: readonly CorridorDef[] = [
  {
    lat: 25.08,
    lon: 121.23,
    heading: 52,
    spreadLat: 8,
    spreadLon: 12,
    originCountry: 'Taiwan',
    callsignPrefix: 'EVA',
    routeOrigin: { iata: 'TPE', icao: 'RCTP', city: 'Taipei', lat: 25.0777, lon: 121.2328 },
    routeDestination: { iata: 'NRT', icao: 'RJAA', city: 'Tokyo', lat: 35.7647, lon: 140.3864 },
  },
  {
    lat: 35.55,
    lon: 139.78,
    heading: 68,
    spreadLat: 10,
    spreadLon: 18,
    originCountry: 'Japan',
    callsignPrefix: 'ANA',
    routeOrigin: { iata: 'HND', icao: 'RJTT', city: 'Tokyo', lat: 35.5523, lon: 139.7797 },
    routeDestination: { iata: 'SFO', icao: 'KSFO', city: 'San Francisco', lat: 37.6188, lon: -122.3754 },
  },
  {
    lat: 38.0,
    lon: 179.4,
    heading: 82,
    spreadLat: 6,
    spreadLon: 1.5,
    originCountry: 'United States',
    callsignPrefix: 'UAL',
    routeOrigin: { iata: 'NRT', icao: 'RJAA', city: 'Tokyo', lat: 35.7647, lon: 140.3864 },
    routeDestination: { iata: 'SFO', icao: 'KSFO', city: 'San Francisco', lat: 37.6188, lon: -122.3754 },
  },
  {
    lat: 51.47,
    lon: -0.45,
    heading: 285,
    spreadLat: 10,
    spreadLon: 16,
    originCountry: 'United Kingdom',
    callsignPrefix: 'BAW',
    routeOrigin: { iata: 'LHR', icao: 'EGLL', city: 'London', lat: 51.4706, lon: -0.4619 },
    routeDestination: { iata: 'JFK', icao: 'KJFK', city: 'New York', lat: 40.6398, lon: -73.7789 },
  },
  {
    lat: 50.03,
    lon: 8.57,
    heading: 125,
    spreadLat: 10,
    spreadLon: 14,
    originCountry: 'Germany',
    callsignPrefix: 'DLH',
    routeOrigin: { iata: 'FRA', icao: 'EDDF', city: 'Frankfurt', lat: 50.0333, lon: 8.5706 },
    routeDestination: { iata: 'DXB', icao: 'OMDB', city: 'Dubai', lat: 25.2528, lon: 55.3644 },
  },
  {
    lat: 40.64,
    lon: -73.78,
    heading: 62,
    spreadLat: 12,
    spreadLon: 20,
    originCountry: 'United States',
    callsignPrefix: 'DAL',
    routeOrigin: { iata: 'JFK', icao: 'KJFK', city: 'New York', lat: 40.6398, lon: -73.7789 },
    routeDestination: { iata: 'LHR', icao: 'EGLL', city: 'London', lat: 51.4706, lon: -0.4619 },
  },
  {
    lat: 33.94,
    lon: -118.4,
    heading: 292,
    spreadLat: 10,
    spreadLon: 16,
    originCountry: 'United States',
    callsignPrefix: 'AAL',
    routeOrigin: { iata: 'LAX', icao: 'KLAX', city: 'Los Angeles', lat: 33.9425, lon: -118.4081 },
    routeDestination: { iata: 'HND', icao: 'RJTT', city: 'Tokyo', lat: 35.5523, lon: 139.7797 },
  },
  {
    lat: 1.36,
    lon: 103.99,
    heading: 155,
    spreadLat: 10,
    spreadLon: 14,
    originCountry: 'Singapore',
    callsignPrefix: 'SIA',
    routeOrigin: { iata: 'SIN', icao: 'WSSS', city: 'Singapore', lat: 1.3502, lon: 103.9944 },
    routeDestination: { iata: 'SYD', icao: 'YSSY', city: 'Sydney', lat: -33.9461, lon: 151.1772 },
  },
  {
    lat: 25.25,
    lon: 55.36,
    heading: 305,
    spreadLat: 12,
    spreadLon: 16,
    originCountry: 'United Arab Emirates',
    callsignPrefix: 'UAE',
    routeOrigin: { iata: 'DXB', icao: 'OMDB', city: 'Dubai', lat: 25.2528, lon: 55.3644 },
    routeDestination: { iata: 'LHR', icao: 'EGLL', city: 'London', lat: 51.4706, lon: -0.4619 },
  },
  {
    lat: -33.94,
    lon: 151.18,
    heading: 330,
    spreadLat: 10,
    spreadLon: 14,
    originCountry: 'Australia',
    callsignPrefix: 'QFA',
    routeOrigin: { iata: 'SYD', icao: 'YSSY', city: 'Sydney', lat: -33.9461, lon: 151.1772 },
    routeDestination: { iata: 'SIN', icao: 'WSSS', city: 'Singapore', lat: 1.3502, lon: 103.9944 },
  },
  {
    lat: -23.43,
    lon: -46.47,
    heading: 35,
    spreadLat: 12,
    spreadLon: 14,
    originCountry: 'Brazil',
    callsignPrefix: 'LAN',
    routeOrigin: { iata: 'GRU', icao: 'SBGR', city: 'Sao Paulo', lat: -23.4356, lon: -46.4731 },
    routeDestination: { iata: 'MIA', icao: 'KMIA', city: 'Miami', lat: 25.7932, lon: -80.2906 },
  },
  {
    lat: 37.46,
    lon: 126.44,
    heading: 240,
    spreadLat: 8,
    spreadLon: 10,
    originCountry: 'South Korea',
    callsignPrefix: 'KAL',
    routeOrigin: { iata: 'ICN', icao: 'RKSI', city: 'Seoul', lat: 37.4691, lon: 126.4505 },
    routeDestination: { iata: 'TPE', icao: 'RCTP', city: 'Taipei', lat: 25.0777, lon: 121.2328 },
  },
];

const SHIP_CORRIDORS: readonly CorridorDef[] = [
  { lat: 24.1, lon: 119.8, heading: 28, spreadLat: 4, spreadLon: 3, originCountry: 'Taiwan', callsignPrefix: 'EVER' },
  { lat: 1.9, lon: 102.6, heading: 315, spreadLat: 3, spreadLon: 4, originCountry: 'Singapore', callsignPrefix: 'MAERSK' },
  { lat: 14.5, lon: 114.8, heading: 38, spreadLat: 8, spreadLon: 6, originCountry: 'Panama', callsignPrefix: 'COSCO' },
  { lat: 50.4, lon: -1.5, heading: 245, spreadLat: 2.5, spreadLon: 6, originCountry: 'United Kingdom', callsignPrefix: 'MSC' },
  { lat: 35.8, lon: 15.2, heading: 105, spreadLat: 3, spreadLon: 10, originCountry: 'Malta', callsignPrefix: 'CMA' },
  { lat: 31.4, lon: 32.4, heading: 168, spreadLat: 4, spreadLon: 2, originCountry: 'Liberia', callsignPrefix: 'HAPAG' },
  { lat: 36.2, lon: 179.7, heading: 92, spreadLat: 5, spreadLon: 0.8, originCountry: 'Japan', callsignPrefix: 'ONE' },
  { lat: 41.5, lon: -42.0, heading: 76, spreadLat: 8, spreadLon: 16, originCountry: 'Marshall Islands', callsignPrefix: 'NORDIC' },
  { lat: 9.2, lon: -79.8, heading: 310, spreadLat: 4, spreadLon: 5, originCountry: 'Panama', callsignPrefix: 'PACIFIC' },
  { lat: -35.2, lon: 19.5, heading: 295, spreadLat: 4, spreadLon: 8, originCountry: 'Norway', callsignPrefix: 'CAPE' },
];

const FLIGHT_CATEGORIES = ['Heavy', 'Large', 'Medium'] as const;
const FLIGHT_AIRCRAFT_TYPES = ['B77W', 'A359', 'B789', 'A333', 'B738', 'A321'] as const;
const SHIP_CATEGORIES = [
  'Container Ship',
  'Bulk Carrier',
  'Oil Tanker',
  'LNG Carrier',
  'General Cargo',
] as const;
const SHIP_DESTINATIONS = [
  'KAOHSIUNG',
  'SINGAPORE',
  'TOKYO',
  'ROTTERDAM',
  'BUSAN',
  'SHANGHAI',
  'LOS ANGELES',
  'SUEZ',
] as const;

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * Advance a geodetic coordinate along a constant initial bearing on a spherical Earth.
 */
function advanceGeodetic(
  latDeg: number,
  lonDeg: number,
  headingDeg: number,
  distanceKm: number,
): { lat: number; lon: number } {
  const angularDist = distanceKm / EARTH_RADIUS_KM;
  const lat1 = degToRad(latDeg);
  const lon1 = degToRad(lonDeg);
  const bearing = degToRad(headingDeg);

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinD = Math.sin(angularDist);
  const cosD = Math.cos(angularDist);

  const sinLat2 = Math.max(-1, Math.min(1, sinLat1 * cosD + cosLat1 * sinD * Math.cos(bearing)));
  const lat2 = Math.asin(sinLat2);
  const lon2 =
    lon1 +
    Math.atan2(Math.sin(bearing) * sinD * cosLat1, cosD - sinLat1 * Math.sin(lat2));

  const nextLat = Math.max(-84, Math.min(84, radToDeg(lat2)));
  const nextLon = normalizeLongitudeDeg(radToDeg(lon2));
  return { lat: nextLat, lon: nextLon };
}

export interface BundledReplayDataset {
  flightFrames: TelemetryFrame[];
  shipFrames: TelemetryFrame[];
  flightMetadata: Map<number, EntityMetadata>;
  shipMetadata: Map<number, EntityMetadata>;
}

export interface BundledReplayOptions {
  baseTimestampMs?: number;
  flightCount?: number;
  shipCount?: number;
  flightFrameCount?: number;
  shipFrameCount?: number;
  flightStepMs?: number;
  shipStepMs?: number;
}

/**
 * Generate a deterministic, offline-first multi-frame flight and maritime replay
 * dataset covering major global corridors, antimeridian crossings, 24-bit ICAO24 IDs,
 * and 9-digit ship MMSIs.
 */
export function generateBundledReplayDataset(
  options: BundledReplayOptions = {},
): BundledReplayDataset {
  const baseTimestampMs = options.baseTimestampMs ?? Date.UTC(2026, 11, 26, 0, 0, 0);
  const flightCount = options.flightCount ?? 320;
  const shipCount = options.shipCount ?? 320;
  const flightFrameCount = Math.max(2, options.flightFrameCount ?? 30);
  const shipFrameCount = Math.max(2, options.shipFrameCount ?? 60);
  const flightStepMs = options.flightStepMs ?? 10_000;
  const shipStepMs = options.shipStepMs ?? 5_000;

  const rand = createSeededRng(20261226);

  const baseFlights: EntityMetadata[] = [];
  const flightMetadata = new Map<number, EntityMetadata>();

  for (let i = 0; i < flightCount; i++) {
    const corridor = FLIGHT_CORRIDORS[i % FLIGHT_CORRIDORS.length]!;
    // Deterministic 24-bit ICAO24 unsigned integer
    const entityId = 0x899001 + i;
    const lat = Math.max(-75, Math.min(75, corridor.lat + (rand() - 0.5) * corridor.spreadLat));
    const lon = normalizeLongitudeDeg(corridor.lon + (rand() - 0.5) * corridor.spreadLon);
    const heading = normalizeDegrees360(corridor.heading + (rand() - 0.5) * 35);
    const alt = Math.round(8_200 + rand() * 4_400);
    const speed = Math.round((215 + rand() * 55) * 10) / 10;
    const flightNum = String(100 + ((i * 7) % 899));
    const callsign = `${corridor.callsignPrefix}${flightNum}`;
    const airlineMatch = lookupAirlineByCallsign(callsign);
    const category = FLIGHT_CATEGORIES[i % FLIGHT_CATEGORIES.length]!;
    const aircraftType = FLIGHT_AIRCRAFT_TYPES[i % FLIGHT_AIRCRAFT_TYPES.length]!;
    const aircraftModel = lookupAircraftModelByIcao(aircraftType) ?? undefined;
    const verticalRateMs =
      i % 5 === 0 ? 4.2 : i % 5 === 3 ? -3.8 : Math.round((rand() - 0.5) * 1.2 * 10) / 10;
    const squawk = String(2100 + ((i * 37) % 5500)).padStart(4, '0');

    const meta: EntityMetadata = {
      id: entityId,
      entityId,
      layer: 'flights',
      callsign,
      name: `${callsign} Commercial`,
      originCountry: corridor.originCountry,
      category,
      airline: airlineMatch?.ref.en,
      airlineIcao: airlineMatch?.ref.icao,
      airlineIata: airlineMatch?.ref.iata,
      flightNumber: airlineMatch?.flightNumber,
      routeOrigin: corridor.routeOrigin,
      routeDestination: corridor.routeDestination,
      aircraftType,
      aircraftModel,
      verticalRateMs,
      baroAltitudeM: alt,
      geoAltitudeM: Math.round(alt + 140),
      squawk,
      onGround: false,
      lat,
      lon,
      alt,
      heading,
      speed,
      lastSeenMs: baseTimestampMs,
    };
    baseFlights.push(meta);
    flightMetadata.set(entityId, meta);
  }

  const baseShips: EntityMetadata[] = [];
  const shipMetadata = new Map<number, EntityMetadata>();

  for (let i = 0; i < shipCount; i++) {
    const corridor = SHIP_CORRIDORS[i % SHIP_CORRIDORS.length]!;
    // Deterministic 9-digit MMSI values (strictly > 100,000,000 to verify uint32 precision)
    const entityId = i === 0 ? 416_123_456 : i === 1 ? 987_654_321 : 416_000_100 + i * 137;
    const lat = Math.max(-70, Math.min(70, corridor.lat + (rand() - 0.5) * corridor.spreadLat));
    const lon = normalizeLongitudeDeg(corridor.lon + (rand() - 0.5) * corridor.spreadLon);
    const heading = normalizeDegrees360(corridor.heading + (rand() - 0.5) * 28);
    const speed = Math.round((4.5 + rand() * 7.5) * 10) / 10;
    const shipSuffix = String(101 + i);
    const name = `${corridor.callsignPrefix} VOYAGER ${shipSuffix}`;
    const callsign = `M${String(entityId).slice(-6)}`;
    const category = SHIP_CATEGORIES[i % SHIP_CATEGORIES.length]!;
    const destination = SHIP_DESTINATIONS[i % SHIP_DESTINATIONS.length]!;
    const lengthM = Math.round(180 + (i % 6) * 38);
    const beamM = Math.round(28 + (i % 5) * 6);
    const draughtM = Math.round((9.2 + (i % 5) * 1.4) * 10) / 10;

    const meta: EntityMetadata = {
      id: entityId,
      entityId,
      layer: 'ships',
      callsign,
      name,
      originCountry: corridor.originCountry,
      category,
      destination,
      lengthM,
      beamM,
      draughtM,
      navStatus: 'Under way using engine',
      lat,
      lon,
      alt: 0,
      heading,
      speed,
      lastSeenMs: baseTimestampMs,
    };
    baseShips.push(meta);
    shipMetadata.set(entityId, meta);
  }

  const flightFrames: TelemetryFrame[] = [];
  for (let f = 0; f < flightFrameCount; f++) {
    const timestampMs = baseTimestampMs + f * flightStepMs;
    const elapsedSec = (f * flightStepMs) / 1000;
    const entities: BinaryEntityRecord[] = baseFlights.map((flight) => {
      const distanceKm = (flight.speed * elapsedSec) / 1000;
      const pos =
        distanceKm > 0
          ? advanceGeodetic(flight.lat, flight.lon, flight.heading, distanceKm)
          : { lat: flight.lat, lon: flight.lon };
      const altDelta = (flight.verticalRateMs ?? 0) * elapsedSec;
      const stepAlt = Math.max(1_500, Math.min(13_500, Math.round(flight.alt + altDelta)));
      return {
        entityId: flight.entityId,
        lat: pos.lat,
        lon: pos.lon,
        alt: stepAlt,
        heading: flight.heading,
        speed: flight.speed,
      };
    });
    flightFrames.push({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs,
      entities,
    });
  }

  const shipFrames: TelemetryFrame[] = [];
  for (let f = 0; f < shipFrameCount; f++) {
    const timestampMs = baseTimestampMs + f * shipStepMs;
    const elapsedSec = (f * shipStepMs) / 1000;
    const entities: BinaryEntityRecord[] = baseShips.map((ship) => {
      // Slightly scale replay visual drift only by real speed (kept physically accurate)
      const distanceKm = (ship.speed * elapsedSec) / 1000;
      const pos =
        distanceKm > 0
          ? advanceGeodetic(ship.lat, ship.lon, ship.heading, distanceKm)
          : { lat: ship.lat, lon: ship.lon };
      return {
        entityId: ship.entityId,
        lat: pos.lat,
        lon: pos.lon,
        alt: 0,
        heading: ship.heading,
        speed: ship.speed,
      };
    });
    shipFrames.push({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'ships',
      timestampMs,
      entities,
    });
  }

  return {
    flightFrames,
    shipFrames,
    flightMetadata,
    shipMetadata,
  };
}
