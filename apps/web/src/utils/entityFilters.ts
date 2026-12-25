import type { BinaryEntityRecord } from '@meridian/shared';
import type { SatelliteMeta } from '../workers/sgp4Propagator';

export interface EntityFilters {
  /** Satellite group filter ('ALL', 'STARLINK', 'STATIONS', 'EARTH-OBS', 'GPS', 'GALILEO', 'GEO', etc.). */
  satelliteGroup: string;
  /** Minimum flight altitude in meters (0 = all altitudes; e.g. 10000 = >= 10,000 m). */
  minFlightAltitudeM: number;
  /** Case-insensitive search query matching callsign, name, NORAD ID, ICAO24, or MMSI. */
  searchQuery: string;
}

export interface EntityLabelInfo {
  callsign?: string;
  name?: string;
}

export interface SearchMatchItem {
  kind: 'satellite' | 'flights' | 'ships';
  id: number;
  label: string;
  detail: string;
}

export const SATELLITE_GROUP_OPTIONS = Object.freeze([
  'ALL',
  'STARLINK',
  'STATIONS',
  'EARTH-OBS',
  'GPS',
  'GALILEO',
  'GEO',
] as const);

export const FLIGHT_ALTITUDE_PRESETS = Object.freeze([
  { label: 'ALL', meters: 0 },
  { label: '>= 5 km', meters: 5_000 },
  { label: '>= 10 km', meters: 10_000 },
  { label: '>= 12 km', meters: 12_000 },
] as const);

export const DEFAULT_ENTITY_FILTERS: EntityFilters = Object.freeze({
  satelliteGroup: 'ALL',
  minFlightAltitudeM: 0,
  searchQuery: '',
});

export function hasActiveEntityFilters(filters: EntityFilters): boolean {
  const group = filters.satelliteGroup.trim().toUpperCase();
  return (
    (group.length > 0 && group !== 'ALL') ||
    filters.minFlightAltitudeM > 0 ||
    filters.searchQuery.trim().length > 0
  );
}

/**
 * Pure predicate checking whether a satellite matches the active group and search filters.
 */
export function matchesSatelliteFilter(
  sat: Pick<SatelliteMeta, 'noradId' | 'name' | 'group'>,
  filters: EntityFilters,
): boolean {
  const groupFilter = filters.satelliteGroup.trim().toUpperCase();
  if (groupFilter.length > 0 && groupFilter !== 'ALL') {
    const satGroup = sat.group.toUpperCase();
    const satName = sat.name.toUpperCase();
    if (satGroup !== groupFilter && !satName.includes(groupFilter)) {
      return false;
    }
  }

  const query = filters.searchQuery.trim().toLowerCase();
  if (query.length > 0) {
    const nameMatch = sat.name.toLowerCase().includes(query);
    const noradMatch = String(sat.noradId).includes(query);
    const groupMatch = sat.group.toLowerCase().includes(query);
    if (!nameMatch && !noradMatch && !groupMatch) {
      return false;
    }
  }

  return true;
}

/**
 * Pure predicate checking whether a flight matches minimum altitude and search query filters.
 */
export function matchesFlightFilter(
  record: Pick<BinaryEntityRecord, 'entityId' | 'alt'>,
  label: EntityLabelInfo | undefined,
  filters: EntityFilters,
): boolean {
  const minAlt = Number.isFinite(filters.minFlightAltitudeM) ? Math.max(0, filters.minFlightAltitudeM) : 0;
  if (minAlt > 0 && record.alt < minAlt) {
    return false;
  }

  const query = filters.searchQuery.trim().toLowerCase();
  if (query.length > 0) {
    const idStr = String(record.entityId);
    const hex = record.entityId.toString(16).toLowerCase().padStart(6, '0');
    const fallbackCallsign = `icao-${hex}`;
    const callsign = label?.callsign?.toLowerCase() ?? '';
    const name = label?.name?.toLowerCase() ?? '';

    if (
      !idStr.includes(query) &&
      !hex.includes(query) &&
      !fallbackCallsign.includes(query) &&
      !callsign.includes(query) &&
      !name.includes(query)
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Pure predicate checking whether a ship matches the active search query (MMSI, callsign, or vessel name).
 */
export function matchesShipFilter(
  record: Pick<BinaryEntityRecord, 'entityId'>,
  label: EntityLabelInfo | undefined,
  filters: EntityFilters,
): boolean {
  const query = filters.searchQuery.trim().toLowerCase();
  if (query.length === 0) return true;

  const mmsi = String(record.entityId);
  const fallbackLabel = `mmsi-${mmsi}`;
  const callsign = label?.callsign?.toLowerCase() ?? '';
  const name = label?.name?.toLowerCase() ?? '';

  return (
    mmsi.includes(query) ||
    fallbackLabel.includes(query) ||
    callsign.includes(query) ||
    name.includes(query)
  );
}

export function filterSatellites<T extends Pick<SatelliteMeta, 'noradId' | 'name' | 'group'>>(
  satellites: readonly T[],
  filters: EntityFilters,
): T[] {
  return satellites.filter((sat) => matchesSatelliteFilter(sat, filters));
}

export function filterFlights<T extends Pick<BinaryEntityRecord, 'entityId' | 'alt'>>(
  flights: readonly T[],
  labels: ReadonlyMap<number, EntityLabelInfo>,
  filters: EntityFilters,
): T[] {
  return flights.filter((f) => matchesFlightFilter(f, labels.get(f.entityId), filters));
}

export function filterShips<T extends Pick<BinaryEntityRecord, 'entityId'>>(
  ships: readonly T[],
  labels: ReadonlyMap<number, EntityLabelInfo>,
  filters: EntityFilters,
): T[] {
  return ships.filter((s) => matchesShipFilter(s, labels.get(s.entityId), filters));
}
