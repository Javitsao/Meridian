import {
  estimateFlightSchedule,
  extractAirlineIcaoFromCallsign,
  lookupAircraftModelByIcao,
  lookupAirlineByCallsign,
  type EarthquakeEvent,
  type EntityMetadata,
  type EntityTrackPoint,
  type SatelliteTelemetry,
  type SubmarineCableSummary,
} from '@meridian/shared';
import { useState } from 'react';
import {
  getMessages,
  localizeEntityDisplayName,
  translateAirline,
  translateCategory,
  translateCountry,
  translateRegime,
  translateSatGroup,
  type Locale,
} from '../i18n/translations';
import {
  selectEffectiveTimeZone,
  useMeridianStore,
  type TargetHiddenReason,
} from '../store/useMeridianStore';
import {
  formatHmInTimeZone,
  formatTimeZoneOffsetLabel,
  formatTimestampInTimeZone,
} from '../utils/timezone';
import {
  EarthquakeDepthChart,
  FlightAltitudeChart,
  SatelliteAltitudeChart,
  computeTrackDistanceKm,
} from './AltitudeReferenceChart';

export function formatLatLon(lat: number, lon: number, decimals = 2): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lonHem = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(decimals)}°${latHem}  ${Math.abs(lon).toFixed(decimals)}°${lonHem}`;
}

function formatDurationCompact(totalMinutes: number): string {
  const clamped = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(clamped / 60);
  const mins = clamped % 60;
  if (hours <= 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

function formatTerminalGate(terminal?: string, gate?: string): string | null {
  const parts: string[] = [];
  if (terminal) {
    const cleanTerm = terminal.trim();
    parts.push(/^T/i.test(cleanTerm) ? cleanTerm.toUpperCase() : `T${cleanTerm}`);
  }
  if (gate) {
    const cleanGate = gate.trim().toUpperCase();
    parts.push(/^\d/.test(cleanGate) ? `G${cleanGate}` : cleanGate);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function classifyEarthquakeSeverity(
  magnitude: number,
): 'minor' | 'light' | 'moderate' | 'strong' | 'major' | 'great' {
  if (magnitude >= 8.0) return 'great';
  if (magnitude >= 7.0) return 'major';
  if (magnitude >= 6.0) return 'strong';
  if (magnitude >= 5.0) return 'moderate';
  if (magnitude >= 4.0) return 'light';
  return 'minor';
}

export interface QuickTargetPreset {
  noradId: 25544 | 48274 | 20580;
  label: string;
}

export const QUICK_TARGETS: readonly QuickTargetPreset[] = [
  { noradId: 25544, label: 'ISS (25544)' },
  { noradId: 48274, label: 'CSS (48274)' },
  { noradId: 20580, label: 'HST (20580)' },
] as const;

export interface InspectorViewProps {
  selectedSatellite: SatelliteTelemetry | null;
  selectedEntity?: EntityMetadata | null;
  selectedEntityTrack?: readonly EntityTrackPoint[];
  selectedEarthquake?: EarthquakeEvent | null;
  selectedCable?: SubmarineCableSummary | null;
  orbitSampleCount: number;
  isLocked?: boolean;
  hiddenReason?: TargetHiddenReason;
  referenceNowMs?: number;
  onClear: () => void;
  onToggleLock?: () => void;
  onFocusTarget?: () => void;
  onRadarAtTarget?: (lat: number, lon: number) => void;
  onRestoreVisibility?: () => void;
  onQuickSelect?: (noradId: number) => void;
  onCollapseRight?: () => void;
  timeZone?: string;
  locale?: Locale;
}

export function InspectorView({
  selectedSatellite,
  selectedEntity = null,
  selectedEntityTrack = [],
  selectedEarthquake = null,
  selectedCable = null,
  orbitSampleCount,
  isLocked = false,
  hiddenReason = null,
  referenceNowMs = Date.now(),
  onClear,
  onToggleLock,
  onFocusTarget,
  onRadarAtTarget,
  onRestoreVisibility,
  onQuickSelect,
  onCollapseRight,
  timeZone = 'UTC',
  locale = 'en',
}: InspectorViewProps) {
  const messages = getMessages(locale);
  const t = messages.inspector;
  const appT = messages.app;
  const [copied, setCopied] = useState(false);

  const handleCopy = (summary: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(summary).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (!selectedSatellite && !selectedEntity && !selectedEarthquake && !selectedCable) {
    return (
      <aside
        className="pointer-events-auto w-full border border-hud-border bg-hud-panel p-3 text-xs backdrop-blur-sm"
        aria-label={t.ariaLabel}
        data-testid="meridian-inspector"
      >
        <div className="flex items-center justify-between border-b border-hud-border/60 pb-1.5">
          <h2 className="text-xs font-semibold tracking-widest text-hud-accent">
            {t.titleStandby}
          </h2>
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] tracking-widest text-slate-400">{t.standbyBadge}</span>
            {onCollapseRight && (
              <button
                type="button"
                onClick={onCollapseRight}
                aria-expanded={true}
                aria-controls="meridian-right-rail"
                aria-label={appT.collapseRightPanel}
                title={appT.collapseRightPanel}
                data-testid="collapse-right-panel"
                className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
              >
                »
              </button>
            )}
          </div>
        </div>

        <p className="mt-2 leading-relaxed text-slate-300">{t.standbyHelp}</p>

        {onQuickSelect && (
          <div className="mt-2.5 border-t border-hud-border/40 pt-2">
            <h3 className="mb-1.5 text-[10px] tracking-widest text-slate-400">
              {t.quickAcquire}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TARGETS.map((target) => {
                const localized = t.quickTargets[target.noradId];
                return (
                  <button
                    key={target.noradId}
                    type="button"
                    onClick={() => onQuickSelect(target.noradId)}
                    title={localized.tooltip}
                    data-testid={`quick-select-${target.noradId}`}
                    className="border border-hud-border/70 bg-slate-900/70 px-2 py-1 text-[11px] text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
                  >
                    {localized.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </aside>
    );
  }

  // --- Earthquake Event Inspector ---
  if (selectedEarthquake && !selectedSatellite && !selectedEntity && !selectedCable) {
    const eq = selectedEarthquake;
    const severityKey = classifyEarthquakeSeverity(eq.magnitude);
    const severityLabel = t.quakeSeverity[severityKey];
    const magTone =
      eq.magnitude >= 6.0
        ? 'border-red-400/70 bg-red-500/20 text-red-200'
        : eq.magnitude >= 5.0
          ? 'border-orange-400/70 bg-orange-500/20 text-orange-200'
          : 'border-amber-400/70 bg-amber-500/20 text-amber-200';
    const coordsText = formatLatLon(eq.lat, eq.lon, 4);
    const quakeTimeStr = formatTimestampInTimeZone(eq.timeMs, timeZone);
    const quakeTzLabel = formatTimeZoneOffsetLabel(timeZone, eq.timeMs);
    const copyPayload = `M${eq.magnitude.toFixed(1)} ${eq.place} | Depth ${eq.depthKm.toFixed(1)} km | ${coordsText} | ${quakeTimeStr}`;

    return (
      <aside
        className="pointer-events-auto w-full border border-hud-border bg-hud-panel p-3 text-xs backdrop-blur-sm"
        aria-label={t.ariaLabel}
        data-testid="meridian-inspector"
      >
        <div className="flex items-center justify-between border-b border-hud-border/60 pb-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full bg-orange-400" />
            <h2 className="truncate text-xs font-semibold tracking-widest text-hud-accent">
              {t.earthquakeTitle}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onClear}
              aria-label={t.clearAria}
              title={t.clearAria}
              data-testid="inspector-clear-btn"
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
            >
              ESC
            </button>
            {onCollapseRight && (
              <button
                type="button"
                onClick={onCollapseRight}
                aria-expanded={true}
                aria-label={appT.collapseRightPanel}
                title={appT.collapseRightPanel}
                data-testid="collapse-right-panel"
                className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
              >
                »
              </button>
            )}
          </div>
        </div>

        <div className="mt-2.5 space-y-2 select-text">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] tracking-widest text-slate-400">{t.quakeLocationLabel}</div>
              <div
                className="mt-0.5 text-sm font-semibold leading-snug text-slate-100"
                data-testid="inspector-name"
              >
                {eq.place}
              </div>
            </div>
            <span
              className={`shrink-0 border px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${magTone}`}
              data-testid="inspector-quake-mag"
            >
              M {eq.magnitude.toFixed(1)}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 border-t border-hud-border/40 pt-2 tabular-nums">
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">{t.quakeMagnitudeLabel}</div>
              <div className="mt-0.5 text-orange-200">{severityLabel}</div>
            </div>
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">{t.quakeDepthLabel}</div>
              <div className="mt-0.5 text-slate-100" data-testid="inspector-quake-depth">
                {eq.depthKm.toFixed(1)} km
              </div>
            </div>
          </div>

          <EarthquakeDepthChart depthKm={eq.depthKm} magnitude={eq.magnitude} locale={locale} />

          <div className="border-t border-hud-border/40 pt-2 tabular-nums">
            <div className="text-[10px] tracking-widest text-slate-400">
              {t.quakeTimeWithTzLabel(quakeTzLabel)}
            </div>
            <div
              className="mt-0.5 text-slate-200"
              title={new Date(eq.timeMs).toISOString()}
              data-testid="inspector-quake-time"
            >
              {quakeTimeStr}
            </div>
          </div>

          <div className="border-t border-hud-border/40 pt-2 tabular-nums">
            <div className="text-[10px] tracking-widest text-slate-400">{t.quakeCoordsLabel}</div>
            <div className="mt-0.5 text-slate-200" data-testid="inspector-coords">
              {coordsText}
            </div>
          </div>

          <div className="flex items-center gap-1 border-t border-hud-border/40 pt-2 select-none">
            {onFocusTarget && (
              <button
                type="button"
                onClick={onFocusTarget}
                title={t.tooltips.focus}
                data-testid="inspector-focus-btn"
                className="flex-1 border border-hud-border/60 bg-slate-900/70 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
              >
                {t.focus}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleCopy(copyPayload)}
              title={t.tooltips.copy}
              data-testid="inspector-copy-btn"
              className="flex-1 border border-hud-border/60 bg-slate-900/70 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
            >
              {copied ? t.copied : t.copy}
            </button>
            {onRadarAtTarget && (
              <button
                type="button"
                onClick={() => onRadarAtTarget(eq.lat, eq.lon)}
                title={t.tooltips.radarHere}
                data-testid="inspector-radar-btn"
                className="flex-1 border border-cyan-500/60 bg-cyan-500/10 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-cyan-300 transition hover:bg-cyan-500/20"
              >
                {t.radarHere}
              </button>
            )}
          </div>
        </div>
      </aside>
    );
  }

  // --- Submarine Cable Inspector ---
  if (selectedCable && !selectedSatellite && !selectedEntity) {
    const cable = selectedCable;
    const coordsText = formatLatLon(cable.midpointLat, cable.midpointLon, 4);
    const lengthDisplay =
      cable.lengthLabel || `~${cable.estimatedLengthKm.toLocaleString('en-US')} km`;
    const copyPayload = `${cable.name} | ${lengthDisplay} | ${cable.id} | ${coordsText}`;
    const hasEnriched = Boolean(
      cable.owners || cable.rfs || (cable.landingPoints && cable.landingPoints.length > 0),
    );

    return (
      <aside
        className="pointer-events-auto w-full border border-hud-border bg-hud-panel p-3 text-xs backdrop-blur-sm"
        aria-label={t.ariaLabel}
        data-testid="meridian-inspector"
      >
        <div className="flex items-center justify-between border-b border-hud-border/60 pb-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/40"
              style={{ backgroundColor: cable.color }}
            />
            <h2 className="truncate text-xs font-semibold tracking-widest text-hud-accent">
              {t.cableTitle}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onClear}
              aria-label={t.clearAria}
              title={t.clearAria}
              data-testid="inspector-clear-btn"
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
            >
              ESC
            </button>
            {onCollapseRight && (
              <button
                type="button"
                onClick={onCollapseRight}
                aria-expanded={true}
                aria-label={appT.collapseRightPanel}
                title={appT.collapseRightPanel}
                data-testid="collapse-right-panel"
                className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
              >
                »
              </button>
            )}
          </div>
        </div>

        <div className="mt-2.5 space-y-2 select-text">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] tracking-widest text-slate-400">{t.cableNameLabel}</div>
              <div
                className="mt-0.5 text-sm font-semibold leading-snug text-slate-100"
                data-testid="inspector-name"
              >
                {cable.name}
              </div>
            </div>
            {cable.isPlanned !== undefined && (
              <span
                className={`shrink-0 border px-1.5 py-0.5 text-[9px] font-semibold tracking-wider ${
                  cable.isPlanned
                    ? 'border-hud-amber/60 bg-hud-amber/15 text-hud-amber'
                    : 'border-emerald-400/60 bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {cable.isPlanned ? t.cableStatusPlanned : t.cableStatusActive}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 border-t border-hud-border/40 pt-2 tabular-nums">
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">{t.cableLengthLabel}</div>
              <div className="mt-0.5 text-cyan-200" data-testid="inspector-cable-length">
                {lengthDisplay}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">
                {cable.rfs ? t.cableRfsLabel : t.cableSegmentsLabel}
              </div>
              <div className="mt-0.5 text-slate-100" data-testid="inspector-cable-rfs">
                {cable.rfs ?? cable.segmentCount.toLocaleString('en-US')}
              </div>
            </div>
          </div>

          {cable.owners && (
            <div className="border-t border-hud-border/40 pt-2">
              <div className="text-[10px] tracking-widest text-slate-400">{t.cableOwnersLabel}</div>
              <div className="mt-0.5 leading-snug text-slate-200" data-testid="inspector-cable-owners">
                {cable.owners}
              </div>
            </div>
          )}

          {cable.suppliers && (
            <div className="border-t border-hud-border/40 pt-2">
              <div className="text-[10px] tracking-widest text-slate-400">{t.cableSuppliersLabel}</div>
              <div className="mt-0.5 text-slate-200">{cable.suppliers}</div>
            </div>
          )}

          {cable.landingPoints && cable.landingPoints.length > 0 && (
            <div className="border-t border-hud-border/40 pt-2">
              <div className="text-[10px] tracking-widest text-slate-400">
                {t.cableLandingPointsLabel(cable.landingPoints.length)}
              </div>
              <ul
                className="hud-scroll mt-1 max-h-28 space-y-0.5 overflow-y-auto text-[11px] text-slate-200"
                data-testid="inspector-cable-landings"
              >
                {cable.landingPoints.map((lp) => (
                  <li key={lp.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">• {lp.name}</span>
                    {lp.country && (
                      <span className="shrink-0 text-[10px] text-slate-400">
                        {translateCountry(locale, lp.country, lp.country)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!hasEnriched && (
            <div className="border-t border-hud-border/40 pt-1.5 text-[10px] leading-snug text-slate-400">
              {t.cableOfflineHint}
            </div>
          )}

          <div className="border-t border-hud-border/40 pt-2 tabular-nums">
            <div className="text-[10px] tracking-widest text-slate-400">{t.cableCoordsLabel}</div>
            <div className="mt-0.5 text-slate-200" data-testid="inspector-coords">
              {coordsText}
            </div>
          </div>

          <div className="flex items-center gap-1 border-t border-hud-border/40 pt-2 select-none">
            {onFocusTarget && (
              <button
                type="button"
                onClick={onFocusTarget}
                title={t.tooltips.focus}
                data-testid="inspector-focus-btn"
                className="flex-1 border border-hud-border/60 bg-slate-900/70 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
              >
                {t.focus}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleCopy(copyPayload)}
              title={t.tooltips.copy}
              data-testid="inspector-copy-btn"
              className="flex-1 border border-hud-border/60 bg-slate-900/70 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
            >
              {copied ? t.copied : t.copy}
            </button>
            {onRadarAtTarget && (
              <button
                type="button"
                onClick={() => onRadarAtTarget(cable.midpointLat, cable.midpointLon)}
                title={t.tooltips.radarHere}
                data-testid="inspector-radar-btn"
                className="flex-1 border border-cyan-500/60 bg-cyan-500/10 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-cyan-300 transition hover:bg-cyan-500/20"
              >
                {t.radarHere}
              </button>
            )}
          </div>
        </div>
      </aside>
    );
  }

  const isHidden = hiddenReason !== null;

  const lockButton = onToggleLock ? (
    <button
      type="button"
      disabled={isHidden && !isLocked}
      onClick={onToggleLock}
      aria-pressed={isLocked}
      title={isHidden && !isLocked ? t.tooltips.lockDisabledHidden : t.tooltips.lock}
      data-testid="inspector-lock-btn"
      className={`border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider transition disabled:cursor-not-allowed disabled:opacity-45 ${
        isLocked
          ? 'border-hud-amber bg-hud-amber/20 text-hud-amber'
          : 'border-hud-accent/60 bg-hud-accent/10 text-hud-accent hover:bg-hud-accent/20'
      }`}
    >
      {isLocked ? t.unlock : t.lock}
    </button>
  ) : null;

  const hiddenBanner = isHidden ? (
    <div
      role="status"
      data-testid="inspector-hidden-banner"
      className="mt-2 flex items-center justify-between gap-2 border border-hud-amber/70 bg-hud-amber/10 px-2 py-1.5 text-[10px] text-hud-amber"
    >
      <span>
        {hiddenReason === 'layer' ? t.hiddenByLayerBanner : t.hiddenByFilterBanner}
      </span>
      {onRestoreVisibility && (
        <button
          type="button"
          onClick={onRestoreVisibility}
          data-testid="inspector-restore-btn"
          className="shrink-0 border border-hud-amber bg-hud-amber/20 px-1.5 py-0.5 font-semibold tracking-wider text-hud-amber transition hover:bg-hud-amber/30"
        >
          {t.restoreVisibility}
        </button>
      )}
    </div>
  ) : null;

  // --- Flight or Ship Dynamic Entity Inspector ---
  if (selectedEntity && !selectedSatellite) {
    const isFlight = selectedEntity.layer === 'flights';
    const speedKnots = selectedEntity.speed * 1.943844;
    const altFeet = Math.round(selectedEntity.alt * 3.28084);
    const idLabel = isFlight ? t.icao24Id : t.mmsi;
    const idTooltip = isFlight ? t.tooltips.icao24 : t.tooltips.mmsi;
    const idFormatted = isFlight
      ? `${selectedEntity.entityId.toString(16).toUpperCase().padStart(6, '0')} (${selectedEntity.entityId})`
      : String(selectedEntity.entityId);
    const displayCategory = translateCategory(
      locale,
      selectedEntity.category,
      isFlight ? t.defaultAircraft : t.defaultVessel,
      selectedEntity.layer,
    );
    const displayOrigin = translateCountry(
      locale,
      selectedEntity.originCountry,
      t.notAvailable,
    );
    const ageSec = Math.max(0, Math.round((referenceNowMs - selectedEntity.lastSeenMs) / 1000));
    const freshnessText =
      ageSec < 2
        ? t.updatedJustNow
        : ageSec < 60
          ? t.updatedSecondsAgo(ageSec)
          : ageSec < 3600
            ? t.updatedMinutesAgo(Math.floor(ageSec / 60))
            : t.updatedHoursAgo(Math.floor(ageSec / 3600));
    const displayName = localizeEntityDisplayName(
      locale,
      selectedEntity.name || selectedEntity.callsign,
    );
    const fallbackAirlineMatch = isFlight
      ? lookupAirlineByCallsign(selectedEntity.callsign)
      : null;
    const resolvedAirlineIcao =
      selectedEntity.airlineIcao ??
      fallbackAirlineMatch?.ref.icao ??
      (isFlight ? (extractAirlineIcaoFromCallsign(selectedEntity.callsign) ?? undefined) : undefined);
    const displayAirline = isFlight
      ? translateAirline(locale, resolvedAirlineIcao, selectedEntity.airline)
      : null;
    const displayFlightNum =
      selectedEntity.flightNumber ?? fallbackAirlineMatch?.flightNumber ?? null;
    const resolvedModelName = isFlight
      ? (selectedEntity.aircraftModel ??
        (selectedEntity.aircraftType
          ? (lookupAircraftModelByIcao(selectedEntity.aircraftType) ?? selectedEntity.aircraftType)
          : null))
      : null;
    const displayAircraftModel =
      resolvedModelName &&
      selectedEntity.aircraftType &&
      resolvedModelName.toUpperCase() !== selectedEntity.aircraftType.toUpperCase() &&
      !resolvedModelName.includes(`(${selectedEntity.aircraftType})`)
        ? `${resolvedModelName} (${selectedEntity.aircraftType})`
        : resolvedModelName;
    const hasRoute = Boolean(
      isFlight &&
        selectedEntity.routeOrigin &&
        selectedEntity.routeDestination &&
        (selectedEntity.routeOrigin.iata || selectedEntity.routeOrigin.icao) &&
        (selectedEntity.routeDestination.iata || selectedEntity.routeDestination.icao),
    );
    const liveFlightSchedule = isFlight
      ? (estimateFlightSchedule({
          lat: selectedEntity.lat,
          lon: selectedEntity.lon,
          speedMs: selectedEntity.speed,
          altM: selectedEntity.alt,
          onGround: selectedEntity.onGround,
          referenceTimeMs: selectedEntity.lastSeenMs || referenceNowMs,
          origin: selectedEntity.routeOrigin,
          destination: selectedEntity.routeDestination,
          existingSchedule: selectedEntity.flightSchedule,
        }) ?? selectedEntity.flightSchedule)
      : undefined;
    const hasScheduleBlock = Boolean(
      liveFlightSchedule &&
        (liveFlightSchedule.departureActualMs !== undefined ||
          liveFlightSchedule.departureEstimatedMs !== undefined ||
          liveFlightSchedule.departureScheduledMs !== undefined ||
          liveFlightSchedule.arrivalActualMs !== undefined ||
          liveFlightSchedule.arrivalEstimatedMs !== undefined ||
          liveFlightSchedule.arrivalScheduledMs !== undefined ||
          liveFlightSchedule.progressRatio !== undefined),
    );
    const depPrimary = liveFlightSchedule
      ? liveFlightSchedule.departureActualMs !== undefined
        ? { prefix: t.timeActualPrefix, ms: liveFlightSchedule.departureActualMs }
        : liveFlightSchedule.departureEstimatedMs !== undefined
          ? { prefix: t.timeEstimatedPrefix, ms: liveFlightSchedule.departureEstimatedMs }
          : liveFlightSchedule.departureScheduledMs !== undefined
            ? { prefix: t.timeScheduledPrefix, ms: liveFlightSchedule.departureScheduledMs }
            : null
      : null;
    const depSecondaryScheduled =
      liveFlightSchedule?.departureScheduledMs !== undefined &&
      depPrimary !== null &&
      Math.abs(depPrimary.ms - liveFlightSchedule.departureScheduledMs) >= 60_000
        ? liveFlightSchedule.departureScheduledMs
        : null;
    const arrPrimary = liveFlightSchedule
      ? liveFlightSchedule.arrivalActualMs !== undefined
        ? { prefix: t.timeActualPrefix, ms: liveFlightSchedule.arrivalActualMs }
        : liveFlightSchedule.arrivalEstimatedMs !== undefined
          ? { prefix: t.timeEstimatedPrefix, ms: liveFlightSchedule.arrivalEstimatedMs }
          : liveFlightSchedule.arrivalScheduledMs !== undefined
            ? { prefix: t.timeScheduledPrefix, ms: liveFlightSchedule.arrivalScheduledMs }
            : null
      : null;
    const arrSecondaryScheduled =
      liveFlightSchedule?.arrivalScheduledMs !== undefined &&
      arrPrimary !== null &&
      Math.abs(arrPrimary.ms - liveFlightSchedule.arrivalScheduledMs) >= 60_000
        ? liveFlightSchedule.arrivalScheduledMs
        : null;
    const activeDelayMin =
      liveFlightSchedule?.arrivalDelayMin ?? liveFlightSchedule?.departureDelayMin;
    const originTermGate = formatTerminalGate(
      selectedEntity.routeOrigin?.terminal,
      selectedEntity.routeOrigin?.gate,
    );
    const destTermGate = formatTerminalGate(
      selectedEntity.routeDestination?.terminal,
      selectedEntity.routeDestination?.gate,
    );
    const progressPct =
      liveFlightSchedule?.progressRatio !== undefined
        ? Math.max(0, Math.min(100, Math.round(liveFlightSchedule.progressRatio * 100)))
        : null;
    const coordsText = formatLatLon(selectedEntity.lat, selectedEntity.lon, 4);
    const copyPayload = `${displayName} | ${idFormatted} | ${coordsText}`;
    const shipTrackDistKm = computeTrackDistanceKm(selectedEntityTrack);

    return (
      <aside
        className="pointer-events-auto w-full border border-hud-border bg-hud-panel p-3 text-xs backdrop-blur-sm"
        aria-label={t.ariaLabel}
        data-testid="meridian-inspector"
      >
        <div className="flex items-center justify-between border-b border-hud-border/60 pb-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${isFlight ? 'bg-amber-400' : 'bg-emerald-400'}`}
            />
            <h2 className="truncate text-xs font-semibold tracking-widest text-hud-accent">
              {isFlight ? t.flightTitle : t.vesselTitle}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {lockButton}
            <button
              type="button"
              onClick={onClear}
              aria-label={t.clearAria}
              title={t.clearAria}
              data-testid="inspector-clear-btn"
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
            >
              ESC
            </button>
            {onCollapseRight && (
              <button
                type="button"
                onClick={onCollapseRight}
                aria-expanded={true}
                aria-controls="meridian-right-rail"
                aria-label={appT.collapseRightPanel}
                title={appT.collapseRightPanel}
                data-testid="collapse-right-panel"
                className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
              >
                »
              </button>
            )}
          </div>
        </div>

        {hiddenBanner}

        <div className="mt-2.5 space-y-2 select-text">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] tracking-widest text-slate-400">
                {isFlight ? t.callsign : t.vessel}
              </div>
              <div
                className="mt-0.5 truncate text-sm font-semibold text-slate-100"
                data-testid="inspector-name"
              >
                {displayName}
              </div>
              {isFlight && displayAirline && (
                <div
                  className="mt-0.5 truncate text-[11px] font-medium text-sky-300"
                  data-testid="inspector-airline"
                >
                  {displayAirline}
                  {displayFlightNum ? ` · ${displayFlightNum}` : ''}
                </div>
              )}
            </div>
            {isLocked && (
              <span
                className="shrink-0 border border-hud-amber/60 bg-hud-amber/15 px-1.5 py-0.5 text-[9px] font-semibold tracking-widest text-hud-amber"
                data-testid="inspector-lock-status"
              >
                {t.camLocked}
              </span>
            )}
          </div>

          {(hasRoute || hasScheduleBlock) && (
            <div
              className="border border-hud-border/50 bg-slate-950/75 px-2 py-1.5"
              data-testid="inspector-flight-route"
            >
              <div className="mb-1 flex items-center justify-between gap-1.5">
                <span className="text-[9px] tracking-widest text-slate-400">{t.routeLabel}</span>
                <div className="flex items-center gap-1">
                  {liveFlightSchedule?.status && (
                    <span className="border border-hud-border/50 bg-slate-900/80 px-1 py-0.25 text-[8.5px] font-semibold tracking-wider text-slate-300">
                      {t.flightStatuses[liveFlightSchedule.status]}
                    </span>
                  )}
                  {liveFlightSchedule && (
                    <span
                      title={
                        liveFlightSchedule.source === 'airlabs'
                          ? t.scheduleLiveTooltip
                          : t.scheduleEstimatedTooltip
                      }
                      data-testid="inspector-schedule-source"
                      className={`border px-1 py-0.25 text-[8.5px] font-semibold tracking-wider ${
                        liveFlightSchedule.source === 'airlabs'
                          ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                          : 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                      }`}
                    >
                      {liveFlightSchedule.source === 'airlabs'
                        ? t.scheduleLiveBadge
                        : t.scheduleEstimatedBadge}
                    </span>
                  )}
                  {activeDelayMin !== undefined && (
                    <span
                      data-testid="inspector-flight-delay"
                      className={`border px-1 py-0.25 text-[8.5px] font-semibold tracking-wider tabular-nums ${
                        activeDelayMin >= 15
                          ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                          : activeDelayMin <= -5
                            ? 'border-sky-500/50 bg-sky-500/10 text-sky-300'
                            : 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                      }`}
                    >
                      {activeDelayMin >= 5
                        ? t.delayMinutesLabel(activeDelayMin)
                        : activeDelayMin <= -5
                          ? t.earlyMinutesLabel(Math.abs(activeDelayMin))
                          : t.onTimeLabel}
                    </span>
                  )}
                </div>
              </div>

              {hasRoute && selectedEntity.routeOrigin && selectedEntity.routeDestination && (
                <>
                  <div className="flex items-center justify-between gap-2 tabular-nums">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-amber-300">
                        {selectedEntity.routeOrigin.iata ?? selectedEntity.routeOrigin.icao}
                      </div>
                      <div className="truncate text-[9.5px] text-slate-400">
                        {selectedEntity.routeOrigin.city ?? selectedEntity.routeOrigin.name ?? ''}
                      </div>
                      {originTermGate && (
                        <div className="text-[9px] font-medium text-amber-200/80">
                          {originTermGate}
                        </div>
                      )}
                    </div>

                    {progressPct !== null ? (
                      <div
                        className="relative mx-1 flex-1 py-2"
                        data-testid="inspector-route-progress"
                      >
                        <div className="h-1 w-full rounded-full bg-slate-800">
                          <div
                            className="h-1 rounded-full bg-gradient-to-r from-amber-400 via-sky-400 to-emerald-400"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <span
                          className="pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 text-[10px] text-sky-300 drop-shadow"
                          style={{ left: `${Math.max(6, Math.min(94, progressPct))}%` }}
                        >
                          ✈
                        </span>
                      </div>
                    ) : (
                      <div className="shrink-0 text-[10px] text-sky-400">─── ✈ ───</div>
                    )}

                    <div className="min-w-0 text-right">
                      <div className="text-xs font-bold text-emerald-300">
                        {selectedEntity.routeDestination.iata ??
                          selectedEntity.routeDestination.icao}
                      </div>
                      <div className="truncate text-[9.5px] text-slate-400">
                        {selectedEntity.routeDestination.city ??
                          selectedEntity.routeDestination.name ??
                          ''}
                      </div>
                      {destTermGate && (
                        <div className="text-[9px] font-medium text-emerald-200/80">
                          {destTermGate}
                        </div>
                      )}
                    </div>
                  </div>

                  {liveFlightSchedule?.flownDistanceKm !== undefined &&
                    liveFlightSchedule?.remainingDistanceKm !== undefined &&
                    progressPct !== null && (
                      <div className="mt-1 flex items-center justify-between gap-2 text-[9px] text-slate-400 tabular-nums">
                        <span className="truncate">
                          {t.routeProgressSummary(
                            liveFlightSchedule.flownDistanceKm,
                            liveFlightSchedule.remainingDistanceKm,
                            progressPct,
                          )}
                        </span>
                        {liveFlightSchedule.remainingMinutes !== undefined && (
                          <span
                            className="shrink-0 font-semibold text-sky-300"
                            data-testid="inspector-flight-ete"
                          >
                            {t.remainingEtaLabel}{' '}
                            {formatDurationCompact(liveFlightSchedule.remainingMinutes)}
                          </span>
                        )}
                      </div>
                    )}
                </>
              )}

              {(depPrimary || arrPrimary) && (
                <div
                  className="mt-1.5 grid grid-cols-2 gap-2 border-t border-hud-border/40 pt-1.5 tabular-nums"
                  data-testid="inspector-flight-schedule"
                >
                  <div>
                    <div className="text-[9px] tracking-widest text-slate-400">
                      {t.departureLabel}
                    </div>
                    {depPrimary ? (
                      <div
                        className="mt-0.5 text-[10.5px] font-semibold text-amber-200"
                        title={new Date(depPrimary.ms).toISOString()}
                        data-testid="inspector-dep-time"
                      >
                        <span className="mr-1 font-normal text-slate-400">{depPrimary.prefix}</span>
                        {formatHmInTimeZone(depPrimary.ms, timeZone)}
                      </div>
                    ) : (
                      <div className="mt-0.5 text-[10.5px] text-slate-500">{t.notAvailable}</div>
                    )}
                    {depSecondaryScheduled !== null && (
                      <div className="text-[9px] text-slate-500">
                        {t.timeScheduledPrefix} {formatHmInTimeZone(depSecondaryScheduled, timeZone)}
                      </div>
                    )}
                  </div>

                  <div className="text-right">
                    <div className="text-[9px] tracking-widest text-slate-400">
                      {t.arrivalLabel}
                    </div>
                    {arrPrimary ? (
                      <div
                        className="mt-0.5 text-[10.5px] font-semibold text-emerald-200"
                        title={new Date(arrPrimary.ms).toISOString()}
                        data-testid="inspector-arr-time"
                      >
                        <span className="mr-1 font-normal text-slate-400">{arrPrimary.prefix}</span>
                        {formatHmInTimeZone(arrPrimary.ms, timeZone)}
                      </div>
                    ) : (
                      <div className="mt-0.5 text-[10.5px] text-slate-500">{t.notAvailable}</div>
                    )}
                    {arrSecondaryScheduled !== null && (
                      <div className="text-[9px] text-slate-500">
                        {t.timeScheduledPrefix} {formatHmInTimeZone(arrSecondaryScheduled, timeZone)}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 border-t border-hud-border/40 pt-2 tabular-nums">
            <div>
              <div className="text-[10px] tracking-widest text-slate-400" title={idTooltip}>
                {idLabel}
              </div>
              <div className="mt-0.5 truncate text-slate-100" data-testid="inspector-entity-id">
                {idFormatted}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">{t.category}</div>
              <div className="mt-0.5 truncate text-hud-accent" data-testid="inspector-category">
                {displayCategory}
              </div>
            </div>

            <div>
              <div className="text-[10px] tracking-widest text-slate-400">{t.altitude}</div>
              <div className="mt-0.5 text-slate-100" data-testid="inspector-altitude">
                {isFlight
                  ? `${Math.round(selectedEntity.alt).toLocaleString('en-US')} m (${altFeet.toLocaleString('en-US')} ft)`
                  : t.surfaceZero}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-widest text-slate-400" title={t.tooltips.speed}>
                {t.speed}
              </div>
              <div className="mt-0.5 text-slate-100" data-testid="inspector-speed">
                {speedKnots.toFixed(1)} kts ({selectedEntity.speed.toFixed(1)} m/s)
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 border-t border-hud-border/40 pt-2 tabular-nums">
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">{t.heading}</div>
              <div className="mt-0.5 text-slate-200" data-testid="inspector-heading">
                {String(Math.round(selectedEntity.heading) % 360).padStart(3, '0')}°
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">{t.origin}</div>
              <div className="mt-0.5 truncate text-slate-200" data-testid="inspector-origin">
                {displayOrigin}
              </div>
            </div>

            {isFlight && displayAircraftModel && (
              <div className="col-span-2">
                <div className="text-[10px] tracking-widest text-slate-400">
                  {t.aircraftTypeLabel}
                </div>
                <div
                  className="mt-0.5 truncate text-slate-100"
                  data-testid="inspector-aircraft-model"
                >
                  {displayAircraftModel}
                </div>
              </div>
            )}
            {isFlight && selectedEntity.registration && (
              <div>
                <div className="text-[10px] tracking-widest text-slate-400">
                  {t.registrationLabel}
                </div>
                <div
                  className="mt-0.5 text-sky-200"
                  data-testid="inspector-registration"
                >
                  {selectedEntity.registration}
                </div>
              </div>
            )}
            {isFlight && selectedEntity.squawk && (
              <div>
                <div className="text-[10px] tracking-widest text-slate-400">{t.squawkLabel}</div>
                <div className="mt-0.5 text-amber-200" data-testid="inspector-squawk">
                  {selectedEntity.squawk}
                </div>
              </div>
            )}

            {!isFlight && selectedEntity.destination && (
              <div>
                <div className="text-[10px] tracking-widest text-slate-400">{t.destinationLabel}</div>
                <div className="mt-0.5 truncate text-emerald-200" data-testid="inspector-destination">
                  {selectedEntity.destination}
                </div>
              </div>
            )}
            {!isFlight && selectedEntity.lengthM !== undefined && (
              <div>
                <div className="text-[10px] tracking-widest text-slate-400">{t.dimensionsLabel}</div>
                <div className="mt-0.5 text-slate-200" data-testid="inspector-dimensions">
                  {selectedEntity.lengthM}m{selectedEntity.beamM ? ` × ${selectedEntity.beamM}m` : ''}
                </div>
              </div>
            )}
            {!isFlight && selectedEntity.draughtM !== undefined && (
              <div>
                <div className="text-[10px] tracking-widest text-slate-400">{t.draughtLabel}</div>
                <div className="mt-0.5 text-slate-200" data-testid="inspector-draught">
                  {selectedEntity.draughtM} m
                </div>
              </div>
            )}
          </div>

          {/* Flight Altitude Comparison Scale (對照高度表) + Track Profile */}
          {isFlight && (
            <FlightAltitudeChart
              altitudeM={selectedEntity.alt}
              speedMs={selectedEntity.speed}
              verticalRateMs={selectedEntity.verticalRateMs}
              trackPoints={selectedEntityTrack}
              locale={locale}
            />
          )}

          {/* Vessel Track Summary & Nav Status */}
          {!isFlight && (
            <div className="space-y-1 border-t border-hud-border/40 pt-2 text-[10px] tabular-nums">
              {selectedEntity.navStatus && (
                <div className="flex items-center justify-between text-slate-300">
                  <span className="tracking-widest text-slate-400">{t.navStatusLabel}</span>
                  <span className="truncate">{selectedEntity.navStatus}</span>
                </div>
              )}
              <div className="flex items-center justify-between text-emerald-300">
                <span data-testid="inspector-track-summary">
                  {t.trackSummary(selectedEntityTrack.length, Math.round(shipTrackDistKm))}
                </span>
                <span className="text-slate-400">
                  {speedKnots < 0.5 ? t.vesselMooredLabel : t.projectedShipCourse}
                </span>
              </div>
            </div>
          )}

          <div className="border-t border-hud-border/40 pt-2 tabular-nums">
            <div className="flex items-center justify-between text-[10px] tracking-widest text-slate-400">
              <span>{t.coordinates}</span>
              <span className="text-slate-400" data-testid="inspector-fix-age">
                {freshnessText}
              </span>
            </div>
            <div className="mt-0.5 text-slate-200" data-testid="inspector-coords">
              {coordsText}
            </div>
          </div>

          <div className="flex items-center gap-1 border-t border-hud-border/40 pt-2 select-none">
            {onFocusTarget && (
              <button
                type="button"
                onClick={onFocusTarget}
                title={t.tooltips.focus}
                data-testid="inspector-focus-btn"
                className="flex-1 border border-hud-border/60 bg-slate-900/70 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
              >
                {t.focus}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleCopy(copyPayload)}
              title={t.tooltips.copy}
              data-testid="inspector-copy-btn"
              className="flex-1 border border-hud-border/60 bg-slate-900/70 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
            >
              {copied ? t.copied : t.copy}
            </button>
            {onRadarAtTarget && (
              <button
                type="button"
                onClick={() => onRadarAtTarget(selectedEntity.lat, selectedEntity.lon)}
                title={t.tooltips.radarHere}
                data-testid="inspector-radar-btn"
                className="flex-1 border border-cyan-500/60 bg-cyan-500/10 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-cyan-300 transition hover:bg-cyan-500/20"
              >
                {t.radarHere}
              </button>
            )}
          </div>
        </div>
      </aside>
    );
  }

  // --- Satellite Inspector ---
  const sat = selectedSatellite!;
  const coordsText = formatLatLon(sat.lat, sat.lon, 4);
  const altFormatted = sat.altKm.toLocaleString('en-US', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const copyPayload = `${sat.name} | NORAD ${sat.noradId} | ${coordsText} | ${altFormatted} km`;

  return (
    <aside
      className="pointer-events-auto w-full border border-hud-border bg-hud-panel p-3 text-xs backdrop-blur-sm"
      aria-label={t.ariaLabel}
      data-testid="meridian-inspector"
    >
      <div className="flex items-center justify-between border-b border-hud-border/60 pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="h-2 w-2 shrink-0 rounded-full bg-hud-amber" />
          <h2 className="truncate text-xs font-semibold tracking-widest text-hud-accent">
            {t.satelliteTitle}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {lockButton}
          <button
            type="button"
            onClick={onClear}
            aria-label={t.clearAria}
            data-testid="inspector-clear-btn"
            className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
          >
            ESC
          </button>
          {onCollapseRight && (
            <button
              type="button"
              onClick={onCollapseRight}
              aria-expanded={true}
              aria-label={appT.collapseRightPanel}
              title={appT.collapseRightPanel}
              data-testid="collapse-right-panel"
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
            >
              »
            </button>
          )}
        </div>
      </div>

      {hiddenBanner}

      <div className="mt-2.5 space-y-2 select-text">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] tracking-widest text-slate-400">{t.name}</div>
            <div
              className="mt-0.5 truncate text-sm font-semibold text-slate-100"
              data-testid="inspector-name"
            >
              {sat.name}
            </div>
          </div>
          {isLocked && (
            <span
              className="shrink-0 border border-hud-amber/60 bg-hud-amber/15 px-1.5 py-0.5 text-[9px] font-semibold tracking-widest text-hud-amber"
              data-testid="inspector-lock-status"
            >
              {t.camLocked}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 border-t border-hud-border/40 pt-2 tabular-nums">
          <div>
            <div className="text-[10px] tracking-widest text-slate-400" title={t.tooltips.norad}>
              {t.noradId}
            </div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-norad-id">
              {sat.noradId}
            </div>
          </div>
          <div>
            <div className="text-[10px] tracking-widest text-slate-400" title={t.tooltips.regime}>
              {t.regimeGroup}
            </div>
            <div className="mt-0.5 truncate text-hud-accent" data-testid="inspector-regime">
              {translateRegime(locale, sat.regime)} · {translateSatGroup(locale, sat.group)}
            </div>
          </div>

          <div>
            <div className="text-[10px] tracking-widest text-slate-400">{t.altitude}</div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-altitude">
              {altFormatted} km
            </div>
          </div>
          <div>
            <div className="text-[10px] tracking-widest text-slate-400">{t.velocity}</div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-velocity">
              {sat.velocityKmS.toFixed(2)} km/s
            </div>
          </div>

          {sat.inclinationDeg !== undefined && sat.periodMin !== undefined && (
            <>
              <div>
                <div className="text-[10px] tracking-widest text-slate-400">{t.inclination}</div>
                <div className="mt-0.5 text-slate-200" data-testid="inspector-inclination">
                  {sat.inclinationDeg.toFixed(1)}°
                </div>
              </div>
              <div>
                <div className="text-[10px] tracking-widest text-slate-400">{t.period}</div>
                <div className="mt-0.5 text-slate-200" data-testid="inspector-period">
                  {sat.periodMin.toFixed(1)} min
                </div>
              </div>
            </>
          )}
        </div>

        <SatelliteAltitudeChart altitudeKm={sat.altKm} locale={locale} />

        <div className="border-t border-hud-border/40 pt-2 tabular-nums">
          <div className="text-[10px] tracking-widest text-slate-400">{t.subSatCoords}</div>
          <div className="mt-0.5 text-slate-200" data-testid="inspector-coords">
            {coordsText}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-hud-border/40 pt-1.5 text-[10px] tracking-wider text-slate-400 tabular-nums">
          <span>{t.orbitTrack}</span>
          <span className="text-hud-accent" data-testid="inspector-orbit-status">
            {orbitSampleCount > 0 ? t.orbitSamples(orbitSampleCount) : t.computing}
          </span>
        </div>

        <div className="flex items-center gap-1 border-t border-hud-border/40 pt-2 select-none">
          {onFocusTarget && (
            <button
              type="button"
              onClick={onFocusTarget}
              title={t.tooltips.focus}
              data-testid="inspector-focus-btn"
              className="flex-1 border border-hud-border/60 bg-slate-900/70 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
            >
              {t.focus}
            </button>
          )}
          <button
            type="button"
            onClick={() => handleCopy(copyPayload)}
            title={t.tooltips.copy}
            data-testid="inspector-copy-btn"
            className="flex-1 border border-hud-border/60 bg-slate-900/70 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
          >
            {copied ? t.copied : t.copy}
          </button>
          {onRadarAtTarget && (
            <button
              type="button"
              onClick={() => onRadarAtTarget(sat.lat, sat.lon)}
              title={t.tooltips.radarHere}
              data-testid="inspector-radar-btn"
              className="flex-1 border border-cyan-500/60 bg-cyan-500/10 px-1.5 py-1 text-[10px] font-semibold tracking-wider text-cyan-300 transition hover:bg-cyan-500/20"
            >
              {t.radarHere}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

export interface InspectorProps {
  onQuickSelect?: (noradId: number) => void;
  onToggleLock?: () => void;
  onFocusTarget?: () => void;
  onRadarAtTarget?: (lat: number, lon: number) => void;
  onRestoreVisibility?: () => void;
  onCollapseRight?: () => void;
}

export function Inspector({
  onQuickSelect,
  onToggleLock,
  onFocusTarget,
  onRadarAtTarget,
  onRestoreVisibility,
  onCollapseRight,
}: InspectorProps) {
  const selectedSatellite = useMeridianStore((s) => s.selectedSatellite);
  const selectedEntity = useMeridianStore((s) => s.selectedEntity);
  const selectedEntityTrack = useMeridianStore((s) => s.selectedEntityTrack);
  const selectedEarthquake = useMeridianStore((s) => s.selectedEarthquake);
  const selectedCable = useMeridianStore((s) => s.selectedCable);
  const orbitSampleCount = useMeridianStore((s) => s.orbitSampleCount);
  const lockedTarget = useMeridianStore((s) => s.lockedTarget);
  const hiddenReason = useMeridianStore((s) => s.selectedTargetHiddenReason);
  const simTimeMs = useMeridianStore((s) => s.simTimeMs);
  const clearSelection = useMeridianStore((s) => s.clearSelection);
  const toggleLockSelected = useMeridianStore((s) => s.toggleLockSelected);
  const timeZone = useMeridianStore(selectEffectiveTimeZone);
  const locale = useMeridianStore((s) => s.locale);

  return (
    <InspectorView
      selectedSatellite={selectedSatellite}
      selectedEntity={selectedEntity}
      selectedEntityTrack={selectedEntityTrack}
      selectedEarthquake={selectedEarthquake}
      selectedCable={selectedCable}
      orbitSampleCount={orbitSampleCount}
      isLocked={lockedTarget !== null}
      hiddenReason={hiddenReason}
      referenceNowMs={simTimeMs}
      onClear={clearSelection}
      onToggleLock={onToggleLock ?? toggleLockSelected}
      onFocusTarget={onFocusTarget}
      onRadarAtTarget={onRadarAtTarget}
      onRestoreVisibility={onRestoreVisibility}
      onQuickSelect={onQuickSelect}
      onCollapseRight={onCollapseRight}
      timeZone={timeZone}
      locale={locale}
    />
  );
}
