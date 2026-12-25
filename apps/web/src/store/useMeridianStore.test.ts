import { beforeEach, describe, expect, it } from 'vitest';
import { useMeridianStore } from './useMeridianStore';

describe('useMeridianStore baseline', () => {
  beforeEach(() => {
    useMeridianStore.setState({
      fps: 0,
      connectionStatus: 'offline',
      simTimeMs: 1_700_000_000_000,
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
    });
  });

  it('advances simulation time according to timeScale and respects pause', () => {
    const store = useMeridianStore.getState();
    store.setTimeScale(100);
    store.advanceSimTime(500);
    expect(useMeridianStore.getState().simTimeMs).toBe(1_700_000_050_000);

    store.setPaused(true);
    store.advanceSimTime(500);
    expect(useMeridianStore.getState().simTimeMs).toBe(1_700_000_050_000);

    store.resetToLiveTime(1_766_700_000_000);
    expect(useMeridianStore.getState().simTimeMs).toBe(1_766_700_000_000);
    expect(useMeridianStore.getState().timeScale).toBe(1);
    expect(useMeridianStore.getState().paused).toBe(false);
  });

  it('toggles individual layer visibility without mutating others', () => {
    useMeridianStore.getState().toggleLayer('satellites');
    const layers = useMeridianStore.getState().layers;
    expect(layers.satellites).toBe(false);
    expect(layers.flights).toBe(true);
    expect(layers.ships).toBe(true);
  });
});
