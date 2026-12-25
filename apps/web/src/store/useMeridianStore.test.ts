import { beforeEach, describe, expect, it } from 'vitest';
import { useMeridianStore } from './useMeridianStore';

describe('useMeridianStore state & simulation controls', () => {
  beforeEach(() => {
    useMeridianStore.setState({
      fps: 0,
      connectionStatus: 'offline',
      tleSource: 'loading',
      satelliteCount: 0,
      simTimeMs: 1_700_000_000_000,
      timeScale: 1,
      paused: false,
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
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

  it('advances simulation time at 0x (paused), 1x, 10x, 100x, 1000x and resets via LIVE (AC-08)', () => {
    const store = useMeridianStore.getState();

    store.advanceSimTime(1000);
    expect(useMeridianStore.getState().simTimeMs).toBe(1_700_000_001_000);

    store.setTimeScale(10);
    store.advanceSimTime(1000);
    expect(useMeridianStore.getState().simTimeMs).toBe(1_700_000_011_000);

    store.setTimeScale(100);
    store.advanceSimTime(500);
    expect(useMeridianStore.getState().simTimeMs).toBe(1_700_000_061_000);

    store.setTimeScale(1000);
    store.advanceSimTime(1000);
    expect(useMeridianStore.getState().simTimeMs).toBe(1_700_001_061_000);

    store.setPaused(true);
    store.advanceSimTime(5000);
    expect(useMeridianStore.getState().simTimeMs).toBe(1_700_001_061_000);

    // Reject invalid negative or NaN time scales without corrupting state
    store.setTimeScale(-10);
    store.setTimeScale(Number.NaN);
    expect(useMeridianStore.getState().timeScale).toBe(1000);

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

  it('tracks selected satellite telemetry and ignores stale updates after clearSelection', () => {
    const store = useMeridianStore.getState();
    store.selectNoradId(25544);
    store.setSelectedSatellite({
      noradId: 25544,
      name: 'ISS (ZARYA)',
      group: 'STATIONS',
      regime: 'LEO',
      lat: 25.03,
      lon: 121.56,
      altKm: 420.5,
      velocityKmS: 7.66,
      timestampMs: 1_700_000_000_000,
    });
    store.setOrbitSampleCount(180);

    expect(useMeridianStore.getState().selectedSatellite?.noradId).toBe(25544);
    expect(useMeridianStore.getState().orbitSampleCount).toBe(180);

    // Stale telemetry for another NORAD ID is ignored while 25544 is selected
    store.setSelectedSatellite({
      noradId: 99999,
      name: 'STALE',
      group: 'ACTIVE',
      regime: 'LEO',
      lat: 0,
      lon: 0,
      altKm: 500,
      velocityKmS: 7.5,
      timestampMs: 1_700_000_000_000,
    });
    expect(useMeridianStore.getState().selectedSatellite?.noradId).toBe(25544);

    store.clearSelection();
    expect(useMeridianStore.getState().selectedNoradId).toBeNull();
    expect(useMeridianStore.getState().selectedSatellite).toBeNull();
    expect(useMeridianStore.getState().orbitSampleCount).toBe(0);

    // Stale async worker telemetry arriving AFTER clearSelection must NOT resurrect selection
    store.setSelectedSatellite({
      noradId: 25544,
      name: 'ISS (ZARYA)',
      group: 'STATIONS',
      regime: 'LEO',
      lat: 25.03,
      lon: 121.56,
      altKm: 420.5,
      velocityKmS: 7.66,
      timestampMs: 1_700_000_001_000,
    });
    expect(useMeridianStore.getState().selectedNoradId).toBeNull();
    expect(useMeridianStore.getState().selectedSatellite).toBeNull();
  });

  it('tracks dynamic flight/ship selection, counts, and rejects stale async REST metadata replies', () => {
    const store = useMeridianStore.getState();
    store.setFlightCount(320);
    store.setShipCount(320);
    expect(useMeridianStore.getState().flightCount).toBe(320);
    expect(useMeridianStore.getState().shipCount).toBe(320);

    // Selecting a dynamic entity clears any active satellite selection
    store.selectNoradId(25544);
    store.selectDynamicEntity('ships', 987_654_321, {
      id: 987_654_321,
      entityId: 987_654_321,
      layer: 'ships',
      callsign: 'MMSI-987654321',
      lat: 24.1,
      lon: 119.8,
      alt: 0,
      heading: 30,
      speed: 9.2,
      lastSeenMs: 1_700_000_000_000,
    });
    expect(useMeridianStore.getState().selectedNoradId).toBeNull();
    expect(useMeridianStore.getState().selectedEntity?.entityId).toBe(987_654_321);

    // Hydrated metadata matching active key updates cleanly
    store.setSelectedEntity({
      id: 987_654_321,
      entityId: 987_654_321,
      layer: 'ships',
      callsign: 'EVER99',
      name: 'EVER GIVEN',
      lat: 24.1,
      lon: 119.8,
      alt: 0,
      heading: 30,
      speed: 9.2,
      lastSeenMs: 1_700_000_000_000,
    });
    expect(useMeridianStore.getState().selectedEntity?.name).toBe('EVER GIVEN');

    // Stale metadata after clearSelection must NOT resurrect selection
    store.clearSelection();
    store.setSelectedEntity({
      id: 987_654_321,
      entityId: 987_654_321,
      layer: 'ships',
      callsign: 'EVER99',
      name: 'STALE RESURRECT',
      lat: 24.1,
      lon: 119.8,
      alt: 0,
      heading: 30,
      speed: 9.2,
      lastSeenMs: 1_700_000_000_000,
    });
    expect(useMeridianStore.getState().selectedEntity).toBeNull();
    expect(useMeridianStore.getState().selectedEntityKey).toBeNull();
  });

  it('manages Phase 3 filters, 6-layer toggles, camera lock-on, and spatial radar state (AC-14, AC-15, AC-16)', () => {
    const store = useMeridianStore.getState();

    // Toggle all 6 layers independently
    const allLayerKeys = ['satellites', 'flights', 'ships', 'cables', 'earthquakes', 'clouds'] as const;
    for (const key of allLayerKeys) {
      store.toggleLayer(key);
      expect(useMeridianStore.getState().layers[key]).toBe(false);
      store.setLayerVisible(key, true);
      expect(useMeridianStore.getState().layers[key]).toBe(true);
    }

    // Live filters: satellite group, flight min altitude, search query, reset
    store.setSatelliteGroupFilter('starlink');
    expect(useMeridianStore.getState().filters.satelliteGroup).toBe('STARLINK');
    store.setMinFlightAltitudeM(10_000);
    expect(useMeridianStore.getState().filters.minFlightAltitudeM).toBe(10_000);
    store.setMinFlightAltitudeM(-500);
    expect(useMeridianStore.getState().filters.minFlightAltitudeM).toBe(0);
    store.setMinFlightAltitudeM(10_000);
    store.setSearchQuery('EVA101');
    expect(useMeridianStore.getState().filters.searchQuery).toBe('EVA101');
    store.resetFilters();
    expect(useMeridianStore.getState().filters).toEqual({
      satelliteGroup: 'ALL',
      minFlightAltitudeM: 0,
      searchQuery: '',
    });

    // Lock-on camera state tracks selected target and clears on unlock / clearSelection
    store.selectNoradId(25544);
    store.toggleLockSelected();
    expect(useMeridianStore.getState().lockedTarget).toEqual({ kind: 'satellite', noradId: 25544 });
    store.unlockCamera();
    expect(useMeridianStore.getState().lockedTarget).toBeNull();

    store.toggleLockSelected();
    expect(useMeridianStore.getState().lockedTarget).toEqual({ kind: 'satellite', noradId: 25544 });
    store.clearSelection();
    expect(useMeridianStore.getState().lockedTarget).toBeNull();

    // Spatial radar state
    store.toggleRadarArmed();
    expect(useMeridianStore.getState().radarArmed).toBe(true);
    store.setRadarQueryOutput({
      result: {
        centerLat: 25.033,
        centerLon: 121.5654,
        radiusKm: 500,
        satellites: [25544],
        flights: [0x899001],
        ships: [987_654_321],
      },
      satelliteHits: [],
      flightHits: [],
      shipHits: [],
    });
    expect(useMeridianStore.getState().radarArmed).toBe(false);
    expect(useMeridianStore.getState().radarQuery?.radiusKm).toBe(500);
    store.clearRadarQuery();
    expect(useMeridianStore.getState().radarQuery).toBeNull();
  });

  it('manages Phase 4 qualityTier, qualityOverride, Bloom flag, DPR cap, and auto-degraded status (AC-17)', () => {
    const store = useMeridianStore.getState();

    store.setQualityOverride('medium');
    expect(useMeridianStore.getState().qualityOverride).toBe('medium');
    expect(useMeridianStore.getState().qualityTier).toBe('medium');
    expect(useMeridianStore.getState().bloomEnabled).toBe(false);
    expect(useMeridianStore.getState().effectiveDprCap).toBe(1.25);
    expect(useMeridianStore.getState().autoDegraded).toBe(false);

    store.setQualityOverride('low');
    expect(useMeridianStore.getState().qualityTier).toBe('low');
    expect(useMeridianStore.getState().effectiveDprCap).toBe(1.0);

    const revBeforeAuto = useMeridianStore.getState().qualityRevision;
    store.setQualityOverride('auto');
    expect(useMeridianStore.getState().qualityOverride).toBe('auto');
    expect(useMeridianStore.getState().qualityTier).toBe('high');
    expect(useMeridianStore.getState().bloomEnabled).toBe(true);
    expect(useMeridianStore.getState().qualityRevision).toBe(revBeforeAuto + 1);

    // Engine reports auto-degradation under sustained < 40 FPS
    store.setQualityStatus({
      tier: 'medium',
      bloomEnabled: false,
      maxDpr: 1.25,
      autoDegraded: true,
    });
    expect(useMeridianStore.getState().qualityTier).toBe('medium');
    expect(useMeridianStore.getState().bloomEnabled).toBe(false);
    expect(useMeridianStore.getState().autoDegraded).toBe(true);

    // Re-selecting 'auto' bumps revision so engine cleanly re-arms monitoring
    const revBeforeRearm = useMeridianStore.getState().qualityRevision;
    store.setQualityOverride('auto');
    expect(useMeridianStore.getState().qualityRevision).toBe(revBeforeRearm + 1);
    expect(useMeridianStore.getState().autoDegraded).toBe(false);
  });
});
