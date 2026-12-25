import type {
  EntityMetadata,
  SatelliteTelemetry,
  ServerMode,
  TelemetryLayer,
} from '@meridian/shared';
import { create } from 'zustand';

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

export interface MeridianState {
  fps: number;
  connectionStatus: ConnectionStatus;
  serverMode: ServerMode;
  tleSource: TleSourceStatus;
  satelliteCount: number;
  flightCount: number;
  shipCount: number;
  simTimeMs: number;
  timeScale: number;
  paused: boolean;
  layers: LayerVisibility;
  selectedNoradId: number | null;
  selectedSatellite: SatelliteTelemetry | null;
  orbitSampleCount: number;
  selectedEntityKey: SelectedEntityKey | null;
  selectedEntity: EntityMetadata | null;
  setFps: (fps: number) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setServerMode: (mode: ServerMode) => void;
  setTleSource: (source: TleSourceStatus) => void;
  setSatelliteCount: (count: number) => void;
  setFlightCount: (count: number) => void;
  setShipCount: (count: number) => void;
  setTimeScale: (scale: number) => void;
  setPaused: (paused: boolean) => void;
  togglePaused: () => void;
  setSimTimeMs: (simTimeMs: number) => void;
  advanceSimTime: (deltaRealMs: number) => void;
  resetToLiveTime: (nowMs?: number) => void;
  toggleLayer: (layer: keyof LayerVisibility) => void;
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
}

export const useMeridianStore = create<MeridianState>((set) => ({
  fps: 0,
  connectionStatus: 'offline',
  serverMode: 'replay',
  tleSource: 'loading',
  satelliteCount: 0,
  flightCount: 0,
  shipCount: 0,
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
  selectedNoradId: null,
  selectedSatellite: null,
  orbitSampleCount: 0,
  selectedEntityKey: null,
  selectedEntity: null,

  setFps: (fps) => set({ fps: Number.isFinite(fps) ? Math.max(0, Math.round(fps)) : 0 }),
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
  setServerMode: (serverMode) => set({ serverMode }),
  setTleSource: (tleSource) => set({ tleSource }),
  setSatelliteCount: (satelliteCount) =>
    set({ satelliteCount: Number.isFinite(satelliteCount) ? Math.max(0, satelliteCount) : 0 }),
  setFlightCount: (flightCount) =>
    set({ flightCount: Number.isFinite(flightCount) ? Math.max(0, flightCount) : 0 }),
  setShipCount: (shipCount) =>
    set({ shipCount: Number.isFinite(shipCount) ? Math.max(0, shipCount) : 0 }),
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
  selectNoradId: (noradId) =>
    set((state) => {
      if (noradId === null) {
        return { selectedNoradId: null, selectedSatellite: null, orbitSampleCount: 0 };
      }
      if (state.selectedNoradId === noradId && state.selectedEntityKey === null) return state;
      return {
        selectedNoradId: noradId,
        orbitSampleCount: 0,
        selectedEntityKey: null,
        selectedEntity: null,
      };
    }),
  setSelectedSatellite: (selectedSatellite) =>
    set((state) => {
      if (selectedSatellite === null) {
        return { selectedSatellite: null };
      }
      // Strictly ignore telemetry when no satellite is selected or when NORAD ID does not match.
      // Prevents stale async Web Worker POSITIONS replies from resurrecting a cleared selection.
      if (state.selectedNoradId !== selectedSatellite.noradId) {
        return state;
      }
      return { selectedSatellite };
    }),
  setOrbitSampleCount: (orbitSampleCount) =>
    set({ orbitSampleCount: Math.max(0, Math.floor(orbitSampleCount)) }),
  selectDynamicEntity: (layer, entityId, initialMetadata) =>
    set({
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
      selectedEntityKey: { layer, entityId },
      selectedEntity: initialMetadata,
    }),
  setSelectedEntity: (metadata) =>
    set((state) => {
      if (metadata === null) {
        return { selectedEntity: null, selectedEntityKey: null };
      }
      // Ignore stale async metadata replies if selection changed or was cleared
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
    }),
}));
