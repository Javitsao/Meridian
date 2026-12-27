import {
  TIME_SCALE_PRESETS,
  type HistoryStatusResponse,
  type TimeScalePreset,
} from '@meridian/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { getMessages, type Locale } from '../i18n/translations';
import {
  selectEffectiveTimeZone,
  useMeridianStore,
  type HistoryCoverage,
  type LayerVisibility,
} from '../store/useMeridianStore';
import {
  formatCompactClockInTimeZone,
  formatDateTimeInputInTimeZone,
  formatTimeZoneOffsetLabel,
  parseDateTimeInputInTimeZone,
} from '../utils/timezone';

/** Notable historical event preset: 2024-04-03 06:00 UTC (Hualien M7.4 mainshock + aftershocks in 24h USGS window). */
export const HUALIEN_2024_TIMESTAMP_MS = Date.UTC(2024, 3, 3, 6, 0, 0);
export const HUALIEN_2024_FOCUS = Object.freeze({
  lat: 23.81,
  lon: 121.56,
  distance: 138,
});

export interface SeekHistoricalTimeOptions {
  pause?: boolean;
  focusLat?: number;
  focusLon?: number;
  focusDistance?: number;
  ensureLayer?: keyof LayerVisibility;
}

export interface TimeScrubberHandlers {
  onTogglePause: () => void;
  onSelectScale: (scale: TimeScalePreset) => void;
  onResetLive: (nowMs?: number) => void;
  onSeekHistoricalTime?: (targetMs: number, options?: SeekHistoricalTimeOptions) => void;
  onRefreshHistoryStatus?: () => void;
}

export function createTimeScrubberHandlers(
  store = useMeridianStore,
): TimeScrubberHandlers {
  return {
    onTogglePause: () => {
      const state = store.getState();
      state.setPaused(!state.paused);
    },
    onSelectScale: (scale: TimeScalePreset) => {
      const state = store.getState();
      state.setTimeScale(scale);
      if (state.paused) {
        state.setPaused(false);
      }
    },
    onResetLive: (nowMs?: number) => {
      store.getState().resetToLiveTime(nowMs);
    },
    onSeekHistoricalTime: (targetMs: number, options?: { pause?: boolean }) => {
      store.getState().enterHistoricalTime(targetMs, options);
    },
  };
}

export function formatUtcInputValue(epochMs: number, timeZone = 'UTC'): string {
  return formatDateTimeInputInTimeZone(epochMs, timeZone);
}

export function parseUtcInputValue(raw: string, timeZone = 'UTC'): number | null {
  return parseDateTimeInputInTimeZone(raw, timeZone);
}

export function formatSimOffset(
  simTimeMs: number,
  referenceNowMs: number,
  syncedLabel = 'SYNCED',
  locale: Locale = 'en',
): string {
  const deltaSec = Math.round((simTimeMs - referenceNowMs) / 1000);
  if (Math.abs(deltaSec) < 2) return syncedLabel;
  const units = getMessages(locale).time;
  const sign = deltaSec >= 0 ? '+' : '-';
  const absSec = Math.abs(deltaSec);
  const hours = Math.floor(absSec / 3600);
  const minutes = Math.floor((absSec % 3600) / 60);
  const seconds = absSec % 60;
  if (hours > 0) {
    return `${sign}${String(hours).padStart(2, '0')}${units.hourUnit} ${String(minutes).padStart(2, '0')}${units.minuteUnit}`;
  }
  return `${sign}${String(minutes).padStart(2, '0')}${units.minuteUnit} ${String(seconds).padStart(2, '0')}${units.secondUnit}`;
}

export interface TimeScrubberViewProps extends TimeScrubberHandlers {
  paused: boolean;
  liveClock?: boolean;
  historicalMode?: boolean;
  historicalLoading?: boolean;
  historyStatus?: HistoryStatusResponse | null;
  historyCoverage?: HistoryCoverage | null;
  timeScale: number;
  simTimeMs: number;
  referenceNowMs?: number;
  timeZone?: string;
  locale?: Locale;
  helpOpen?: boolean;
  onSetHelpOpen?: (open: boolean) => void;
  historyOpen?: boolean;
  onSetHistoryOpen?: (open: boolean) => void;
}

export function TimeScrubberView({
  paused,
  liveClock,
  historicalMode = false,
  historicalLoading = false,
  historyStatus = null,
  historyCoverage = null,
  timeScale,
  simTimeMs,
  referenceNowMs = Date.now(),
  onTogglePause,
  onSelectScale,
  onResetLive,
  onSeekHistoricalTime,
  onRefreshHistoryStatus,
  timeZone = 'UTC',
  locale = 'en',
  helpOpen: controlledHelpOpen,
  onSetHelpOpen,
  historyOpen: controlledHistoryOpen,
  onSetHistoryOpen,
}: TimeScrubberViewProps) {
  const messages = getMessages(locale);
  const t = messages.time;
  const appT = messages.app;

  const [uncontrolledHelpOpen, setUncontrolledHelpOpen] = useState(false);
  const helpOpen = controlledHelpOpen ?? uncontrolledHelpOpen;
  const setHelpOpen = (next: boolean) => {
    if (onSetHelpOpen) {
      onSetHelpOpen(next);
    } else {
      setUncontrolledHelpOpen(next);
    }
  };

  const [uncontrolledHistoryOpen, setUncontrolledHistoryOpen] = useState(false);
  const historyOpen = controlledHistoryOpen ?? uncontrolledHistoryOpen;
  const setHistoryOpen = (next: boolean) => {
    if (next) {
      setHelpOpen(false);
      onRefreshHistoryStatus?.();
    }
    if (onSetHistoryOpen) {
      onSetHistoryOpen(next);
    } else {
      setUncontrolledHistoryOpen(next);
    }
  };

  const [utcInput, setUtcInput] = useState<string>(() => formatUtcInputValue(simTimeMs, timeZone));
  const [inputError, setInputError] = useState<string | null>(null);

  useEffect(() => {
    if (historyOpen) {
      setUtcInput(formatUtcInputValue(simTimeMs, timeZone));
      setInputError(null);
    }
  }, [historyOpen, simTimeMs, timeZone]);

  const activeTzLabel = formatTimeZoneOffsetLabel(timeZone, simTimeMs);
  const isLive =
    !historicalMode &&
    !paused &&
    timeScale === 1 &&
    (liveClock === true || Math.abs(simTimeMs - referenceNowMs) < 3000);
  const offsetText = isLive
    ? t.synced
    : formatSimOffset(simTimeMs, referenceNowMs, t.synced, locale);

  const handleHistorySubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parseUtcInputValue(utcInput, timeZone);
    if (parsed === null) {
      setInputError(t.historyInvalidTime);
      return;
    }
    const maxAllowedMs = Math.max(Date.now(), referenceNowMs) + 60_000;
    if (parsed < 0 || parsed > maxAllowedMs) {
      setInputError(t.historyRangeError);
      return;
    }
    setInputError(null);
    onSeekHistoricalTime?.(parsed, { pause: true });
  };

  const handleQuickJump = (targetMs: number, extraOptions?: SeekHistoricalTimeOptions) => {
    setInputError(null);
    setUtcInput(formatUtcInputValue(targetMs, timeZone));
    onSeekHistoricalTime?.(targetMs, { pause: true, ...extraOptions });
  };

  const hasArchive =
    Boolean(historyStatus?.hasRecordedHistory) &&
    historyStatus?.earliestMs !== null &&
    historyStatus?.latestMs !== null;
  const archiveMinMs = historyStatus?.earliestMs ?? referenceNowMs - 300_000;
  const archiveMaxMs = Math.max(archiveMinMs + 1_000, historyStatus?.latestMs ?? referenceNowMs);
  const clampedSliderMs = Math.max(archiveMinMs, Math.min(archiveMaxMs, simTimeMs));

  const flightDriftSec =
    historyCoverage?.flightsAvailable && historyCoverage.flightsSnapshotMs !== null
      ? Math.round((historyCoverage.flightsSnapshotMs - historyCoverage.requestedMs) / 1000)
      : null;
  const shipDriftSec =
    historyCoverage?.shipsAvailable && historyCoverage.shipsSnapshotMs !== null
      ? Math.round((historyCoverage.shipsSnapshotMs - historyCoverage.requestedMs) / 1000)
      : null;

  return (
    <div className="pointer-events-none flex shrink-0 flex-col items-center gap-1">
      {historyOpen && (
        <div
          role="dialog"
          aria-label={t.historyTitle}
          data-testid="time-history-popover"
          className="pointer-events-auto w-full max-w-xl border border-violet-400/60 bg-hud-panel px-3 py-2 text-[11px] text-slate-200 shadow-lg backdrop-blur-sm"
        >
          <div className="mb-1.5 flex items-center justify-between border-b border-hud-border/50 pb-1">
            <div className="flex items-center gap-2">
              <span className="font-semibold tracking-widest text-violet-300">
                {t.historyTitle}
              </span>
              {historicalLoading && (
                <span
                  className="text-[10px] text-hud-amber"
                  data-testid="time-history-loading"
                >
                  {t.historyLoading}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              aria-label={appT.closeAria}
              title={appT.closeAria}
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-hud-accent hover:text-hud-accent"
            >
              ×
            </button>
          </div>

          {/* Direct UTC Timestamp Picker */}
          <form onSubmit={handleHistorySubmit} className="flex flex-wrap items-center gap-1.5">
            <label
              htmlFor="meridian-history-utc-input"
              className="text-[10px] tracking-wider text-slate-300"
            >
              {t.historyTimeWithTzLabel(activeTzLabel)}
            </label>
            <input
              id="meridian-history-utc-input"
              type="datetime-local"
              min="1970-01-01T00:00"
              max={formatUtcInputValue(Math.max(Date.now(), referenceNowMs), timeZone)}
              value={utcInput}
              onChange={(e) => {
                setUtcInput(e.target.value);
                if (inputError) setInputError(null);
              }}
              data-testid="time-history-input"
              className="border border-hud-border/70 bg-slate-950/90 px-2 py-0.5 text-[11px] tabular-nums text-slate-100 focus:border-violet-400"
            />
            <button
              type="submit"
              data-testid="time-history-go-btn"
              className="border border-violet-400/80 bg-violet-500/20 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-violet-200 transition hover:bg-violet-500/35"
            >
              {t.historyGo}
            </button>
          </form>

          {inputError && (
            <div role="alert" className="mt-1 text-[10px] text-hud-amber">
              {inputError}
            </div>
          )}

          {/* Quick Jump Presets */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            <span className="mr-1 text-[10px] tracking-wider text-slate-400">
              {t.historyQuickLabel}:
            </span>
            {[
              { label: '-5m', deltaMs: 5 * 60_000 },
              { label: '-15m', deltaMs: 15 * 60_000 },
              { label: '-1h', deltaMs: 60 * 60_000 },
              { label: '-24h', deltaMs: 24 * 60 * 60_000 },
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => handleQuickJump(Date.now() - preset.deltaMs)}
                data-testid={`time-history-jump-${preset.label.replace('-', '')}`}
                className="border border-hud-border/60 bg-slate-900/70 px-1.5 py-0.5 text-[10px] tabular-nums text-slate-200 transition hover:border-violet-400 hover:text-violet-200"
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() =>
                handleQuickJump(HUALIEN_2024_TIMESTAMP_MS, {
                  focusLat: HUALIEN_2024_FOCUS.lat,
                  focusLon: HUALIEN_2024_FOCUS.lon,
                  focusDistance: HUALIEN_2024_FOCUS.distance,
                  ensureLayer: 'earthquakes',
                })
              }
              data-testid="time-history-preset-hualien"
              className="border border-orange-400/60 bg-orange-500/15 px-1.5 py-0.5 text-[10px] text-orange-200 transition hover:bg-orange-500/25"
            >
              {t.historyHualienPreset}
            </button>
          </div>

          {/* Recorded Real Traffic Archive Slider */}
          <div className="mt-2 border-t border-hud-border/40 pt-1.5">
            <div className="flex items-center justify-between text-[10px] text-slate-300">
              <span className="tracking-wider">{t.historyRecordedTitle}</span>
              {hasArchive && historyStatus && (
                <span className="tabular-nums text-emerald-300" data-testid="time-history-archive-meta">
                  {t.historyFramesSummary(
                    historyStatus.flightFrameCount,
                    historyStatus.shipFrameCount,
                  )}
                </span>
              )}
            </div>

            {hasArchive ? (
              <div className="mt-1 space-y-1">
                <input
                  type="range"
                  min={archiveMinMs}
                  max={archiveMaxMs}
                  step={1_000}
                  value={clampedSliderMs}
                  aria-label={t.historyRecordedTitle}
                  onChange={(e) => {
                    const nextMs = Number(e.target.value);
                    if (Number.isFinite(nextMs)) {
                      handleQuickJump(nextMs);
                    }
                  }}
                  data-testid="time-history-slider"
                  className="h-1.5 w-full cursor-pointer accent-violet-400"
                />
                <div className="flex items-center justify-between text-[10px] tabular-nums text-slate-400">
                  <span>{formatCompactClockInTimeZone(archiveMinMs, timeZone)}</span>
                  <span>{formatCompactClockInTimeZone(archiveMaxMs, timeZone)}</span>
                </div>
              </div>
            ) : (
              <p
                className="mt-1 text-[10px] leading-snug text-slate-400"
                data-testid="time-history-no-archive"
              >
                {t.historyNoArchiveHint}
              </p>
            )}
          </div>

          {/* Honest Per-Layer Coverage Badges when inspecting a past timestamp */}
          {historicalMode && historyCoverage && (
            <div
              className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-hud-border/40 pt-1.5 text-[10px]"
              data-testid="time-history-coverage"
            >
              <span className="border border-sky-400/50 bg-sky-500/15 px-1.5 py-0.5 text-sky-200">
                {t.historyCoveragePhysics}
              </span>
              <span className="border border-orange-400/50 bg-orange-500/15 px-1.5 py-0.5 text-orange-200">
                {t.historyCoverageQuakes(historyCoverage.earthquakeCount)}
              </span>
              <span
                className={
                  historyCoverage.flightsAvailable
                    ? 'border border-emerald-400/50 bg-emerald-500/15 px-1.5 py-0.5 text-emerald-200'
                    : 'border border-slate-600 bg-slate-900/70 px-1.5 py-0.5 text-slate-400'
                }
              >
                {t.historyCoverageFlights(
                  historyCoverage.flightsAvailable,
                  historyCoverage.flightCount,
                  flightDriftSec,
                )}
              </span>
              <span
                className={
                  historyCoverage.shipsAvailable
                    ? 'border border-emerald-400/50 bg-emerald-500/15 px-1.5 py-0.5 text-emerald-200'
                    : 'border border-slate-600 bg-slate-900/70 px-1.5 py-0.5 text-slate-400'
                }
              >
                {t.historyCoverageShips(
                  historyCoverage.shipsAvailable,
                  historyCoverage.shipCount,
                  shipDriftSec,
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {helpOpen && (
        <div
          role="dialog"
          aria-label={appT.helpTitle}
          data-testid="meridian-help-popover"
          className="pointer-events-auto max-w-lg border border-hud-border bg-hud-panel px-3 py-2 text-[11px] text-slate-200 shadow-lg backdrop-blur-sm"
        >
          <div className="mb-1 flex items-center justify-between border-b border-hud-border/50 pb-1">
            <span className="font-semibold tracking-widest text-hud-accent">{appT.helpTitle}</span>
            <button
              type="button"
              onClick={() => setHelpOpen(false)}
              aria-label={appT.closeAria}
              title={appT.closeAria}
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-hud-accent hover:text-hud-accent"
            >
              ×
            </button>
          </div>
          <ul className="space-y-0.5 text-[11px] leading-snug text-slate-300">
            {appT.helpItems.map((line) => (
              <li key={line}>• {line}</li>
            ))}
          </ul>
        </div>
      )}

      <div
        className="pointer-events-auto flex flex-wrap items-center gap-1.5 border border-hud-border bg-hud-panel px-2.5 py-1.5 text-xs tracking-wider backdrop-blur-sm"
        role="toolbar"
        aria-label={t.toolbarAria}
        data-testid="meridian-time-scrubber"
      >
        <button
          type="button"
          onClick={onTogglePause}
          aria-pressed={paused}
          data-testid="time-pause-btn"
          className={`min-w-[68px] border px-2 py-0.5 font-semibold transition ${
            paused
              ? 'border-hud-amber bg-hud-amber/20 text-hud-amber'
              : 'border-hud-border/70 bg-slate-900/70 text-slate-200 hover:border-hud-accent hover:text-hud-accent'
          }`}
        >
          {paused ? t.resume : t.pause}
        </button>

        <div className="h-4 w-px bg-hud-border/50" aria-hidden="true" />

        <div className="flex items-center gap-1" role="group" aria-label={t.speedGroupAria}>
          {TIME_SCALE_PRESETS.map((scale) => {
            const active = !paused && timeScale === scale;
            return (
              <button
                key={scale}
                type="button"
                onClick={() => onSelectScale(scale)}
                aria-pressed={active}
                data-testid={`time-scale-${scale}`}
                className={`border px-2 py-0.5 tabular-nums transition ${
                  active
                    ? 'border-hud-accent bg-hud-accent/20 font-semibold text-hud-accent'
                    : 'border-hud-border/60 bg-slate-900/60 text-slate-300 hover:border-hud-accent/80 hover:text-slate-100'
                }`}
              >
                {scale}x
              </button>
            );
          })}
        </div>

        <div className="h-4 w-px bg-hud-border/50" aria-hidden="true" />

        <button
          type="button"
          onClick={() => onResetLive()}
          aria-pressed={isLive}
          data-testid="time-live-btn"
          className={`flex items-center gap-1.5 border px-2 py-0.5 font-semibold transition ${
            isLive
              ? 'border-emerald-400/70 bg-emerald-500/15 text-emerald-300'
              : 'border-hud-border/70 bg-slate-900/70 text-slate-200 hover:border-emerald-400 hover:text-emerald-300'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${isLive ? 'bg-emerald-400' : 'bg-slate-500'}`}
          />
          {t.live}
        </button>

        <button
          type="button"
          onClick={() => setHistoryOpen(!historyOpen)}
          aria-expanded={historyOpen}
          aria-pressed={historicalMode}
          data-testid="time-history-btn"
          className={`border px-2 py-0.5 font-semibold transition ${
            historicalMode || historyOpen
              ? 'border-violet-400 bg-violet-500/20 text-violet-200'
              : 'border-hud-border/70 bg-slate-900/70 text-slate-200 hover:border-violet-400 hover:text-violet-200'
          }`}
        >
          {t.history}
        </button>

        <span
          className="hidden border-l border-hud-border/40 pl-2 text-[11px] tabular-nums text-slate-300 sm:inline"
          data-testid="time-offset-readout"
        >
          {offsetText}
        </span>

        <button
          type="button"
          onClick={() => {
            if (!helpOpen) setHistoryOpen(false);
            setHelpOpen(!helpOpen);
          }}
          aria-expanded={helpOpen}
          aria-label={appT.helpToggleAria}
          title={appT.controlsHint}
          data-testid="time-help-btn"
          className={`border px-1.5 py-0.5 text-[10px] font-semibold transition ${
            helpOpen
              ? 'border-hud-accent bg-hud-accent/20 text-hud-accent'
              : 'border-hud-border/60 bg-slate-900/60 text-slate-300 hover:border-hud-accent hover:text-hud-accent'
          }`}
        >
          ?
        </button>
      </div>

      <div
        className="hidden border border-hud-border/40 bg-slate-950/75 px-2.5 py-0.5 text-[10px] tracking-wide text-slate-300 backdrop-blur-sm lg:block"
        data-testid="meridian-controls-hint"
      >
        {appT.controlsHint}
      </div>
    </div>
  );
}

const defaultHandlers = createTimeScrubberHandlers(useMeridianStore);

export interface TimeScrubberProps {
  helpOpen?: boolean;
  onSetHelpOpen?: (open: boolean) => void;
  historyOpen?: boolean;
  onSetHistoryOpen?: (open: boolean) => void;
  onResetLive?: (nowMs?: number) => void;
  onSeekHistoricalTime?: (targetMs: number, options?: SeekHistoricalTimeOptions) => void;
  onRefreshHistoryStatus?: () => void;
}

export function TimeScrubber({
  helpOpen,
  onSetHelpOpen,
  historyOpen,
  onSetHistoryOpen,
  onResetLive,
  onSeekHistoricalTime,
  onRefreshHistoryStatus,
}: TimeScrubberProps = {}) {
  const paused = useMeridianStore((s) => s.paused);
  const liveClock = useMeridianStore((s) => s.liveClock);
  const historicalMode = useMeridianStore((s) => s.historicalMode);
  const historicalLoading = useMeridianStore((s) => s.historicalLoading);
  const historyStatus = useMeridianStore((s) => s.historyStatus);
  const historyCoverage = useMeridianStore((s) => s.historyCoverage);
  const timeScale = useMeridianStore((s) => s.timeScale);
  const simTimeMs = useMeridianStore((s) => s.simTimeMs);
  const timeZone = useMeridianStore(selectEffectiveTimeZone);
  const locale = useMeridianStore((s) => s.locale);

  return (
    <TimeScrubberView
      paused={paused}
      liveClock={liveClock}
      historicalMode={historicalMode}
      historicalLoading={historicalLoading}
      historyStatus={historyStatus}
      historyCoverage={historyCoverage}
      timeScale={timeScale}
      simTimeMs={simTimeMs}
      onTogglePause={defaultHandlers.onTogglePause}
      onSelectScale={defaultHandlers.onSelectScale}
      onResetLive={onResetLive ?? defaultHandlers.onResetLive}
      onSeekHistoricalTime={onSeekHistoricalTime ?? defaultHandlers.onSeekHistoricalTime}
      onRefreshHistoryStatus={onRefreshHistoryStatus}
      timeZone={timeZone}
      locale={locale}
      helpOpen={helpOpen}
      onSetHelpOpen={onSetHelpOpen}
      historyOpen={historyOpen}
      onSetHistoryOpen={onSetHistoryOpen}
    />
  );
}
