import {
  QUALITY_PROFILES,
  type EntityMetadata,
  type LockedTarget,
  type QualityOverride,
  type QualityTier,
  type RadarQueryResult,
  type SatelliteTelemetry,
  type ServerMode,
  type TelemetryLayer,
} from '@meridian/shared';
import { create } from 'zustand';
import {
  DEFAULT_ENTITY_FILTERS,
  hasActiveEntityFilters,
  type EntityFilters,
  type SearchMatchItem,
} from '../utils/entityFilters';
import type { RadarEntityHit, SpatialRadarOutput } from '../utils/spatialRadar';

export type ConnectionStatus = 'offline' | 'connecting' | 'replay' | 'live';
export type TleSourceStatus = 'loading' | 'bundled' | 'cache' | 'fallback' | 'live';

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

export interface MeridianState {
  fps: number;
  connectionStatus: ConnectionStatus;
  serverMode: ServerMode;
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
  timeScale: number;
  paused: boolean;
  layers: LayerVisibility;
  filters: EntityFilters;
  searchMatches: SearchMatchItem[];
  selectedNoradId: number | null;
  selectedSatellite: SatelliteTelemetry | null;
  orbitSampleCount: number;
  selectedEntityKey: SelectedEntityKey | null;
  selectedEntity: EntityMetadata | null;
  lockedTarget: LockedTarget | null;
  radarArmed: boolean;
  radarQuery: RadarQueryResult | null;
  radarSatelliteHits: RadarEntityHit[];
  radarFlightHits: RadarEntityHit[];
  radarShipHits: RadarEntityHit[];
  qualityTier: QualityTier;
  qualityOverride: QualityOverride;
  qualityRevision: number;
  bloomEnabled: boolean;
  effectiveDprCap: number;
  autoDegraded: boolean;
  setFps: (fps: number) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setServerMode: (mode: ServerMode) => void;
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
  toggleLayer: (layer: keyof LayerVisibility) => void;
  setLayerVisible: (layer: keyof LayerVisibility, visible: boolean) => void;
  setSatelliteGroupFilter: (group: string) => void;
  setMinFlightAltitudeM: (altitudeM: number) => void;
  setSearchQuery: (query: string) => void;
  resetFilters: () => void;
  setSearchMatches: (matches: SearchMatchItem[]) => void;
  selectNoradId: (noradId: number | null) => void;
  setSelectedSatellite: (telemetry: SatelliteTelemetry | null) => void;
  setOrbitSampleCount: (count: number) => void;
  selectDynamicEntity: (
    layer: TelemetryLayer,
    entityId: number,
    initialMetadata: EntityMetadata,
  ) => void;
  setSelectedEntity: (metadata: EntityMetadata | null) => void;
  clearSelection: () => void;
  lockTarget: (target: LockedTarget | null) => void;
  unlockCamera: () => void;
  toggleLockSelected: () => void;
  setRadarArmed: (armed: boolean) => void;
  toggleRadarArmed: () => void;
  setRadarQueryOutput: (output: SpatialRadarOutput, disarm?: boolean) => void;
  clearRadarQuery: () => void;
  setQualityOverride: (override: QualityOverride) => void;
  setQualityStatus: (status: {
    tier: QualityTier;
    bloomEnabled: boolean;
    maxDpr: number;
    autoDegraded: boolean;
  }) => void;
}

export const useMeridianStore = create<MeridianState>((set) => ({
  fps: 0,
  connectionStatus: 'offline',
  serverMode: 'replay',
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
  timeScale: 1,
  paused: false,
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
  selectedNoradId: null,
  selectedSatellite: null,
  orbitSampleCount: 0,
  selectedEntityKey: null,
  selectedEntity: null,
  lockedTarget: null,
  radarArmed: false,
  radarQuery: null,
  radarSatelliteHits: [],
  radarFlightHits: [],
  radarShipHits: [],
  qualityTier: 'high',
  qualityOverride: 'auto',
  qualityRevision: 0,
  bloomEnabled: QUALITY_PROFILES.high.bloomEnabled,
  effectiveDprCap: QUALITY_PROFILES.high.maxDpr,
  autoDegraded: false,

  setFps: (fps) => set({ fps: Number.isFinite(fps) ? Math.max(0, Math.round(fps)) : 0 }),
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
  setServerMode: (serverMode) => set({ serverMode }),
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
      return { timeScale: scale };
    }),
  setPaused: (paused) => set({ paused }),
  togglePaused: () => set((state) => ({ paused: !state.paused })),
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
      timeScale: 1,
      paused: false,
    }),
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
      const safeAlt = Number.isFinite(altitudeM) ? Math.max(0, Math.round(altitudeM)) : 0;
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
    })),
  setSearchMatches: (searchMatches) => set({ searchMatches }),
  selectNoradId: (noradId) =>
    set((state) => {
      if (noradId === null) {
        return {
          selectedNoradId: null,
          selectedSatellite: null,
          orbitSampleCount: 0,
          lockedTarget: state.lockedTarget?.kind === 'satellite' ? null : state.lockedTarget,
        };
      }
      if (state.selectedNoradId === noradId && state.selectedEntityKey === null) return state;
      return {
        selectedNoradId: noradId,
        orbitSampleCount: 0,
        selectedEntityKey: null,
        selectedEntity: null,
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
      return {
        selectedNoradId: null,
        selectedSatellite: null,
        orbitSampleCount: 0,
        selectedEntityKey: { layer, entityId },
        selectedEntity: initialMetadata,
        lockedTarget: sameSelected ? state.lockedTarget : null,
      };
    }),
  setSelectedEntity: (metadata) =>
    set((state) => {
      if (metadata === null) {
        return { selectedEntity: null, selectedEntityKey: null, lockedTarget: null };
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
  clearSelection: () =>
    set({
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
      selectedEntityKey: null,
      selectedEntity: null,
      lockedTarget: null,
    }),
  lockTarget: (lockedTarget) => set({ lockedTarget }),
  unlockCamera: () => set({ lockedTarget: null }),
  toggleLockSelected: () =>
    set((state) => {
      if (state.lockedTarget !== null) {
        return { lockedTarget: null };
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
  setRadarArmed: (radarArmed) => set({ radarArmed }),
  toggleRadarArmed: () => set((state) => ({ radarArmed: !state.radarArmed })),
  setRadarQueryOutput: (output, disarm = true) =>
    set((state) => ({
      radarQuery: output.result,
      radarSatelliteHits: output.satelliteHits,
      radarFlightHits: output.flightHits,
      radarShipHits: output.shipHits,
      radarArmed: disarm ? false : state.radarArmed,
    })),
  clearRadarQuery: () =>
    set({
      radarQuery: null,
      radarSatelliteHits: [],
      radarFlightHits: [],
      radarShipHits: [],
      radarArmed: false,
    }),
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
}));
