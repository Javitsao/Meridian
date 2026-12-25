import { TIME_SCALE_PRESETS, type TimeScalePreset } from '@meridian/shared';
import { useMeridianStore } from '../store/useMeridianStore';

export interface TimeScrubberHandlers {
  onTogglePause: () => void;
  onSelectScale: (scale: TimeScalePreset) => void;
  onResetLive: (nowMs?: number) => void;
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
  };
}

export function formatSimOffset(simTimeMs: number, referenceNowMs: number): string {
  const deltaSec = Math.round((simTimeMs - referenceNowMs) / 1000);
  if (Math.abs(deltaSec) < 2) return 'SYNCED';
  const sign = deltaSec >= 0 ? '+' : '-';
  const absSec = Math.abs(deltaSec);
  const hours = Math.floor(absSec / 3600);
  const minutes = Math.floor((absSec % 3600) / 60);
  const seconds = absSec % 60;
  if (hours > 0) {
    return `${sign}${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
  }
  return `${sign}${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
}

export interface TimeScrubberViewProps extends TimeScrubberHandlers {
  paused: boolean;
  timeScale: number;
  simTimeMs: number;
  referenceNowMs?: number;
}

export function TimeScrubberView({
  paused,
  timeScale,
  simTimeMs,
  referenceNowMs = Date.now(),
  onTogglePause,
  onSelectScale,
  onResetLive,
}: TimeScrubberViewProps) {
  const isLive = !paused && timeScale === 1 && Math.abs(simTimeMs - referenceNowMs) < 3000;
  const offsetText = formatSimOffset(simTimeMs, referenceNowMs);

  return (
    <div className="pointer-events-none fixed bottom-4 left-4 right-4 z-20 flex justify-center">
      <div
        className="pointer-events-auto flex flex-wrap items-center gap-2 border border-hud-border bg-hud-panel px-3 py-2 text-xs tracking-wider backdrop-blur-sm"
        role="toolbar"
        aria-label="Simulation Time Controls"
        data-testid="meridian-time-scrubber"
      >
        <button
          type="button"
          onClick={onTogglePause}
          aria-pressed={paused}
          data-testid="time-pause-btn"
          className={`min-w-[74px] border px-2.5 py-1 font-semibold transition ${
            paused
              ? 'border-hud-amber bg-hud-amber/20 text-hud-amber'
              : 'border-hud-border/70 bg-slate-900/70 text-slate-200 hover:border-hud-accent hover:text-hud-accent'
          }`}
        >
          {paused ? 'RESUME' : 'PAUSE'}
        </button>

        <div className="h-4 w-px bg-hud-border/50" aria-hidden="true" />

        <div className="flex items-center gap-1" role="group" aria-label="Time Speed Multiplier">
          {TIME_SCALE_PRESETS.map((scale) => {
            const active = !paused && timeScale === scale;
            return (
              <button
                key={scale}
                type="button"
                onClick={() => onSelectScale(scale)}
                aria-pressed={active}
                data-testid={`time-scale-${scale}`}
                className={`border px-2.5 py-1 tabular-nums transition ${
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
          className={`flex items-center gap-1.5 border px-2.5 py-1 font-semibold transition ${
            isLive
              ? 'border-emerald-400/70 bg-emerald-500/15 text-emerald-300'
              : 'border-hud-border/70 bg-slate-900/70 text-slate-200 hover:border-emerald-400 hover:text-emerald-300'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${isLive ? 'bg-emerald-400' : 'bg-slate-500'}`}
          />
          LIVE
        </button>

        <span
          className="hidden border-l border-hud-border/40 pl-2.5 text-[11px] tabular-nums text-slate-400 sm:inline"
          data-testid="time-offset-readout"
        >
          {offsetText}
        </span>
      </div>
    </div>
  );
}

const defaultHandlers = createTimeScrubberHandlers(useMeridianStore);

export function TimeScrubber() {
  const paused = useMeridianStore((s) => s.paused);
  const timeScale = useMeridianStore((s) => s.timeScale);
  const simTimeMs = useMeridianStore((s) => s.simTimeMs);

  return (
    <TimeScrubberView
      paused={paused}
      timeScale={timeScale}
      simTimeMs={simTimeMs}
      onTogglePause={defaultHandlers.onTogglePause}
      onSelectScale={defaultHandlers.onSelectScale}
      onResetLive={defaultHandlers.onResetLive}
    />
  );
}
