import { create } from 'zustand';

export type ConnectionStatus = 'offline' | 'connecting' | 'replay' | 'live';

export interface LayerVisibility {
  satellites: boolean;
  flights: boolean;
  ships: boolean;
  cables: boolean;
  earthquakes: boolean;
  clouds: boolean;
}

export interface MeridianState {
  fps: number;
  connectionStatus: ConnectionStatus;
  simTimeMs: number;
  timeScale: number;
  paused: boolean;
  layers: LayerVisibility;
  setFps: (fps: number) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setTimeScale: (scale: number) => void;
  setPaused: (paused: boolean) => void;
  advanceSimTime: (deltaRealMs: number) => void;
  resetToLiveTime: (nowMs?: number) => void;
  toggleLayer: (layer: keyof LayerVisibility) => void;
}

export const useMeridianStore = create<MeridianState>((set) => ({
  fps: 0,
  connectionStatus: 'offline',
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
  setFps: (fps) => set({ fps }),
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
  setTimeScale: (timeScale) => set({ timeScale }),
  setPaused: (paused) => set({ paused }),
  advanceSimTime: (deltaRealMs) =>
    set((state) => {
      if (state.paused || deltaRealMs <= 0) {
        return state;
      }
      return { simTimeMs: state.simTimeMs + deltaRealMs * state.timeScale };
    }),
  resetToLiveTime: (nowMs = Date.now()) =>
    set({ simTimeMs: nowMs, timeScale: 1, paused: false }),
  toggleLayer: (layer) =>
    set((state) => ({
      layers: {
        ...state.layers,
        [layer]: !state.layers[layer],
      },
    })),
}));
