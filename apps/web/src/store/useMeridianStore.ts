import {
  DEFAULT_RADAR_RADIUS_KM,
  QUALITY_PROFILES,
  isSurfaceMapStyle,
  type DataSourceOrigin,
  type EarthquakeEvent,
  type EntityMetadata,
  type EntityTrackPoint,
  type HistoryStatusResponse,
  type LockedTarget,
  type QualityOverride,
  type QualityTier,
  type RadarQueryResult,
  type SatelliteTelemetry,
  type ServerMode,
  type SubmarineCableDetailResponse,
  type SubmarineCableSummary,
  type SurfaceMapStyle,
  type TelemetryLayer,
} from '@meridian/shared';
import { create } from 'zustand';
import {
  isSupportedLocale,
  loadSavedLocale,
  persistLocale,
  type Locale,
} from '../i18n/translations';
import {
  DEFAULT_ENTITY_FILTERS,
  hasActiveEntityFilters,
  type EntityFilters,
  type SearchMatchItem,
} from '../utils/entityFilters';
import type { RadarEntityHit, SpatialRadarOutput } from '../utils/spatialRadar';
import { detectBrowserTimeZone, isValidTimeZone, normalizeTimeZone } from '../utils/timezone';

export type ConnectionStatus = 'offline' | 'connecting' | 'replay' | 'live';
export type TleSourceStatus = 'loading' | 'bundled' | 'cache' | 'fallback' | 'live';
export type TimeZoneMode = 'auto' | 'utc';
export type TimeZoneSource = 'system' | 'ip';

const MAP_STYLE_STORAGE_KEY = 'meridian.mapStyle';
const TIMEZONE_MODE_STORAGE_KEY = 'meridian.timeZoneMode';

function loadSavedTimeZoneMode(): TimeZoneMode {
  if (typeof window === 'undefined') return 'auto';
  try {
    const saved = window.localStorage?.getItem(TIMEZONE_MODE_STORAGE_KEY);
    if (saved === 'auto' || saved === 'utc') return saved;
    if (saved !== null) {
      window.localStorage?.removeItem(TIMEZONE_MODE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  return 'auto';
}

function persistTimeZoneMode(mode: TimeZoneMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(TIMEZONE_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

function loadSavedMapStyle(): SurfaceMapStyle {
  if (typeof window === 'undefined') return 'satellite';
  try {
    const saved = window.localStorage?.getItem(MAP_STYLE_STORAGE_KEY);
    if (isSurfaceMapStyle(saved)) return saved;
    if (saved !== null) {
      window.localStorage?.removeItem(MAP_STYLE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  return 'satellite';
}

function persistMapStyle(style: SurfaceMapStyle): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(MAP_STYLE_STORAGE_KEY, style);
  } catch {
    // Ignore storage errors
  }
}

export interface LayerVisibility {
  satellites: boolean;
  flights: boolean;
  ships: boolean;
  cables: boolean;
  earthquakes: boolean;
  clouds: boolean;
}

export interface SelectedEntityKey {
  layer: TelemetryLayer;
  entityId: number;
}

export interface VisibleLayerCounts {
  satellites: number;
  flights: number;
  ships: number;
}

export type TargetHiddenReason = 'layer' | 'filter' | null;

export interface HistoryCoverage {
  requestedMs: number;
  flightsAvailable: boolean;
  flightsSnapshotMs: number | null;
  flightCount: number;
  shipsAvailable: boolean;
  shipsSnapshotMs: number | null;
  shipCount: number;
  earthquakeSource: DataSourceOrigin | null;
  earthquakeCount: number;
}

export interface MeridianState {
  locale: Locale;
  timeZoneMode: TimeZoneMode;
  detectedTimeZone: string;
  timeZoneSource: TimeZoneSource;
  timeZoneLocation: string | null;
  fps: number;
  connectionStatus: ConnectionStatus;
  serverMode: ServerMode;
  feedSwitching: boolean;
  tleSource: TleSourceStatus;
  satelliteCount: number;
  flightCount: number;
  shipCount: number;
  visibleSatelliteCount: number;
  visibleFlightCount: number;
  visibleShipCount: number;
  cableCount: number;
  earthquakeCount: number;
  simTimeMs: number;
  liveClock: boolean;
  historicalMode: boolean;
  historicalLoading: boolean;
  historicalTargetMs: number | null;
  historyStatus: HistoryStatusResponse | null;
  historyCoverage: HistoryCoverage | null;
  timeScale: number;
  paused: boolean;
  dayNightEnabled: boolean;
  mapStyle: SurfaceMapStyle;
  activeTileZoom: number | null;
  layers: LayerVisibility;
  filters: EntityFilters;
  searchMatches: SearchMatchItem[];
  searchTotalCount: number;
  unfilteredSearchCount: number;
  selectedNoradId: number | null;
  selectedSatellite: SatelliteTelemetry | null;
  orbitSampleCount: number;
  selectedEntityKey: SelectedEntityKey | null;
  selectedEntity: EntityMetadata | null;
  selectedEntityTrack: EntityTrackPoint[];
  selectedEarthquake: EarthquakeEvent | null;
  selectedCable: SubmarineCableSummary | null;
  selectedTargetHiddenReason: TargetHiddenReason;
  lockedTarget: LockedTarget | null;
  radarArmed: boolean;
  radarRespectFilters: boolean;
  radarRadiusKm: number;
  radarFeedback: string | null;
  radarQuery: RadarQueryResult | null;
  radarSatelliteHits: RadarEntityHit[];
  radarFlightHits: RadarEntityHit[];
  radarShipHits: RadarEntityHit[];
  liveAnnouncement: string;
  qualityTier: QualityTier;
  qualityOverride: QualityOverride;
  qualityRevision: number;
  bloomEnabled: boolean;
  effectiveDprCap: number;
  autoDegraded: boolean;
  setLocale: (locale: Locale) => void;
  setTimeZoneMode: (mode: TimeZoneMode) => void;
  toggleTimeZoneMode: () => void;
  setDetectedTimeZone: (timeZone: string, source: TimeZoneSource, location?: string | null) => void;
  setFps: (fps: number) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setServerMode: (mode: ServerMode) => void;
  setFeedSwitching: (switching: boolean) => void;
  setTleSource: (source: TleSourceStatus) => void;
  setSatelliteCount: (count: number) => void;
  setFlightCount: (count: number) => void;
  setShipCount: (count: number) => void;
  setVisibleCounts: (counts: Partial<VisibleLayerCounts>) => void;
  setCableCount: (count: number) => void;
  setEarthquakeCount: (count: number) => void;
  setTimeScale: (scale: number) => void;
  setPaused: (paused: boolean) => void;
  togglePaused: () => void;
  setSimTimeMs: (simTimeMs: number) => void;
  advanceSimTime: (deltaRealMs: number) => void;
  resetToLiveTime: (nowMs?: number) => void;
  enterHistoricalTime: (targetMs: number, options?: { pause?: boolean }) => void;
  setHistoricalLoading: (loading: boolean) => void;
  setHistoryStatus: (status: HistoryStatusResponse | null) => void;
  setHistoryCoverage: (coverage: HistoryCoverage | null) => void;
  toggleLayer: (layer: keyof LayerVisibility) => void;
  setLayerVisible: (layer: keyof LayerVisibility, visible: boolean) => void;
  setDayNightEnabled: (enabled: boolean) => void;
  toggleDayNightEnabled: () => void;
  setMapStyle: (style: SurfaceMapStyle) => void;
  setActiveTileZoom: (zoom: number | null) => void;
  setSatelliteGroupFilter: (group: string) => void;
  setMinFlightAltitudeM: (altitudeM: number) => void;
  setSearchQuery: (query: string) => void;
  resetFilters: () => void;
  setSearchMatches: (
    matches: SearchMatchItem[],
    totalCount?: number,
    unfilteredCount?: number,
  ) => void;
  selectNoradId: (noradId: number | null) => void;
  setSelectedSatellite: (telemetry: SatelliteTelemetry | null) => void;
  setOrbitSampleCount: (count: number) => void;
  selectDynamicEntity: (
    layer: TelemetryLayer,
    entityId: number,
    initialMetadata: EntityMetadata,
  ) => void;
  setSelectedEntity: (metadata: EntityMetadata | null) => void;
  setSelectedEntityTrack: (points: EntityTrackPoint[]) => void;
  appendSelectedEntityTrackPoint: (point: EntityTrackPoint) => void;
  selectEarthquake: (event: EarthquakeEvent | null) => void;
  selectCable: (cable: SubmarineCableSummary | null) => void;
  updateSelectedCableDetail: (detail: SubmarineCableDetailResponse) => void;
  setSelectedTargetHiddenReason: (reason: TargetHiddenReason) => void;
  clearSelection: () => void;
  lockTarget: (target: LockedTarget | null) => void;
  unlockCamera: () => void;
  toggleLockSelected: () => void;
  setRadarArmed: (armed: boolean) => void;
  toggleRadarArmed: () => void;
  setRadarRespectFilters: (respect: boolean) => void;
  toggleRadarRespectFilters: () => void;
  setRadarRadiusKm: (radiusKm: number) => void;
  setRadarFeedback: (feedback: string | null) => void;
  setRadarQueryOutput: (output: SpatialRadarOutput, disarm?: boolean) => void;
  clearRadarQuery: () => void;
  announce: (message: string) => void;
  setQualityOverride: (override: QualityOverride) => void;
  setQualityStatus: (status: {
    tier: QualityTier;
    bloomEnabled: boolean;
    maxDpr: number;
    autoDegraded: boolean;
  }) => void;
}

export function selectEffectiveTimeZone(
  state: Pick<MeridianState, 'timeZoneMode' | 'detectedTimeZone'>,
): string {
  return state.timeZoneMode === 'utc' ? 'UTC' : normalizeTimeZone(state.detectedTimeZone);
}

export const useMeridianStore = create<MeridianState>((set) => ({
  locale: loadSavedLocale(),
  timeZoneMode: loadSavedTimeZoneMode(),
  detectedTimeZone: detectBrowserTimeZone(),
  timeZoneSource: 'system',
  timeZoneLocation: null,
  fps: 0,
  connectionStatus: 'offline',
  serverMode: 'replay',
  feedSwitching: false,
  tleSource: 'loading',
  satelliteCount: 0,
  flightCount: 0,
  shipCount: 0,
  visibleSatelliteCount: 0,
  visibleFlightCount: 0,
  visibleShipCount: 0,
  cableCount: 0,
  earthquakeCount: 0,
  simTimeMs: Date.now(),
  liveClock: true,
  historicalMode: false,
  historicalLoading: false,
  historicalTargetMs: null,
  historyStatus: null,
  historyCoverage: null,
  timeScale: 1,
  paused: false,
  dayNightEnabled: true,
  mapStyle: loadSavedMapStyle(),
  activeTileZoom: null,
  layers: {
    satellites: true,
    flights: true,
    ships: true,
    cables: true,
    earthquakes: true,
    clouds: true,
  },
  filters: { ...DEFAULT_ENTITY_FILTERS },
  searchMatches: [],
  searchTotalCount: 0,
  unfilteredSearchCount: 0,
  selectedNoradId: null,
  selectedSatellite: null,
  orbitSampleCount: 0,
  selectedEntityKey: null,
  selectedEntity: null,
  selectedEntityTrack: [],
  selectedEarthquake: null,
  selectedCable: null,
  selectedTargetHiddenReason: null,
  lockedTarget: null,
  radarArmed: false,
  radarRespectFilters: true,
  radarRadiusKm: DEFAULT_RADAR_RADIUS_KM,
  radarFeedback: null,
  radarQuery: null,
  radarSatelliteHits: [],
  radarFlightHits: [],
  radarShipHits: [],
  liveAnnouncement: '',
  qualityTier: 'high',
  qualityOverride: 'auto',
  qualityRevision: 0,
  bloomEnabled: QUALITY_PROFILES.high.bloomEnabled,
  effectiveDprCap: QUALITY_PROFILES.high.maxDpr,
  autoDegraded: false,

  setLocale: (locale) =>
    set((state) => {
      if (!isSupportedLocale(locale) || state.locale === locale) return state;
      persistLocale(locale);
      return { locale };
    }),
  setFps: (fps) => set({ fps: Number.isFinite(fps) ? Math.max(0, Math.round(fps)) : 0 }),
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
  setServerMode: (serverMode) => set({ serverMode }),
  setFeedSwitching: (feedSwitching) => set({ feedSwitching }),
  setTleSource: (tleSource) => set({ tleSource }),
  setSatelliteCount: (satelliteCount) =>
    set((state) => {
      const safe = Number.isFinite(satelliteCount) ? Math.max(0, satelliteCount) : 0;
      return {
        satelliteCount: safe,
        visibleSatelliteCount: hasActiveEntityFilters(state.filters)
          ? Math.min(state.visibleSatelliteCount, safe)
          : safe,
      };
    }),
  setFlightCount: (flightCount) =>
    set((state) => {
      const safe = Number.isFinite(flightCount) ? Math.max(0, flightCount) : 0;
      return {
        flightCount: safe,
        visibleFlightCount: hasActiveEntityFilters(state.filters)
          ? Math.min(state.visibleFlightCount, safe)
          : safe,
      };
    }),
  setShipCount: (shipCount) =>
    set((state) => {
      const safe = Number.isFinite(shipCount) ? Math.max(0, shipCount) : 0;
      return {
        shipCount: safe,
        visibleShipCount: hasActiveEntityFilters(state.filters)
          ? Math.min(state.visibleShipCount, safe)
          : safe,
      };
    }),
  setVisibleCounts: (counts) =>
    set((state) => ({
      visibleSatelliteCount:
        counts.satellites !== undefined
          ? Math.max(0, counts.satellites)
          : state.visibleSatelliteCount,
      visibleFlightCount:
        counts.flights !== undefined ? Math.max(0, counts.flights) : state.visibleFlightCount,
      visibleShipCount:
        counts.ships !== undefined ? Math.max(0, counts.ships) : state.visibleShipCount,
    })),
  setCableCount: (cableCount) =>
    set({ cableCount: Number.isFinite(cableCount) ? Math.max(0, cableCount) : 0 }),
  setEarthquakeCount: (earthquakeCount) =>
    set({ earthquakeCount: Number.isFinite(earthquakeCount) ? Math.max(0, earthquakeCount) : 0 }),
  setTimeScale: (scale) =>
    set((state) => {
      if (!Number.isFinite(scale) || scale < 0) return state;
      return {
        timeScale: scale,
        liveClock: scale === 1 ? state.liveClock : false,
      };
    }),
  setPaused: (paused) =>
    set((state) => ({
      paused,
      liveClock: paused ? false : state.liveClock,
    })),
  togglePaused: () =>
    set((state) => ({
      paused: !state.paused,
      liveClock: !state.paused ? false : state.liveClock,
    })),
  setSimTimeMs: (simTimeMs) =>
    set((state) => {
      if (!Number.isFinite(simTimeMs) || simTimeMs === state.simTimeMs) return state;
      return { simTimeMs };
    }),
  advanceSimTime: (deltaRealMs) =>
    set((state) => {
      if (state.paused || !Number.isFinite(deltaRealMs) || deltaRealMs <= 0) {
        return state;
      }
      return { simTimeMs: state.simTimeMs + deltaRealMs * state.timeScale };
    }),
  resetToLiveTime: (nowMs = Date.now()) =>
    set({
      simTimeMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
      liveClock: true,
      historicalMode: false,
      historicalLoading: false,
      historicalTargetMs: null,
      historyCoverage: null,
      timeScale: 1,
      paused: false,
    }),
  enterHistoricalTime: (targetMs, options) =>
    set((state) => {
      if (!Number.isFinite(targetMs)) return state;
      const safeMs = Math.round(targetMs);
      return {
        simTimeMs: safeMs,
        liveClock: false,
        historicalMode: true,
        historicalTargetMs: safeMs,
        paused: options?.pause ?? true,
        timeScale: 1,
      };
    }),
  setHistoricalLoading: (historicalLoading) => set({ historicalLoading }),
  setHistoryStatus: (historyStatus) => set({ historyStatus }),
  setHistoryCoverage: (historyCoverage) => set({ historyCoverage }),
  toggleLayer: (layer) =>
    set((state) => ({
      layers: {
        ...state.layers,
        [layer]: !state.layers[layer],
      },
    })),
  setLayerVisible: (layer, visible) =>
    set((state) => {
      if (state.layers[layer] === visible) return state;
      return {
        layers: {
          ...state.layers,
          [layer]: visible,
        },
      };
    }),
  setDayNightEnabled: (dayNightEnabled) => set({ dayNightEnabled }),
  toggleDayNightEnabled: () => set((state) => ({ dayNightEnabled: !state.dayNightEnabled })),
  setMapStyle: (mapStyle) =>
    set((state) => {
      if (!isSurfaceMapStyle(mapStyle) || state.mapStyle === mapStyle) return state;
      persistMapStyle(mapStyle);
      return {
        mapStyle,
        activeTileZoom: mapStyle === 'globe' ? null : state.activeTileZoom,
      };
    }),
  setActiveTileZoom: (activeTileZoom) =>
    set((state) => (state.activeTileZoom === activeTileZoom ? state : { activeTileZoom })),
  setSatelliteGroupFilter: (group) =>
    set((state) => {
      const normalized = group.trim().toUpperCase() || 'ALL';
      if (state.filters.satelliteGroup === normalized) return state;
      return {
        filters: {
          ...state.filters,
          satelliteGroup: normalized,
        },
      };
    }),
  setMinFlightAltitudeM: (altitudeM) =>
    set((state) => {
      const safeAlt = Number.isFinite(altitudeM)
        ? Math.max(0, Math.min(20_000, Math.round(altitudeM)))
        : 0;
      if (state.filters.minFlightAltitudeM === safeAlt) return state;
      return {
        filters: {
          ...state.filters,
          minFlightAltitudeM: safeAlt,
        },
      };
    }),
  setSearchQuery: (searchQuery) =>
    set((state) => {
      if (state.filters.searchQuery === searchQuery) return state;
      return {
        filters: {
          ...state.filters,
          searchQuery,
        },
      };
    }),
  resetFilters: () =>
    set((state) => ({
      filters: { ...DEFAULT_ENTITY_FILTERS },
      visibleSatelliteCount: state.satelliteCount,
      visibleFlightCount: state.flightCount,
      visibleShipCount: state.shipCount,
      searchMatches: [],
      searchTotalCount: 0,
      unfilteredSearchCount: 0,
    })),
  setSearchMatches: (searchMatches, totalCount, unfilteredCount) =>
    set({
      searchMatches,
      searchTotalCount: totalCount ?? searchMatches.length,
      unfilteredSearchCount: unfilteredCount ?? totalCount ?? searchMatches.length,
    }),
  selectNoradId: (noradId) =>
    set((state) => {
      if (noradId === null) {
        return {
          selectedNoradId: null,
          selectedSatellite: null,
          orbitSampleCount: 0,
          selectedTargetHiddenReason: null,
          lockedTarget: state.lockedTarget?.kind === 'satellite' ? null : state.lockedTarget,
        };
      }
      if (state.selectedNoradId === noradId && state.selectedEntityKey === null) return state;
      return {
        selectedNoradId: noradId,
        orbitSampleCount: 0,
        selectedEntityKey: null,
        selectedEntity: null,
        selectedEntityTrack: [],
        selectedEarthquake: null,
        selectedCable: null,
        selectedTargetHiddenReason: null,
        lockedTarget: null,
      };
    }),
  setSelectedSatellite: (selectedSatellite) =>
    set((state) => {
      if (selectedSatellite === null) {
        return { selectedSatellite: null };
      }
      if (state.selectedNoradId !== selectedSatellite.noradId) {
        return state;
      }
      return { selectedSatellite };
    }),
  setOrbitSampleCount: (orbitSampleCount) =>
    set({ orbitSampleCount: Math.max(0, Math.floor(orbitSampleCount)) }),
  selectDynamicEntity: (layer, entityId, initialMetadata) =>
    set((state) => {
      const sameSelected =
        state.selectedEntityKey?.layer === layer && state.selectedEntityKey?.entityId === entityId;
      const initialPoint: EntityTrackPoint = {
        timestampMs: initialMetadata.lastSeenMs,
        lat: initialMetadata.lat,
        lon: initialMetadata.lon,
        alt: initialMetadata.alt,
        heading: initialMetadata.heading,
        speed: initialMetadata.speed,
      };
      return {
        selectedNoradId: null,
        selectedSatellite: null,
        orbitSampleCount: 0,
        selectedEntityKey: { layer, entityId },
        selectedEntity: initialMetadata,
        selectedEntityTrack: sameSelected ? state.selectedEntityTrack : [initialPoint],
        selectedEarthquake: null,
        selectedCable: null,
        selectedTargetHiddenReason: null,
        lockedTarget: sameSelected ? state.lockedTarget : null,
      };
    }),
  setSelectedEntity: (metadata) =>
    set((state) => {
      if (metadata === null) {
        return {
          selectedEntity: null,
          selectedEntityKey: null,
          selectedEntityTrack: [],
          selectedTargetHiddenReason: null,
          lockedTarget: null,
        };
      }
      if (
        !state.selectedEntityKey ||
        state.selectedEntityKey.layer !== metadata.layer ||
        state.selectedEntityKey.entityId !== metadata.entityId
      ) {
        return state;
      }
      return { selectedEntity: metadata };
    }),
  setSelectedEntityTrack: (selectedEntityTrack) => set({ selectedEntityTrack }),
  appendSelectedEntityTrackPoint: (point) =>
    set((state) => {
      const prev = state.selectedEntityTrack;
      const last = prev[prev.length - 1];
      if (
        last &&
        point.timestampMs <= last.timestampMs &&
        Math.abs(point.lat - last.lat) < 1e-5 &&
        Math.abs(point.lon - last.lon) < 1e-5
      ) {
        return state;
      }
      const next = prev.length >= 180 ? [...prev.slice(prev.length - 179), point] : [...prev, point];
      return { selectedEntityTrack: next };
    }),
  selectEarthquake: (selectedEarthquake) =>
    set({
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
      selectedEntityKey: null,
      selectedEntity: null,
      selectedEntityTrack: [],
      selectedEarthquake,
      selectedCable: null,
      selectedTargetHiddenReason: null,
      lockedTarget: null,
    }),
  selectCable: (selectedCable) =>
    set({
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
      selectedEntityKey: null,
      selectedEntity: null,
      selectedEntityTrack: [],
      selectedEarthquake: null,
      selectedCable,
      selectedTargetHiddenReason: null,
      lockedTarget: null,
    }),
  updateSelectedCableDetail: (detail) =>
    set((state) => {
      if (!state.selectedCable || state.selectedCable.id !== detail.id || !detail.available) {
        return state;
      }
      return {
        selectedCable: {
          ...state.selectedCable,
          name: detail.name ?? state.selectedCable.name,
          lengthLabel: detail.lengthLabel ?? state.selectedCable.lengthLabel,
          owners: detail.owners ?? state.selectedCable.owners,
          suppliers: detail.suppliers ?? state.selectedCable.suppliers,
          rfs: detail.rfs ?? state.selectedCable.rfs,
          isPlanned: detail.isPlanned ?? state.selectedCable.isPlanned,
          landingPoints: detail.landingPoints ?? state.selectedCable.landingPoints,
          url: detail.url ?? state.selectedCable.url,
          notes: detail.notes ?? state.selectedCable.notes,
        },
      };
    }),
  setSelectedTargetHiddenReason: (selectedTargetHiddenReason) =>
    set((state) =>
      state.selectedTargetHiddenReason === selectedTargetHiddenReason
        ? state
        : { selectedTargetHiddenReason },
    ),
  clearSelection: () =>
    set({
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
      selectedEntityKey: null,
      selectedEntity: null,
      selectedEntityTrack: [],
      selectedEarthquake: null,
      selectedCable: null,
      selectedTargetHiddenReason: null,
      lockedTarget: null,
    }),
  lockTarget: (lockedTarget) => set({ lockedTarget }),
  unlockCamera: () => set({ lockedTarget: null }),
  toggleLockSelected: () =>
    set((state) => {
      if (state.lockedTarget !== null) {
        return { lockedTarget: null };
      }
      if (state.selectedTargetHiddenReason !== null) {
        return state;
      }
      if (state.selectedNoradId !== null) {
        return { lockedTarget: { kind: 'satellite', noradId: state.selectedNoradId } };
      }
      if (state.selectedEntityKey !== null) {
        return {
          lockedTarget: {
            kind: state.selectedEntityKey.layer,
            entityId: state.selectedEntityKey.entityId,
          },
        };
      }
      return state;
    }),
  setRadarArmed: (radarArmed) =>
    set((state) => ({
      radarArmed,
      radarFeedback: radarArmed ? state.radarFeedback : null,
    })),
  toggleRadarArmed: () =>
    set((state) => ({
      radarArmed: !state.radarArmed,
      radarFeedback: !state.radarArmed ? state.radarFeedback : null,
    })),
  setRadarRespectFilters: (radarRespectFilters) => set({ radarRespectFilters }),
  toggleRadarRespectFilters: () =>
    set((state) => ({ radarRespectFilters: !state.radarRespectFilters })),
  setRadarRadiusKm: (radiusKm) =>
    set({
      radarRadiusKm:
        Number.isFinite(radiusKm) && radiusKm >= 50 && radiusKm <= 2500
          ? Math.round(radiusKm)
          : DEFAULT_RADAR_RADIUS_KM,
    }),
  setRadarFeedback: (radarFeedback) => set({ radarFeedback }),
  setRadarQueryOutput: (output, disarm = true) =>
    set((state) => ({
      radarQuery: output.result,
      radarSatelliteHits: output.satelliteHits,
      radarFlightHits: output.flightHits,
      radarShipHits: output.shipHits,
      radarArmed: disarm ? false : state.radarArmed,
      radarFeedback: null,
    })),
  clearRadarQuery: () =>
    set({
      radarQuery: null,
      radarSatelliteHits: [],
      radarFlightHits: [],
      radarShipHits: [],
      radarArmed: false,
      radarFeedback: null,
    }),
  announce: (liveAnnouncement) => set({ liveAnnouncement }),
  setQualityOverride: (qualityOverride) =>
    set((state) => {
      if (qualityOverride === 'auto') {
        const high = QUALITY_PROFILES.high;
        return {
          qualityOverride: 'auto',
          qualityRevision: state.qualityRevision + 1,
          qualityTier: 'high',
          bloomEnabled: high.bloomEnabled,
          effectiveDprCap: high.maxDpr,
          autoDegraded: false,
        };
      }

      const profile = QUALITY_PROFILES[qualityOverride];
      return {
        qualityOverride,
        qualityRevision: state.qualityRevision + 1,
        qualityTier: profile.tier,
        bloomEnabled: profile.bloomEnabled,
        effectiveDprCap: profile.maxDpr,
        autoDegraded: false,
      };
    }),
  setQualityStatus: ({ tier, bloomEnabled, maxDpr, autoDegraded }) =>
    set((state) => {
      if (
        state.qualityTier === tier &&
        state.bloomEnabled === bloomEnabled &&
        state.effectiveDprCap === maxDpr &&
        state.autoDegraded === autoDegraded
      ) {
        return state;
      }
      return {
        qualityTier: tier,
        bloomEnabled,
        effectiveDprCap: maxDpr,
        autoDegraded,
      };
    }),
  setTimeZoneMode: (timeZoneMode) => {
    const next: TimeZoneMode = timeZoneMode === 'utc' ? 'utc' : 'auto';
    persistTimeZoneMode(next);
    set({ timeZoneMode: next });
  },
  toggleTimeZoneMode: () =>
    set((state) => {
      const next: TimeZoneMode = state.timeZoneMode === 'utc' ? 'auto' : 'utc';
      persistTimeZoneMode(next);
      return { timeZoneMode: next };
    }),
  setDetectedTimeZone: (timeZone, source, location = null) => {
    if (!isValidTimeZone(timeZone)) return;
    set({
      detectedTimeZone: normalizeTimeZone(timeZone),
      timeZoneSource: source,
      timeZoneLocation: location && location.trim().length > 0 ? location.trim() : null,
    });
  },
}));
