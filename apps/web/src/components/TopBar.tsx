import {
  useMeridianStore,
  type ConnectionStatus,
  type TleSourceStatus,
} from '../store/useMeridianStore';
import type { QualityTier } from '@meridian/shared';

export function formatUtcTimestamp(epochMs: number): string {
  const safeMs = Number.isFinite(epochMs) ? epochMs : Date.now();
  return new Date(safeMs).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export interface TopBarViewProps {
  simTimeMs: number;
  timeScale: number;
  paused: boolean;
  fps: number;
  satelliteCount: number;
  flightCount?: number;
  shipCount?: number;
  connectionStatus: ConnectionStatus;
  tleSource: TleSourceStatus;
  qualityTier?: QualityTier;
  autoDegraded?: boolean;
  referenceNowMs?: number;
}

export function TopBarView({
  simTimeMs,
  timeScale,
  paused,
  fps,
  satelliteCount,
  flightCount = 0,
  shipCount = 0,
  connectionStatus,
  tleSource,
  qualityTier = 'high',
  autoDegraded = false,
  referenceNowMs = Date.now(),
}: TopBarViewProps) {
  const isLive = !paused && timeScale === 1 && Math.abs(simTimeMs - referenceNowMs) < 3000;
  const modeLabel = paused ? 'PAUSED' : isLive ? 'LIVE' : `SIM ${timeScale}x`;
  const modeTone = paused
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

  return (
    <header
      className="pointer-events-none fixed left-4 right-4 top-4 z-20 flex flex-wrap items-center justify-between gap-3 border border-hud-border bg-hud-panel px-4 py-2 text-xs tracking-wider backdrop-blur-sm"
      data-testid="meridian-topbar"
    >
      <div className="flex items-center gap-3">
        <span className="h-2 w-2 rounded-full bg-hud-accent shadow-[0_0_8px_#38bdf8]" />
        <span className="font-semibold text-hud-accent">MERIDIAN</span>
        <span className="hidden text-slate-400 sm:inline">GLOBAL 3D TELEMETRY</span>
      </div>

      <div className="flex flex-wrap items-center gap-4 tabular-nums text-slate-300">
        <span
          className={`border px-1.5 py-0.5 text-[10px] font-semibold tracking-widest ${modeTone}`}
          data-testid="topbar-sim-mode"
        >
          {modeLabel}
        </span>
        <span className="select-text text-slate-100" data-testid="topbar-utc-clock">
          {formatUtcTimestamp(simTimeMs)}
        </span>
        <span className="text-sky-300" data-testid="topbar-sat-count">
          SAT: {satelliteCount.toLocaleString('en-US')}
        </span>
        <span className="text-amber-300" data-testid="topbar-flight-count">
          FLT: {flightCount.toLocaleString('en-US')}
        </span>
        <span className="text-emerald-300" data-testid="topbar-ship-count">
          SHP: {shipCount.toLocaleString('en-US')}
        </span>
        <span data-testid="topbar-fps">FPS: {fps}</span>
        <span className={`uppercase ${qualityTone}`} data-testid="topbar-quality-tier">
          GFX: {qualityTier}
          {autoDegraded ? '!' : ''}
        </span>
        <span className="uppercase text-slate-400" data-testid="topbar-tle-source">
          TLE: {tleSource}
        </span>
        <span className={`uppercase ${linkTone}`} data-testid="topbar-link-status">
          LINK: {connectionStatus}
        </span>
      </div>
    </header>
  );
}

export function TopBar() {
  const simTimeMs = useMeridianStore((s) => s.simTimeMs);
  const timeScale = useMeridianStore((s) => s.timeScale);
  const paused = useMeridianStore((s) => s.paused);
  const fps = useMeridianStore((s) => s.fps);
  const satelliteCount = useMeridianStore((s) => s.satelliteCount);
  const flightCount = useMeridianStore((s) => s.flightCount);
  const shipCount = useMeridianStore((s) => s.shipCount);
  const connectionStatus = useMeridianStore((s) => s.connectionStatus);
  const tleSource = useMeridianStore((s) => s.tleSource);
  const qualityTier = useMeridianStore((s) => s.qualityTier);
  const autoDegraded = useMeridianStore((s) => s.autoDegraded);

  return (
    <TopBarView
      simTimeMs={simTimeMs}
      timeScale={timeScale}
      paused={paused}
      fps={fps}
      satelliteCount={satelliteCount}
      flightCount={flightCount}
      shipCount={shipCount}
      connectionStatus={connectionStatus}
      tleSource={tleSource}
      qualityTier={qualityTier}
      autoDegraded={autoDegraded}
    />
  );
}
