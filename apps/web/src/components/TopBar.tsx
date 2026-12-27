import type { QualityTier } from '@meridian/shared';
import {
  SUPPORTED_LOCALES,
  getMessages,
  isSupportedLocale,
  type Locale,
} from '../i18n/translations';
import {
  selectEffectiveTimeZone,
  useMeridianStore,
  type ConnectionStatus,
  type LayerVisibility,
  type TimeZoneMode,
  type TimeZoneSource,
  type TleSourceStatus,
} from '../store/useMeridianStore';
import {
  formatTimeZoneOffsetLabel,
  formatTimestampInTimeZone,
} from '../utils/timezone';

export function formatUtcTimestamp(epochMs: number, timeZone = 'UTC'): string {
  return formatTimestampInTimeZone(epochMs, timeZone);
}

function formatMetricCount(
  visible: number,
  total: number,
  layerOn: boolean,
  offLabel: string,
): string {
  if (!layerOn) return offLabel;
  if (visible !== total && total > 0) {
    return `${visible.toLocaleString('en-US')}/${total.toLocaleString('en-US')}`;
  }
  return total.toLocaleString('en-US');
}

export interface TopBarViewProps {
  simTimeMs: number;
  liveClock?: boolean;
  historicalMode?: boolean;
  timeScale: number;
  paused: boolean;
  fps: number;
  satelliteCount: number;
  flightCount?: number;
  shipCount?: number;
  visibleSatelliteCount?: number;
  visibleFlightCount?: number;
  visibleShipCount?: number;
  layers?: Pick<LayerVisibility, 'satellites' | 'flights' | 'ships'>;
  connectionStatus: ConnectionStatus;
  tleSource: TleSourceStatus;
  qualityTier?: QualityTier;
  autoDegraded?: boolean;
  referenceNowMs?: number;
  timeZone?: string;
  timeZoneMode?: TimeZoneMode;
  detectedTimeZone?: string;
  timeZoneSource?: TimeZoneSource;
  timeZoneLocation?: string | null;
  onToggleTimeZoneMode?: () => void;
  locale?: Locale;
  onChangeLocale?: (locale: Locale) => void;
  hudExpanded?: boolean;
  onToggleHud?: () => void;
}

export function TopBarView({
  simTimeMs,
  liveClock,
  historicalMode = false,
  timeScale,
  paused,
  fps,
  satelliteCount,
  flightCount = 0,
  shipCount = 0,
  visibleSatelliteCount = satelliteCount,
  visibleFlightCount = flightCount,
  visibleShipCount = shipCount,
  layers = { satellites: true, flights: true, ships: true },
  connectionStatus,
  tleSource,
  qualityTier = 'high',
  autoDegraded = false,
  referenceNowMs = Date.now(),
  timeZone = 'UTC',
  timeZoneMode = 'utc',
  detectedTimeZone = timeZone,
  timeZoneSource = 'system',
  timeZoneLocation = null,
  onToggleTimeZoneMode,
  locale = 'en',
  onChangeLocale,
  hudExpanded = true,
  onToggleHud,
}: TopBarViewProps) {
  const messages = getMessages(locale);
  const t = messages.topBar;
  const appT = messages.app;
  const offLabel = messages.layers.off;

  const isLive =
    !historicalMode &&
    !paused &&
    timeScale === 1 &&
    (liveClock === true || Math.abs(simTimeMs - referenceNowMs) < 3000);
  const modeLabel = historicalMode
    ? paused
      ? `${t.simHistory} · ${t.simPaused}`
      : timeScale > 1
        ? `${t.simHistory} ${timeScale}x`
        : t.simHistory
    : paused
      ? t.simPaused
      : isLive
        ? t.simLive
        : `${t.simPrefix} ${timeScale}x`;
  const modeTone = historicalMode
    ? 'border-violet-400/70 bg-violet-500/20 text-violet-200'
    : paused
      ? 'border-hud-amber/50 bg-hud-amber/15 text-hud-amber'
      : !isLive
        ? 'border-hud-amber/50 bg-hud-amber/15 text-hud-amber'
        : 'border-hud-accent/40 bg-hud-accent/10 text-hud-accent';

  const linkTone =
    connectionStatus === 'live'
      ? 'text-emerald-400'
      : connectionStatus === 'replay'
        ? 'text-hud-amber'
        : 'text-slate-400';

  const qualityTone = autoDegraded
    ? 'text-hud-amber'
    : qualityTier === 'high'
      ? 'text-hud-accent'
      : 'text-slate-300';

  const satFiltered = layers.satellites && visibleSatelliteCount !== satelliteCount && satelliteCount > 0;
  const fltFiltered = layers.flights && visibleFlightCount !== flightCount && flightCount > 0;
  const shpFiltered = layers.ships && visibleShipCount !== shipCount && shipCount > 0;
  const activeTzOffset = formatTimeZoneOffsetLabel(timeZone, simTimeMs);
  const tzSourceLabel = timeZoneSource === 'ip' ? t.tzSourceIp : t.tzSourceSystem;
  const tzTooltip =
    timeZoneMode === 'auto'
      ? t.tzAutoTooltip(detectedTimeZone, tzSourceLabel, timeZoneLocation)
      : t.tzUtcTooltip(detectedTimeZone);

  return (
    <header
      className="pointer-events-auto flex w-full shrink-0 flex-wrap items-center justify-between gap-x-2.5 gap-y-1 border border-hud-border bg-hud-panel px-3 py-1.5 text-[11px] tracking-wider backdrop-blur-sm"
      data-testid="meridian-topbar"
    >
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-full bg-hud-accent shadow-[0_0_8px_#38bdf8]" />
        <h1 className="text-xs font-semibold text-hud-accent">MERIDIAN</h1>
        <span className="hidden text-slate-400 xl:inline">{t.subtitle}</span>
      </div>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 tabular-nums text-slate-300">
        <span
          className={`border px-1.5 py-0.5 text-[10px] font-semibold tracking-widest ${modeTone}`}
          title={t.tooltips.simMode}
          data-testid="topbar-sim-mode"
        >
          {modeLabel}
        </span>
        <span
          className="select-text text-slate-100"
          title={tzTooltip}
          data-testid="topbar-utc-clock"
        >
          {formatUtcTimestamp(simTimeMs, timeZone)}
        </span>
        {onToggleTimeZoneMode && (
          <button
            type="button"
            onClick={onToggleTimeZoneMode}
            aria-label={t.tzToggleAria}
            aria-pressed={timeZoneMode === 'auto'}
            title={tzTooltip}
            data-testid="topbar-tz-toggle"
            className={`border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider transition ${
              timeZoneMode === 'auto'
                ? timeZoneSource === 'ip'
                  ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300 hover:border-emerald-400'
                  : 'border-hud-accent/50 bg-hud-accent/10 text-hud-accent hover:border-hud-accent'
                : 'border-hud-border/70 bg-slate-900/70 text-slate-300 hover:border-hud-accent hover:text-hud-accent'
            }`}
          >
            {timeZoneMode === 'auto'
              ? `${timeZoneSource === 'ip' ? 'IP' : 'TZ'} ${activeTzOffset}`
              : 'UTC'}
          </button>
        )}
        <span
          className={
            !layers.satellites
              ? 'text-slate-400 line-through'
              : satFiltered
                ? 'font-semibold text-hud-amber'
                : 'text-sky-300'
          }
          title={t.tooltips.sat}
          data-testid="topbar-sat-count"
        >
          {t.satLabel}: {formatMetricCount(visibleSatelliteCount, satelliteCount, layers.satellites, offLabel)}
        </span>
        <span
          className={
            !layers.flights
              ? 'text-slate-400 line-through'
              : fltFiltered
                ? 'font-semibold text-hud-amber'
                : 'text-amber-300'
          }
          title={t.tooltips.flt}
          data-testid="topbar-flight-count"
        >
          {t.fltLabel}: {formatMetricCount(visibleFlightCount, flightCount, layers.flights, offLabel)}
        </span>
        <span
          className={
            !layers.ships
              ? 'text-slate-400 line-through'
              : shpFiltered
                ? 'font-semibold text-hud-amber'
                : 'text-emerald-300'
          }
          title={t.tooltips.shp}
          data-testid="topbar-ship-count"
        >
          {t.shpLabel}: {formatMetricCount(visibleShipCount, shipCount, layers.ships, offLabel)}
        </span>
        <span title={t.tooltips.fps} data-testid="topbar-fps">
          {t.fpsLabel}: {fps}
        </span>
        <span
          className={`uppercase ${qualityTone}`}
          title={autoDegraded ? t.tooltips.gfxAutoDegraded : t.tooltips.gfx}
          data-testid="topbar-quality-tier"
        >
          {t.gfxLabel}: {t.qualityTiers[qualityTier]}
          {autoDegraded ? '!' : ''}
        </span>
        <span
          className="uppercase text-slate-300"
          title={t.tooltips.tle}
          data-testid="topbar-tle-source"
        >
          {t.tleLabel}: {t.tleSources[tleSource]}
        </span>
        <span
          className={`uppercase ${linkTone}`}
          title={t.tooltips.link}
          data-testid="topbar-link-status"
        >
          {t.linkLabel}: {t.linkStatuses[connectionStatus]}
        </span>
        {onToggleHud && (
          <button
            type="button"
            onClick={onToggleHud}
            aria-pressed={hudExpanded}
            title={appT.toggleHudTooltip}
            data-testid="topbar-hud-toggle"
            className={`border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider transition ${
              hudExpanded
                ? 'border-hud-border/70 bg-slate-900/70 text-slate-200 hover:border-hud-accent hover:text-hud-accent'
                : 'border-hud-amber bg-hud-amber/20 text-hud-amber'
            }`}
          >
            {appT.toggleHudShort}
          </button>
        )}
        <select
          aria-label={t.languageAria}
          title={t.tooltips.language}
          value={locale}
          onChange={(e) => {
            if (isSupportedLocale(e.target.value)) {
              onChangeLocale?.(e.target.value);
            }
          }}
          data-testid="topbar-locale-select"
          className="cursor-pointer border border-hud-border/70 bg-slate-950/90 px-1.5 py-0.5 text-[11px] font-medium text-slate-100 transition hover:border-hud-accent focus:border-hud-accent"
        >
          {SUPPORTED_LOCALES.map((opt) => (
            <option key={opt.code} value={opt.code} className="bg-slate-950 text-slate-100">
              {opt.nativeLabel}
            </option>
          ))}
        </select>
      </div>
    </header>
  );
}

export interface TopBarProps {
  hudExpanded?: boolean;
  onToggleHud?: () => void;
}

export function TopBar({ hudExpanded = true, onToggleHud }: TopBarProps) {
  const simTimeMs = useMeridianStore((s) => s.simTimeMs);
  const liveClock = useMeridianStore((s) => s.liveClock);
  const historicalMode = useMeridianStore((s) => s.historicalMode);
  const timeScale = useMeridianStore((s) => s.timeScale);
  const paused = useMeridianStore((s) => s.paused);
  const fps = useMeridianStore((s) => s.fps);
  const satelliteCount = useMeridianStore((s) => s.satelliteCount);
  const flightCount = useMeridianStore((s) => s.flightCount);
  const shipCount = useMeridianStore((s) => s.shipCount);
  const visibleSatelliteCount = useMeridianStore((s) => s.visibleSatelliteCount);
  const visibleFlightCount = useMeridianStore((s) => s.visibleFlightCount);
  const visibleShipCount = useMeridianStore((s) => s.visibleShipCount);
  const layers = useMeridianStore((s) => s.layers);
  const connectionStatus = useMeridianStore((s) => s.connectionStatus);
  const tleSource = useMeridianStore((s) => s.tleSource);
  const qualityTier = useMeridianStore((s) => s.qualityTier);
  const autoDegraded = useMeridianStore((s) => s.autoDegraded);
  const timeZoneMode = useMeridianStore((s) => s.timeZoneMode);
  const detectedTimeZone = useMeridianStore((s) => s.detectedTimeZone);
  const timeZoneSource = useMeridianStore((s) => s.timeZoneSource);
  const timeZoneLocation = useMeridianStore((s) => s.timeZoneLocation);
  const toggleTimeZoneMode = useMeridianStore((s) => s.toggleTimeZoneMode);
  const effectiveTimeZone = selectEffectiveTimeZone({ timeZoneMode, detectedTimeZone });
  const locale = useMeridianStore((s) => s.locale);
  const setLocale = useMeridianStore((s) => s.setLocale);

  return (
    <TopBarView
      simTimeMs={simTimeMs}
      liveClock={liveClock}
      historicalMode={historicalMode}
      timeScale={timeScale}
      paused={paused}
      fps={fps}
      satelliteCount={satelliteCount}
      flightCount={flightCount}
      shipCount={shipCount}
      visibleSatelliteCount={visibleSatelliteCount}
      visibleFlightCount={visibleFlightCount}
      visibleShipCount={visibleShipCount}
      layers={layers}
      connectionStatus={connectionStatus}
      tleSource={tleSource}
      qualityTier={qualityTier}
      autoDegraded={autoDegraded}
      timeZone={effectiveTimeZone}
      timeZoneMode={timeZoneMode}
      detectedTimeZone={detectedTimeZone}
      timeZoneSource={timeZoneSource}
      timeZoneLocation={timeZoneLocation}
      onToggleTimeZoneMode={toggleTimeZoneMode}
      locale={locale}
      onChangeLocale={setLocale}
      hudExpanded={hudExpanded}
      onToggleHud={onToggleHud}
    />
  );
}
