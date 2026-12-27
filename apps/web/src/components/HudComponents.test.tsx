import type { SatelliteTelemetry } from '@meridian/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translateCountry } from '../i18n/translations';
import { useMeridianStore } from '../store/useMeridianStore';
import { DEFAULT_ENTITY_FILTERS } from '../utils/entityFilters';
import {
  buildMonotoneSvgPath,
  computeFlightProfileStats,
  estimateMachNumber,
} from './AltitudeReferenceChart';
import { Inspector, InspectorView } from './Inspector';
import { LayerPanel, LayerPanelView } from './LayerPanel';
import { RadarPanel, RadarPanelView } from './RadarPanel';
import {
  TimeScrubber,
  TimeScrubberView,
  createTimeScrubberHandlers,
  formatSimOffset,
  formatUtcInputValue,
  parseUtcInputValue,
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
    expect(selectedHtml).toContain('25.0330°N');
    expect(selectedHtml).toContain('121.5654°E');
    expect(selectedHtml).toContain('+90 MIN (180 PTS)');
    expect(selectedHtml).toContain('inspector-copy-btn');
    expect(selectedHtml).toContain('title=');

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

  it('supports switching UI languages across en, zh-TW, zh-CN, and ja', () => {
    const store = useMeridianStore.getState();

    // Switch to Traditional Chinese (zh-TW) in Zustand store and render views with store.locale
    store.setLocale('zh-TW');
    expect(useMeridianStore.getState().locale).toBe('zh-TW');
    const twLocale = useMeridianStore.getState().locale;

    const twTopBar = renderToStaticMarkup(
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
        locale={twLocale}
      />,
    );
    const twLayerPanel = renderToStaticMarkup(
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
        locale={twLocale}
      />,
    );
    const twInspector = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        orbitSampleCount={0}
        onClear={() => {}}
        locale={twLocale}
      />,
    );
    const twRadar = renderToStaticMarkup(
      <RadarPanelView
        radarArmed={false}
        radarQuery={null}
        satelliteHits={[]}
        flightHits={[]}
        shipHits={[]}
        onToggleArm={() => {}}
        onTriggerScan={() => {}}
        onClearScan={() => {}}
        locale={twLocale}
      />,
    );
    const twTime = renderToStaticMarkup(
      <TimeScrubberView
        paused={false}
        timeScale={1}
        simTimeMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        referenceNowMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        onTogglePause={() => {}}
        onSelectScale={() => {}}
        onResetLive={() => {}}
        locale={twLocale}
      />,
    );

    expect(twTopBar).toContain('全球 3D 即時遙測');
    expect(twTopBar).toContain('topbar-locale-select');
    expect(twTopBar).toContain('繁體中文');
    expect(twTopBar).toContain('<h1');
    expect(twLayerPanel).toContain('圖層與篩選');
    expect(twLayerPanel).toContain('即時航班');
    expect(twLayerPanel).toContain('海上船隻');
    expect(twLayerPanel).toContain('像素比 &lt;= 2.00x');
    expect(twLayerPanel).toContain('地球光照模式');
    expect(twLayerPanel).toContain('真實日夜');
    expect(twLayerPanel).toContain('全亮地圖');
    expect(twLayerPanel).toContain('資料來源模式');
    expect(twLayerPanel).toContain('離線示範');
    expect(twLayerPanel).toContain('即時連線');
    expect(twInspector).toContain('目標檢視器');
    expect(twRadar).toContain('空間雷達');
    expect(twRadar).toContain('台北');
    expect(twTime).toContain('暫停');

    // Localized dynamic Inspector values (categories, countries, orbital regimes/groups) + hidden target banner
    const twShipInspector = renderToStaticMarkup(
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
          lat: 24.1234,
          lon: 119.8765,
          alt: 0,
          heading: 30,
          speed: 9.5,
          lastSeenMs: Date.UTC(2026, 11, 26, 12, 0, 0),
        }}
        orbitSampleCount={0}
        hiddenReason="layer"
        onClear={() => {}}
        onRestoreVisibility={() => {}}
        locale="zh-TW"
      />,
    );
    expect(twShipInspector).toContain('貨櫃輪');
    expect(twShipInspector).toContain('台灣');
    expect(twShipInspector).toContain('inspector-hidden-banner');
    expect(twShipInspector).toContain('重新顯示目標');

    const twSatInspector = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={ISS_TELEMETRY}
        orbitSampleCount={180}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(twSatInspector).toContain('低軌道 LEO');
    expect(twSatInspector).toContain('太空站');

    const twFlightInspector = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          id: 9015297,
          entityId: 9015297,
          layer: 'flights',
          callsign: 'EVA100',
          name: 'EVA100 Commercial',
          originCountry: 'Taiwan',
          category: 'Heavy',
          lat: 25.033,
          lon: 121.5654,
          alt: 10942,
          heading: 45,
          speed: 250,
          lastSeenMs: Date.UTC(2026, 11, 26, 12, 0, 0),
        }}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(twFlightInspector).toContain('EVA100 民航');
    expect(twFlightInspector).toContain('重型機');
    expect(twFlightInspector).toContain('台灣');

    // Switch to Simplified Chinese (zh-CN) & Japanese (ja)
    store.setLocale('zh-CN');
    expect(useMeridianStore.getState().locale).toBe('zh-CN');
    const cnTopBar = renderToStaticMarkup(
      <TopBarView
        simTimeMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        timeScale={1}
        paused={false}
        fps={60}
        satelliteCount={2500}
        connectionStatus="replay"
        tleSource="fallback"
        locale={useMeridianStore.getState().locale}
      />,
    );
    expect(cnTopBar).toContain('全球 3D 实时遥测');

    store.setLocale('ja');
    expect(useMeridianStore.getState().locale).toBe('ja');
    const jaTopBar = renderToStaticMarkup(
      <TopBarView
        simTimeMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        timeScale={1}
        paused={false}
        fps={60}
        satelliteCount={2500}
        connectionStatus="replay"
        tleSource="fallback"
        locale={useMeridianStore.getState().locale}
      />,
    );
    expect(jaTopBar).toContain('グローバル 3D テレメトリ');

    // Verify TopBar HUD toggle label is strictly localized per locale (en=HUD, zh=面板, ja=パネル)
    const enHudTopBar = renderToStaticMarkup(
      <TopBarView
        simTimeMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        timeScale={1}
        paused={false}
        fps={60}
        satelliteCount={2500}
        connectionStatus="replay"
        tleSource="fallback"
        locale="en"
        onToggleHud={() => {}}
      />,
    );
    const jaHudTopBar = renderToStaticMarkup(
      <TopBarView
        simTimeMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        timeScale={1}
        paused={false}
        fps={60}
        satelliteCount={2500}
        connectionStatus="replay"
        tleSource="fallback"
        locale="ja"
        onToggleHud={() => {}}
      />,
    );
    expect(enHudTopBar).toContain('>HUD<');
    expect(enHudTopBar).not.toContain('パネル');
    expect(jaHudTopBar).toContain('>パネル<');

    // Restore English default
    store.setLocale('en');
    expect(useMeridianStore.getState().locale).toBe('en');
  });

  it('renders Point-in-Time History popover, recorded timeline slider, honest coverage badges, and TopBar HISTORY badge', () => {
    const targetMs = Date.UTC(2024, 3, 3, 6, 0, 0);
    expect(formatUtcInputValue(targetMs)).toBe('2024-04-03T06:00');
    expect(parseUtcInputValue('2024-04-03T06:00')).toBe(targetMs);
    expect(parseUtcInputValue('not-a-date')).toBeNull();

    const historyTopBarEn = renderToStaticMarkup(
      <TopBarView
        simTimeMs={targetMs}
        historicalMode={true}
        timeScale={1}
        paused={true}
        fps={60}
        satelliteCount={2500}
        connectionStatus="live"
        tleSource="live"
        locale="en"
      />,
    );
    expect(historyTopBarEn).toContain('HISTORY');

    const historyTopBarTw = renderToStaticMarkup(
      <TopBarView
        simTimeMs={targetMs}
        historicalMode={true}
        timeScale={1}
        paused={true}
        fps={60}
        satelliteCount={2500}
        connectionStatus="live"
        tleSource="live"
        locale="zh-TW"
      />,
    );
    expect(historyTopBarTw).toContain('歷史回溯');

    const historyPopoverHtml = renderToStaticMarkup(
      <TimeScrubberView
        paused={true}
        historicalMode={true}
        historyOpen={true}
        timeScale={1}
        simTimeMs={targetMs}
        referenceNowMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        historyStatus={{
          hasRecordedHistory: true,
          recording: true,
          earliestMs: targetMs - 600_000,
          latestMs: targetMs,
          flightFrameCount: 42,
          shipFrameCount: 84,
          maxRetentionSec: 21_600,
          recordedTimestamps: [targetMs - 600_000, targetMs],
        }}
        historyCoverage={{
          requestedMs: targetMs,
          flightsAvailable: false,
          flightsSnapshotMs: null,
          flightCount: 0,
          shipsAvailable: true,
          shipsSnapshotMs: targetMs - 10_000,
          shipCount: 1451,
          earthquakeSource: 'live',
          earthquakeCount: 151,
        }}
        onTogglePause={() => {}}
        onSelectScale={() => {}}
        onResetLive={() => {}}
        locale="zh-TW"
      />,
    );
    expect(historyPopoverHtml).toContain('歷史時間點回溯');
    expect(historyPopoverHtml).toContain('min="1970-01-01T00:00"');
    expect(historyPopoverHtml).toContain('2024/04/03 花蓮強震 M7.4');
    expect(historyPopoverHtml).toContain('time-history-slider');
    expect(historyPopoverHtml).toContain('USGS 地震 (24H)：151 筆');
    expect(historyPopoverHtml).toContain('航班：此時段無錄製紀錄');
    expect(historyPopoverHtml).toContain('船隻：1,451');
  });

  it('renders rich Flight Altitude Comparison Chart, Track Profile, Earthquake Inspector, and Submarine Cable Inspector', () => {
    expect(estimateMachNumber(245, 10_668)).toBeGreaterThan(0.75);
    expect(estimateMachNumber(245, 10_668)).toBeLessThan(0.9);

    const richFlightHtml = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          id: 0x899001,
          entityId: 0x899001,
          layer: 'flights',
          callsign: 'EVA101',
          name: 'EVA101 Commercial',
          originCountry: 'Taiwan',
          category: 'Heavy',
          aircraftType: 'B77W',
          verticalRateMs: 4.5,
          squawk: '3421',
          lat: 25.033,
          lon: 121.5654,
          alt: 10_800,
          heading: 55,
          speed: 250,
          lastSeenMs: Date.UTC(2026, 11, 26, 12, 0, 0),
        }}
        selectedEntityTrack={[
          { timestampMs: Date.UTC(2026, 11, 26, 11, 55, 0), lat: 24.5, lon: 121.0, alt: 9_600, heading: 55, speed: 245 },
          { timestampMs: Date.UTC(2026, 11, 26, 12, 0, 0), lat: 25.033, lon: 121.5654, alt: 10_800, heading: 55, speed: 250 },
        ]}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(richFlightHtml).toContain('對照高度表');
    expect(richFlightHtml).toContain('台北 101');
    expect(richFlightHtml).toContain('玉山主峰');
    expect(richFlightHtml).toContain('聖母峰');
    expect(richFlightHtml).toContain('FL354');
    expect(richFlightHtml).toContain('爬升');
    expect(richFlightHtml).toContain('inspector-altitude-sparkline');
    expect(richFlightHtml).toContain('3421');

    const quakeHtml = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEarthquake={{
          id: 'us7000m9g4',
          lat: 23.81,
          lon: 121.56,
          depthKm: 34.8,
          magnitude: 7.4,
          place: '15 km S of Hualien City, Taiwan',
          timeMs: Date.UTC(2024, 3, 2, 23, 58, 12),
        }}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(quakeHtml).toContain('地震事件資訊');
    expect(quakeHtml).toContain('M 7.4');
    expect(quakeHtml).toContain('34.8 km');
    expect(quakeHtml).toContain('震源深度對照表');
    expect(quakeHtml).toContain('淺層地震');

    const cableHtml = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedCable={{
          id: 'apg',
          name: 'Asia Pacific Gateway (APG)',
          color: '#22d3ee',
          segmentCount: 48,
          estimatedLengthKm: 10_400,
          midpointLat: 24.5,
          midpointLon: 125.0,
          lengthLabel: '10,400 km',
          owners: 'Chunghwa Telecom, NTT',
          rfs: '2016 October',
          isPlanned: false,
          landingPoints: [
            { id: 'toucheng-tw', name: 'Toucheng, Taiwan', country: 'Taiwan' },
          ],
        }}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(cableHtml).toContain('海底光纖電纜');
    expect(cableHtml).toContain('Asia Pacific Gateway (APG)');
    expect(cableHtml).toContain('10,400 km');
    expect(cableHtml).toContain('Chunghwa Telecom, NTT');
    expect(cableHtml).toContain('Toucheng, Taiwan');
    expect(cableHtml).toContain('營運中');
    expect(cableHtml).toContain('電纜參考座標');
    expect(quakeHtml).toContain('震央座標');

    // Novice UAT fixes: Cargo split by layer, AIS vessel categories, independent draught display,
    // moored vessel badge, human-readable age, ground-speed Mach guard (>0.96), and invalid calendar date rejection
    expect(parseUtcInputValue('2026-02-29T00:00')).toBeNull();
    expect(parseUtcInputValue('2026-02-30T00:00')).toBeNull();

    const tailwindJetHtml = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          id: 0x899099,
          entityId: 0x899099,
          layer: 'flights',
          callsign: 'CAL024',
          category: 'Cargo',
          lat: 35.0,
          lon: 145.0,
          alt: 11_278,
          heading: 85,
          speed: 342,
          lastSeenMs: Date.UTC(2026, 11, 26, 12, 0, 0),
        }}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(tailwindJetHtml).toContain('貨機');
    expect(tailwindJetHtml).not.toContain('貨機 / 貨輪');
    expect(tailwindJetHtml).toContain('GS 665 kt');
    expect(tailwindJetHtml).not.toContain('M 1.16');

    const cargoShipHtml = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          id: 219861000,
          entityId: 219861000,
          layer: 'ships',
          callsign: 'OWGU2',
          name: 'MILAN MAERSK',
          category: 'Cargo',
          lengthM: 399,
          beamM: 58,
          draughtM: 11.2,
          lat: 25.1,
          lon: 121.7,
          alt: 0,
          heading: 180,
          speed: 0,
          lastSeenMs: Date.UTC(2026, 11, 26, 11, 53, 0),
        }}
        referenceNowMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(cargoShipHtml).toContain('貨輪');
    expect(cargoShipHtml).not.toContain('貨機 / 貨輪');
    expect(cargoShipHtml).toContain('399m × 58m');
    expect(cargoShipHtml).toContain('11.2 m');
    expect(cargoShipHtml).toContain('停泊 / 錨泊中');
    expect(cargoShipHtml).toContain('7 分鐘前更新');

    const tugShipHtml = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          id: 416007000,
          entityId: 416007000,
          layer: 'ships',
          callsign: 'CG132',
          category: 'Law Enforcement',
          lat: 25.1,
          lon: 121.7,
          alt: 0,
          heading: 90,
          speed: 6,
          lastSeenMs: Date.UTC(2026, 11, 26, 12, 0, 0),
        }}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(tugShipHtml).toContain('海巡 / 執法船');

    // Upgraded interactive EICAS Flight Profile Chart + single-point collecting fallback + Basemap switcher + Unified search tags + Expanded country i18n
    const profileStats = computeFlightProfileStats(
      [
        { timestampMs: Date.UTC(2026, 11, 26, 11, 50, 0), lat: 24.0, lon: 120.5, alt: 8_500, heading: 45, speed: 225 },
        { timestampMs: Date.UTC(2026, 11, 26, 11, 55, 0), lat: 24.5, lon: 121.0, alt: 10_200, heading: 50, speed: 242 },
        { timestampMs: Date.UTC(2026, 11, 26, 12, 0, 0), lat: 25.0, lon: 121.5, alt: 11_100, heading: 55, speed: 252 },
      ],
      11_100,
      252,
    );
    expect(profileStats.deltaAltM).toBe(2600);
    expect(profileStats.spanSec).toBe(600);
    expect(profileStats.yTicksM).toHaveLength(4);
    expect(
      buildMonotoneSvgPath([
        { x: 32, y: 80 },
        { x: 140, y: 40 },
        { x: 252, y: 20 },
      ]),
    ).toContain('C ');

    expect(richFlightHtml).toContain('軌跡高度與航速剖面圖');
    expect(richFlightHtml).toContain('inspector-altitude-profile-stats');
    expect(richFlightHtml).toContain('altitude-profile-speed-toggle');
    expect(richFlightHtml).toContain('+1,200 m');
    expect(richFlightHtml).toContain('10–12km');

    // Single-point flight renders projected trend chart instead of vanishing
    expect(tailwindJetHtml).toContain('inspector-altitude-profile-panel');
    expect(tailwindJetHtml).toContain('即時收錄中');

    // LayerPanel basemap switcher + unified cable/earthquake search matches
    const basemapPanelHtml = renderToStaticMarkup(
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
          cables: 735,
          earthquakes: 15,
        }}
        filters={{ ...DEFAULT_ENTITY_FILTERS, searchQuery: 'Taiwan' }}
        searchMatches={[
          { kind: 'cables', id: 'apg', label: 'Asia Pacific Gateway (APG)', detail: '~10,400 km' },
          { kind: 'earthquakes', id: 'eq-1', label: '15 km S of Hualien, Taiwan', detail: 'M 7.4' },
        ]}
        mapStyle="osm"
        activeTileZoom={14}
        onToggleLayer={() => {}}
        onSelectSatelliteGroup={() => {}}
        onSetMinFlightAltitudeM={() => {}}
        onSetSearchQuery={() => {}}
        onResetFilters={() => {}}
        locale="zh-TW"
      />,
    );
    expect(basemapPanelHtml).toContain('高清地表底圖');
    expect(basemapPanelHtml).toContain('map-style-osm');
    expect(basemapPanelHtml).toContain('map-style-topo');
    expect(basemapPanelHtml).toContain('map-style-dark');
    expect(basemapPanelHtml).toContain('map-style-globe');
    expect(basemapPanelHtml).toContain('高清 Z14');
    expect(basemapPanelHtml).toContain('海纜');
    expect(basemapPanelHtml).toContain('地震');
    expect(basemapPanelHtml).toContain('Asia Pacific Gateway (APG)');

    // Expanded maritime/aviation flag translations + direct ISO-2 support (including all 17 uncommon AIS registries)
    for (const country of [
      'Malta',
      'Bahamas',
      'Antigua and Barbuda',
      'Cyprus',
      'MH',
      'Aruba',
      'Dominica',
      'Equatorial Guinea',
      'Guinea',
      'Guinea-Bissau',
      'Mali',
      'Micronesia',
      'Monaco',
      'Mozambique',
      'Myanmar (Burma)',
      'Nauru',
      'Niue',
      'San Marino',
      'São Tomé & Príncipe',
      'Somalia',
      'St. Kitts & Nevis',
      'Zimbabwe',
    ]) {
      expect(translateCountry('zh-TW', country, 'N/A'), `Expected zh-TW localization for ${country}`).not.toBe(
        country,
      );
    }

    // Verified zh-TW placeholder uses FASTER (present in cable dataset) & speed toggle includes tooltip
    expect(basemapPanelHtml).toContain('FASTER');
    expect(basemapPanelHtml).not.toContain('APCN');
    expect(richFlightHtml).toContain('切換顯示對地航速');

    // Airline, Aircraft Model, Tail Registration, and Flight Route enrichment rendering (zh-TW & en)
    const enrichedFlightEntity = {
      id: 0x8990e6,
      entityId: 0x8990e6,
      layer: 'flights' as const,
      callsign: 'EVA198',
      name: 'EVA198 Commercial',
      originCountry: 'Taiwan',
      category: 'Heavy',
      aircraftType: 'B77W',
      aircraftModel: 'Boeing 777-300ER',
      registration: 'B-16725',
      airline: 'EVA Air',
      airlineIcao: 'EVA',
      airlineIata: 'BR',
      flightNumber: 'BR198',
      routeOrigin: { iata: 'TPE', icao: 'RCTP', city: 'Taipei' },
      routeDestination: { iata: 'NRT', icao: 'RJAA', city: 'Tokyo' },
      lat: 25.08,
      lon: 121.23,
      alt: 10_668,
      heading: 55,
      speed: 250,
      lastSeenMs: Date.UTC(2026, 11, 26, 12, 0, 0),
    };
    const enrichedFlightTw = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={enrichedFlightEntity}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(enrichedFlightTw).toContain('inspector-airline');
    expect(enrichedFlightTw).toContain('長榮航空 · BR198');
    expect(enrichedFlightTw).toContain('inspector-aircraft-model');
    expect(enrichedFlightTw).toContain('Boeing 777-300ER (B77W)');
    expect(enrichedFlightTw).toContain('inspector-registration');
    expect(enrichedFlightTw).toContain('B-16725');
    expect(enrichedFlightTw).toContain('inspector-flight-route');
    expect(enrichedFlightTw).toContain('TPE');
    expect(enrichedFlightTw).toContain('NRT');
    expect(enrichedFlightTw).toContain('Taipei');
    expect(enrichedFlightTw).toContain('Tokyo');

    const enrichedFlightEn = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={enrichedFlightEntity}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="en"
      />,
    );
    expect(enrichedFlightEn).toContain('EVA Air · BR198');
    expect(enrichedFlightEn).toContain('REGISTRATION');
    expect(enrichedFlightEn).toContain('ROUTE');

    // Offline callsign fallback without online enrichment still resolves airline + IATA flight number
    const offlineCallsignTw = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          id: 0x899002,
          entityId: 0x899002,
          layer: 'flights',
          callsign: 'SJX800',
          originCountry: 'Taiwan',
          lat: 25.1,
          lon: 121.6,
          alt: 10_200,
          heading: 60,
          speed: 240,
          lastSeenMs: Date.UTC(2026, 11, 26, 12, 0, 0),
        }}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(offlineCallsignTw).toContain('星宇航空 · JX800');
    expect(offlineCallsignTw).not.toContain('inspector-flight-route');

    // Plan A: Zero-key great-circle route progress, ETE, and estimated departure/arrival times
    const refTimeMs = Date.UTC(2026, 11, 27, 9, 0, 0);
    const planAFlightTw = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          ...enrichedFlightEntity,
          lat: 29.8,
          lon: 130.0,
          speed: 250,
          alt: 10_668,
          lastSeenMs: refTimeMs,
          routeOrigin: { iata: 'TPE', icao: 'RCTP', city: 'Taipei', lat: 25.0777, lon: 121.2328 },
          routeDestination: { iata: 'NRT', icao: 'RJAA', city: 'Tokyo', lat: 35.7647, lon: 140.3864 },
        }}
        referenceNowMs={refTimeMs}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(planAFlightTw).toContain('inspector-schedule-source');
    expect(planAFlightTw).toContain('航速推算');
    expect(planAFlightTw).toContain('inspector-route-progress');
    expect(planAFlightTw).toContain('inspector-flight-ete');
    expect(planAFlightTw).toContain('預計剩餘');
    expect(planAFlightTw).toContain('inspector-flight-schedule');
    expect(planAFlightTw).toContain('起飛時間');
    expect(planAFlightTw).toContain('預計降落');
    expect(planAFlightTw).toContain('推算');
    expect(planAFlightTw).toContain('UTC');

    // Plan B: Official AirLabs schedule card with actual/scheduled times, delay badge & terminal/gate
    const planBFlightTw = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          ...enrichedFlightEntity,
          lat: 29.8,
          lon: 130.0,
          speed: 250,
          alt: 10_668,
          lastSeenMs: refTimeMs,
          routeOrigin: {
            iata: 'TPE',
            icao: 'RCTP',
            city: 'Taipei',
            lat: 25.0777,
            lon: 121.2328,
            terminal: '2',
            gate: 'C8',
          },
          routeDestination: {
            iata: 'NRT',
            icao: 'RJAA',
            city: 'Tokyo',
            lat: 35.7647,
            lon: 140.3864,
            terminal: '1',
            gate: '45',
          },
          flightSchedule: {
            source: 'airlabs',
            status: 'en-route',
            departureScheduledMs: Date.UTC(2026, 11, 27, 7, 30),
            departureActualMs: Date.UTC(2026, 11, 27, 7, 45),
            arrivalScheduledMs: Date.UTC(2026, 11, 27, 10, 20),
            arrivalEstimatedMs: Date.UTC(2026, 11, 27, 10, 35),
            departureDelayMin: 15,
            arrivalDelayMin: 15,
          },
        }}
        referenceNowMs={refTimeMs}
        orbitSampleCount={0}
        onClear={() => {}}
        locale="zh-TW"
      />,
    );
    expect(planBFlightTw).toContain('即時班表');
    expect(planBFlightTw).toContain('inspector-flight-delay');
    expect(planBFlightTw).toContain('延誤 15 分');
    expect(planBFlightTw).toContain('T2 · C8');
    expect(planBFlightTw).toContain('T1 · G45');
    expect(planBFlightTw).toContain('07:45 UTC');
    expect(planBFlightTw).toContain('10:35 UTC');
    expect(planBFlightTw).toContain('表定 07:30 UTC');
    expect(planBFlightTw).toContain('表定 10:20 UTC');

    // Auto IP / Local Timezone rendering across TopBar, Inspector (Flight + Earthquake), and TimeScrubber
    const taipeiTopBar = renderToStaticMarkup(
      <TopBarView
        simTimeMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        timeScale={1}
        paused={false}
        fps={60}
        satelliteCount={2500}
        connectionStatus="live"
        tleSource="live"
        timeZone="Asia/Taipei"
        timeZoneMode="auto"
        detectedTimeZone="Asia/Taipei"
        timeZoneSource="ip"
        timeZoneLocation="Taipei, Taiwan"
        onToggleTimeZoneMode={() => {}}
        locale="zh-TW"
      />,
    );
    expect(taipeiTopBar).toContain('2026-12-26 20:00:00 UTC+8');
    expect(taipeiTopBar).toContain('topbar-tz-toggle');
    expect(taipeiTopBar).toContain('IP UTC+8');
    expect(taipeiTopBar).toContain('Asia/Taipei（Taipei, Taiwan）');

    const taipeiFlightInspector = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEntity={{
          ...enrichedFlightEntity,
          lat: 29.8,
          lon: 130.0,
          speed: 250,
          alt: 10_668,
          lastSeenMs: refTimeMs,
          routeOrigin: { iata: 'TPE', icao: 'RCTP', city: 'Taipei', lat: 25.0777, lon: 121.2328 },
          routeDestination: { iata: 'NRT', icao: 'RJAA', city: 'Tokyo', lat: 35.7647, lon: 140.3864 },
          flightSchedule: {
            source: 'airlabs',
            status: 'en-route',
            departureScheduledMs: Date.UTC(2026, 11, 27, 7, 30),
            departureActualMs: Date.UTC(2026, 11, 27, 7, 45),
            arrivalScheduledMs: Date.UTC(2026, 11, 27, 10, 20),
            arrivalEstimatedMs: Date.UTC(2026, 11, 27, 10, 35),
          },
        }}
        referenceNowMs={refTimeMs}
        orbitSampleCount={0}
        onClear={() => {}}
        timeZone="Asia/Taipei"
        locale="zh-TW"
      />,
    );
    expect(taipeiFlightInspector).toContain('15:45 UTC+8');
    expect(taipeiFlightInspector).toContain('18:35 UTC+8');

    const taipeiQuakeInspector = renderToStaticMarkup(
      <InspectorView
        selectedSatellite={null}
        selectedEarthquake={{
          id: 'us7000m9g4',
          lat: 23.81,
          lon: 121.56,
          depthKm: 34.8,
          magnitude: 7.4,
          place: '15 km S of Hualien City, Taiwan',
          timeMs: Date.UTC(2024, 3, 2, 23, 58, 12),
        }}
        orbitSampleCount={0}
        onClear={() => {}}
        timeZone="Asia/Taipei"
        locale="zh-TW"
      />,
    );
    expect(taipeiQuakeInspector).toContain('發震時間 (UTC+8)');
    expect(taipeiQuakeInspector).toContain('2024-04-03 07:58:12 UTC+8');

    const taipeiHistoryPopover = renderToStaticMarkup(
      <TimeScrubberView
        paused={true}
        historicalMode={true}
        historyOpen={true}
        timeScale={1}
        simTimeMs={Date.UTC(2024, 3, 3, 0, 0, 0)}
        referenceNowMs={Date.UTC(2026, 11, 26, 12, 0, 0)}
        onTogglePause={() => {}}
        onSelectScale={() => {}}
        onResetLive={() => {}}
        timeZone="Asia/Taipei"
        locale="zh-TW"
      />,
    );
    expect(taipeiHistoryPopover).toContain('目標時間 (UTC+8)');
    expect(taipeiHistoryPopover).toContain('value="2024-04-03T08:00"');
  });
});
