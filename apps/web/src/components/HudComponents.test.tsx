import type { SatelliteTelemetry } from '@meridian/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMeridianStore } from '../store/useMeridianStore';
import { DEFAULT_ENTITY_FILTERS } from '../utils/entityFilters';
import { Inspector, InspectorView } from './Inspector';
import { LayerPanel, LayerPanelView } from './LayerPanel';
import { RadarPanel, RadarPanelView } from './RadarPanel';
import {
  TimeScrubber,
  TimeScrubberView,
  createTimeScrubberHandlers,
  formatSimOffset,
} from './TimeScrubber';
import { TopBar, TopBarView, formatUtcTimestamp } from './TopBar';

const ISS_TELEMETRY: SatelliteTelemetry = {
  noradId: 25544,
  name: 'ISS (ZARYA)',
  group: 'STATIONS',
  regime: 'LEO',
  lat: 25.033,
  lon: 121.5654,
  altKm: 420.4,
  velocityKmS: 7.66,
  timestampMs: Date.UTC(2026, 11, 26, 12, 0, 0),
};

function renderTopBarFromStore(): string {
  const s = useMeridianStore.getState();
  return renderToStaticMarkup(
    <TopBarView
      simTimeMs={s.simTimeMs}
      timeScale={s.timeScale}
      paused={s.paused}
      fps={s.fps}
      satelliteCount={s.satelliteCount}
      connectionStatus={s.connectionStatus}
      tleSource={s.tleSource}
    />,
  );
}

function renderInspectorFromStore(onQuickSelect?: (noradId: number) => void): string {
  const s = useMeridianStore.getState();
  return renderToStaticMarkup(
    <InspectorView
      selectedSatellite={s.selectedSatellite}
      orbitSampleCount={s.orbitSampleCount}
      onClear={s.clearSelection}
      onQuickSelect={onQuickSelect}
    />,
  );
}

function renderTimeScrubberFromStore(): string {
  const s = useMeridianStore.getState();
  const handlers = createTimeScrubberHandlers(useMeridianStore);
  return renderToStaticMarkup(
    <TimeScrubberView
      paused={s.paused}
      timeScale={s.timeScale}
      simTimeMs={s.simTimeMs}
      referenceNowMs={Date.now()}
      {...handlers}
    />,
  );
}

describe('Phase 1 HUD Components (AC-07 & AC-08)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T12:00:00.000Z'));
    useMeridianStore.setState({
      fps: 60,
      connectionStatus: 'offline',
      tleSource: 'bundled',
      satelliteCount: 2500,
      simTimeMs: Date.UTC(2026, 11, 26, 12, 0, 0),
      timeScale: 1,
      paused: false,
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('mounts connected Zustand HUD components cleanly with zero errors', () => {
    expect(renderToStaticMarkup(<TopBar />)).toContain('MERIDIAN');
    expect(renderToStaticMarkup(<Inspector onQuickSelect={() => {}} />)).toContain('INSPECTOR');
    expect(renderToStaticMarkup(<TimeScrubber />)).toContain('LIVE');
  });

  it('renders Inspector with ISS Name, NORAD ID, Altitude (km), Velocity (km/s), and 90-min orbit status (AC-07)', () => {
    // Standby state when no target is selected
    const standbyHtml = renderInspectorFromStore(() => {});
    expect(standbyHtml).toContain('STANDBY');
    expect(standbyHtml).toContain('ISS (25544)');

    // Selected ISS state
    useMeridianStore.getState().selectNoradId(25544);
    useMeridianStore.getState().setSelectedSatellite(ISS_TELEMETRY);
    useMeridianStore.getState().setOrbitSampleCount(180);

    const selectedHtml = renderInspectorFromStore();
    expect(selectedHtml).toContain('ISS (ZARYA)');
    expect(selectedHtml).toContain('25544');
    expect(selectedHtml).toContain('420.4 km');
    expect(selectedHtml).toContain('7.66 km/s');
    expect(selectedHtml).toContain('25.03°N');
    expect(selectedHtml).toContain('121.57°E');
    expect(selectedHtml).toContain('+90 MIN (180 PTS)');

    // Dynamic ship & flight telemetry rendering in Inspector + TopBar counts (Phase 2)
    const shipHtml = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          id: 987_654_321,
          entityId: 987_654_321,
          layer: 'ships',
          callsign: 'EVER99',
          name: 'EVER GIVEN',
          originCountry: 'Taiwan',
          category: 'Container Ship',
          lat: 24.1,
          lon: 119.8,
          alt: 0,
          heading: 30,
          speed: 9.5,
          lastSeenMs: Date.UTC(2026, 11, 26, 12, 0, 0),
        }}
        orbitSampleCount={0}
        onClear={() => {}}
      />,
    );
    expect(shipHtml).toContain('VESSEL TELEMETRY');
    expect(shipHtml).toContain('EVER GIVEN');
    expect(shipHtml).toContain('987654321');
    expect(shipHtml).toContain('SURFACE (0 m)');

    const topBarPhase2Html = renderToStaticMarkup(
      <TopBarView
        simTimeMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        timeScale={1}
        paused={false}
        fps={60}
        satelliteCount={2500}
        flightCount={320}
        shipCount={320}
        connectionStatus="replay"
        tleSource="fallback"
        referenceNowMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
      />,
    );
    expect(topBarPhase2Html).toContain('FLT: 320');
    expect(topBarPhase2Html).toContain('SHP: 320');
    expect(topBarPhase2Html).toContain('LINK: replay');
  });

  it('renders TimeScrubber controls (Pause, 1x, 10x, 100x, 1000x, LIVE) and advances TopBar UTC clock deterministically (AC-08)', () => {
    const handlers = createTimeScrubberHandlers(useMeridianStore);

    // Initial LIVE markup includes all required controls
    const initialHtml = renderTimeScrubberFromStore();
    expect(initialHtml).toContain('PAUSE');
    expect(initialHtml).toContain('1x');
    expect(initialHtml).toContain('10x');
    expect(initialHtml).toContain('100x');
    expect(initialHtml).toContain('1000x');
    expect(initialHtml).toContain('LIVE');

    // Simulate a 1-second timer tick loop advancing simulation clock
    const interval = setInterval(() => {
      useMeridianStore.getState().advanceSimTime(1000);
    }, 1000);

    // 1x: 5 real seconds -> +5 sim seconds
    handlers.onSelectScale(1);
    vi.advanceTimersByTime(5000);
    expect(formatUtcTimestamp(useMeridianStore.getState().simTimeMs)).toBe(
      '2026-12-26 12:00:05 UTC',
    );
    expect(renderTopBarFromStore()).toContain('2026-12-26 12:00:05 UTC');

    // 10x: 3 real seconds -> +30 sim seconds
    handlers.onSelectScale(10);
    vi.advanceTimersByTime(3000);
    expect(formatUtcTimestamp(useMeridianStore.getState().simTimeMs)).toBe(
      '2026-12-26 12:00:35 UTC',
    );
    expect(renderTopBarFromStore()).toContain('SIM 10x');

    // 100x: 2 real seconds -> +200 sim seconds (+3m 20s)
    handlers.onSelectScale(100);
    vi.advanceTimersByTime(2000);
    expect(formatUtcTimestamp(useMeridianStore.getState().simTimeMs)).toBe(
      '2026-12-26 12:03:55 UTC',
    );

    // 1000x: 3 real seconds -> +3000 sim seconds (+50m)
    handlers.onSelectScale(1000);
    vi.advanceTimersByTime(3000);
    expect(formatUtcTimestamp(useMeridianStore.getState().simTimeMs)).toBe(
      '2026-12-26 12:53:55 UTC',
    );
    expect(renderTopBarFromStore()).toContain('2026-12-26 12:53:55 UTC');

    // Returning to 1x while still ~53 minutes ahead of real wall clock shows SIM 1x (not LIVE)
    handlers.onSelectScale(1);
    expect(renderTopBarFromStore()).toContain('SIM 1x');

    // Pause (0x): 10 real seconds -> simTimeMs stays frozen
    handlers.onTogglePause();
    expect(renderTimeScrubberFromStore()).toContain('RESUME');
    expect(renderTopBarFromStore()).toContain('PAUSED');
    vi.advanceTimersByTime(10_000);
    expect(formatUtcTimestamp(useMeridianStore.getState().simTimeMs)).toBe(
      '2026-12-26 12:53:55 UTC',
    );

    // LIVE reset snaps back to current fake system UTC time (12:00:23 UTC) and resumes LIVE 1x
    handlers.onResetLive();
    expect(useMeridianStore.getState().paused).toBe(false);
    expect(useMeridianStore.getState().timeScale).toBe(1);
    expect(formatUtcTimestamp(useMeridianStore.getState().simTimeMs)).toBe(
      '2026-12-26 12:00:23 UTC',
    );
    expect(formatSimOffset(useMeridianStore.getState().simTimeMs, Date.now())).toBe('SYNCED');
    const liveTopBarHtml = renderTopBarFromStore();
    expect(liveTopBarHtml).toContain('LIVE');
    expect(liveTopBarHtml).toContain('2026-12-26 12:00:23 UTC');
    expect(liveTopBarHtml).toContain('SAT: 2,500');

    clearInterval(interval);
  });

  it('renders Phase 3 LayerPanel (6 toggles, filters, search), RadarPanel (500 km hits), and Inspector LOCK controls (AC-14, AC-15, AC-16)', () => {
    // Connected components mount cleanly
    expect(renderToStaticMarkup(<LayerPanel />)).toContain('LAYERS &amp; FILTERS');
    expect(
      renderToStaticMarkup(<RadarPanel onTriggerScan={() => {}} onClearScan={() => {}} />),
    ).toContain('SPATIAL RADAR');

    // Inspector displays LOCK / UNLOCK & CAM LOCKED badge
    const lockedInspectorHtml = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={ISS_TELEMETRY}
        orbitSampleCount={180}
        isLocked={true}
        onClear={() => {}}
        onToggleLock={() => {}}
      />,
    );
    expect(lockedInspectorHtml).toContain('UNLOCK');
    expect(lockedInspectorHtml).toContain('CAM LOCKED');

    // LayerPanel renders all 6 layer toggles, filtered counts, STARLINK, >= 10 km, and search hits
    const layerHtml = renderToStaticMarkup(
      <LayerPanelView
        layers={{
          satellites: true,
          flights: true,
          ships: false,
          cables: true,
          earthquakes: true,
          clouds: true,
        }}
        counts={{
          visibleSatellites: 142,
          totalSatellites: 2500,
          visibleFlights: 85,
          totalFlights: 320,
          visibleShips: 320,
          totalShips: 320,
          cables: 15,
          earthquakes: 10,
        }}
        filters={{
          ...DEFAULT_ENTITY_FILTERS,
          satelliteGroup: 'STARLINK',
          minFlightAltitudeM: 10_000,
          searchQuery: 'EVA',
        }}
        searchMatches={[
          { kind: 'flights', id: 0x899001, label: 'EVA101', detail: '11200 m' },
        ]}
        onToggleLayer={() => {}}
        onSelectSatelliteGroup={() => {}}
        onSetMinFlightAltitudeM={() => {}}
        onSetSearchQuery={() => {}}
        onResetFilters={() => {}}
      />,
    );
    expect(layerHtml).toContain('Satellites');
    expect(layerHtml).toContain('Flights');
    expect(layerHtml).toContain('Ships');
    expect(layerHtml).toContain('Cables');
    expect(layerHtml).toContain('Earthquakes');
    expect(layerHtml).toContain('Clouds');
    expect(layerHtml).toContain('142/2,500');
    expect(layerHtml).toContain('85/320');
    expect(layerHtml).toContain('OFF');
    expect(layerHtml).toContain('STARLINK');
    expect(layerHtml).toContain('&gt;= 10 km');
    expect(layerHtml).toContain('EVA101');
    expect(layerHtml).toContain('RESET');

    // RadarPanel renders active 500 km scan coordinates and matched contacts
    const radarHtml = renderToStaticMarkup(
      <RadarPanelView
        radarArmed={false}
        radarQuery={{
          centerLat: 25.033,
          centerLon: 121.5654,
          radiusKm: 500,
          satellites: [25544],
          flights: [0x899001],
          ships: [987_654_321],
        }}
        satelliteHits={[
          {
            id: 25544,
            kind: 'satellite',
            label: 'ISS (ZARYA)',
            distanceKm: 185.2,
            lat: 25.5,
            lon: 121.8,
          },
        ]}
        flightHits={[
          {
            id: 0x899001,
            kind: 'flights',
            label: 'EVA101',
            distanceKm: 42.7,
            lat: 25.1,
            lon: 121.2,
          },
        ]}
        shipHits={[
          {
            id: 987_654_321,
            kind: 'ships',
            label: 'EVER VOYAGER 102',
            distanceKm: 210.4,
            lat: 24.1,
            lon: 119.8,
          },
        ]}
        onToggleArm={() => {}}
        onTriggerScan={() => {}}
        onClearScan={() => {}}
      />,
    );
    expect(radarHtml).toContain('R 500 km');
    expect(radarHtml).toContain('ALL 3');
    expect(radarHtml).toContain('FLT 1');
    expect(radarHtml).toContain('SHP 1');
    expect(radarHtml).toContain('SAT 1');
    expect(radarHtml).toContain('ISS (ZARYA)');
    expect(radarHtml).toContain('EVA101');
    expect(radarHtml).toContain('EVER VOYAGER 102');
  });

  it('renders Phase 4 TopBar quality indicator and LayerPanel quality/Bloom override controls (AC-17)', () => {
    const degradedTopBar = renderToStaticMarkup(
      <TopBarView
        simTimeMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        timeScale={1}
        paused={false}
        fps={28}
        satelliteCount={2500}
        flightCount={320}
        shipCount={320}
        connectionStatus="replay"
        tleSource="fallback"
        qualityTier="medium"
        autoDegraded={true}
      />,
    );
    expect(degradedTopBar).toContain('GFX: medium!');

    const degradedLayerPanel = renderToStaticMarkup(
      <LayerPanelView
        layers={{
          satellites: true,
          flights: true,
          ships: true,
          cables: true,
          earthquakes: true,
          clouds: true,
        }}
        counts={{
          visibleSatellites: 2500,
          totalSatellites: 2500,
          visibleFlights: 320,
          totalFlights: 320,
          visibleShips: 320,
          totalShips: 320,
          cables: 15,
          earthquakes: 10,
        }}
        filters={DEFAULT_ENTITY_FILTERS}
        searchMatches={[]}
        onToggleLayer={() => {}}
        onSelectSatelliteGroup={() => {}}
        onSetMinFlightAltitudeM={() => {}}
        onSetSearchQuery={() => {}}
        onResetFilters={() => {}}
        qualityTier="medium"
        qualityOverride="auto"
        bloomEnabled={false}
        effectiveDprCap={1.25}
        autoDegraded={true}
        onSetQualityOverride={() => {}}
      />,
    );
    expect(degradedLayerPanel).toContain('RENDER QUALITY');
    expect(degradedLayerPanel).toContain('AUTO-DEGRADED (MEDIUM)');
    expect(degradedLayerPanel).toContain('BLOOM OFF');
    expect(degradedLayerPanel).toContain('DPR &lt;= 1.25x');
    expect(degradedLayerPanel).toContain('AUTO');
    expect(degradedLayerPanel).toContain('HIGH');
    expect(degradedLayerPanel).toContain('MED');
    expect(degradedLayerPanel).toContain('LOW');
  });
});
