import type { EarthquakeEvent } from '@meridian/shared';

/**
 * Bundled offline-first USGS-compatible earthquake events used when the backend
 * `/api/earthquakes` endpoint is unreachable or before initial fetch resolves.
 */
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
