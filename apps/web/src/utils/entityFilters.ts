import type { BinaryEntityRecord, EarthquakeEvent, SubmarineCableSummary } from '@meridian/shared';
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

export type SearchMatchKind = 'satellite' | 'flights' | 'ships' | 'cables' | 'earthquakes';

export interface SearchMatchItem {
  kind: SearchMatchKind;
  id: number | string;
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

const LOCALIZED_SEARCH_ALIASES: Readonly<Record<string, readonly string[]>> = {
  花蓮: ['hualien'],
  花莲: ['hualien'],
  花東: ['hualien', 'taitung'],
  花东: ['hualien', 'taitung'],
  台灣: ['taiwan'],
  臺灣: ['taiwan'],
  台湾: ['taiwan'],
  台北: ['taipei'],
  臺北: ['taipei'],
  高雄: ['kaohsiung'],
  台中: ['taichung'],
  臺中: ['taichung'],
  台南: ['tainan'],
  臺南: ['tainan'],
  台東: ['taitung'],
  臺東: ['taitung'],
  宜蘭: ['yilan'],
  宜兰: ['yilan'],
  澎湖: ['penghu'],
  金門: ['kinmen'],
  金门: ['kinmen'],
  馬祖: ['matsu'],
  马祖: ['matsu'],
  日本: ['japan'],
  東京: ['tokyo'],
  东京: ['tokyo'],
  大阪: ['osaka'],
  沖繩: ['okinawa'],
  冲绳: ['okinawa'],
  北海道: ['hokkaido'],
  菲律賓: ['philippines'],
  菲律宾: ['philippines'],
  印尼: ['indonesia'],
  馬來西亞: ['malaysia'],
  马来西亚: ['malaysia'],
  新加坡: ['singapore'],
  香港: ['hong kong'],
  中國: ['china'],
  中国: ['china'],
  韓國: ['korea'],
  韩国: ['korea'],
  太平洋: ['pacific'],
  大西洋: ['atlantic'],
  印度洋: ['indian'],
  亞太: ['asia pacific', 'asia-pacific'],
  亚太: ['asia pacific', 'asia-pacific'],
  跨太平洋: ['trans-pacific', 'transpacific'],
  夏威夷: ['hawaii'],
  阿拉斯加: ['alaska'],
  加州: ['california'],
  智利: ['chile'],
  秘魯: ['peru'],
  秘鲁: ['peru'],
  墨西哥: ['mexico'],
  紐西蘭: ['new zealand'],
  新西兰: ['new zealand'],
  澳洲: ['australia'],
  澳大利亚: ['australia'],
  英國: ['united kingdom'],
  英国: ['united kingdom'],
  倫敦: ['london'],
  伦敦: ['london'],
  美國: ['united states', 'usa'],
  美国: ['united states', 'usa'],
  土耳其: ['turkey', 'turkiye'],
  希臘: ['greece'],
  希腊: ['greece'],
  義大利: ['italy'],
  意大利: ['italy'],
  法國: ['france'],
  法国: ['france'],
  冰島: ['iceland'],
  冰岛: ['iceland'],
  東加: ['tonga'],
  汤加: ['tonga'],
  斐濟: ['fiji'],
  斐济: ['fiji'],
};

/**
 * Expand a search query with bilingual region/place aliases so Chinese/Japanese users
 * searching "花蓮", "台灣", "日本", "太平洋" match English USGS/TeleGeography names.
 */
export function expandSearchTerms(searchQuery: string): string[] {
  const query = searchQuery.trim().toLowerCase();
  if (query.length === 0) return [];
  const terms = new Set<string>([query]);
  for (const [alias, mapped] of Object.entries(LOCALIZED_SEARCH_ALIASES)) {
    if (query.includes(alias.toLowerCase())) {
      for (const m of mapped) terms.add(m);
    }
  }
  return Array.from(terms);
}

/**
 * Pure predicate checking whether a submarine cable matches the active search query
 * (cable system name or slug ID, including bilingual place aliases).
 */
export function matchesCableSearch(
  cable: Pick<SubmarineCableSummary, 'id' | 'name'>,
  searchQuery: string,
): boolean {
  const terms = expandSearchTerms(searchQuery);
  if (terms.length === 0) return false;
  const nameLower = cable.name.toLowerCase();
  const idLower = cable.id.toLowerCase();
  return terms.some((t) => nameLower.includes(t) || idLower.includes(t));
}

/**
 * Pure predicate checking whether an earthquake event matches the active search query
 * (epicenter place, magnitude like "M7.4" / "7.4", event ID, or bilingual place alias).
 */
export function matchesEarthquakeSearch(
  event: Pick<EarthquakeEvent, 'id' | 'place' | 'magnitude'>,
  searchQuery: string,
): boolean {
  const terms = expandSearchTerms(searchQuery);
  if (terms.length === 0) return false;
  const placeLower = event.place.toLowerCase();
  const idLower = event.id.toLowerCase();
  const magLabel = `m${event.magnitude.toFixed(1)}`;
  const magSpaced = `m ${event.magnitude.toFixed(1)}`;
  return terms.some(
    (t) =>
      placeLower.includes(t) ||
      idLower.includes(t) ||
      magLabel.includes(t) ||
      magSpaced.includes(t),
  );
}
