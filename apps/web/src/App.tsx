import { DEFAULT_RADAR_RADIUS_KM } from '@meridian/shared';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Inspector } from './components/Inspector';
import { LayerPanel } from './components/LayerPanel';
import { RadarPanel } from './components/RadarPanel';
import { TimeScrubber } from './components/TimeScrubber';
import { TopBar } from './components/TopBar';
import { MeridianEngine } from './engine/MeridianEngine';
import { getMessages } from './i18n/translations';
import { useMeridianStore } from './store/useMeridianStore';
import type { SearchMatchItem } from './utils/entityFilters';
import type { RadarHitKind } from './utils/spatialRadar';

const COMPACT_AUTO_COLLAPSE_WIDTH_PX = 768;

function isCompactViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth < COMPACT_AUTO_COLLAPSE_WIDTH_PX;
}

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<MeridianEngine | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [leftOpen, setLeftOpen] = useState<boolean>(() => !isCompactViewport());
  const [rightOpen, setRightOpen] = useState<boolean>(() => !isCompactViewport());
  const [helpOpen, setHelpOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const helpOpenRef = useRef(false);
  helpOpenRef.current = helpOpen;
  const historyOpenRef = useRef(false);
  historyOpenRef.current = historyOpen;
  const leftOpenRef = useRef(leftOpen);
  leftOpenRef.current = leftOpen;
  const rightOpenRef = useRef(rightOpen);
  rightOpenRef.current = rightOpen;
  const preCompactPanelsRef = useRef<{ left: boolean; right: boolean } | null>(null);

  const locale = useMeridianStore((s) => s.locale);
  const radarArmed = useMeridianStore((s) => s.radarArmed);
  const liveAnnouncement = useMeridianStore((s) => s.liveAnnouncement);
  const appMessages = getMessages(locale).app;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      if (document.documentElement) {
        document.documentElement.lang = locale;
      }
      document.title = getMessages(locale).app.documentTitle;
    }
  }, [locale]);

  // Auto-collapse sidebars on very narrow/split viewports (< 768px) and auto-restore when returning to desktop width
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let wasCompact = isCompactViewport();
    const handleViewportResize = () => {
      const nowCompact = isCompactViewport();
      if (nowCompact && !wasCompact) {
        preCompactPanelsRef.current = {
          left: leftOpenRef.current,
          right: rightOpenRef.current,
        };
        setLeftOpen(false);
        setRightOpen(false);
      } else if (!nowCompact && wasCompact) {
        const restore = preCompactPanelsRef.current ?? { left: true, right: true };
        preCompactPanelsRef.current = null;
        setLeftOpen(restore.left);
        setRightOpen(restore.right);
      }
      wasCompact = nowCompact;
    };
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let engine: MeridianEngine | null = null;
    try {
      engine = new MeridianEngine({
        container,
        onFpsSample: (value) => useMeridianStore.getState().setFps(value),
      });
      engineRef.current = engine;
      engine.start();
      setInitError(null);
    } catch (err) {
      setInitError(
        err instanceof Error
          ? err.message
          : getMessages(useMeridianStore.getState().locale).app.webglFallbackError,
      );
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.code === 'Space') {
        event.preventDefault();
        useMeridianStore.getState().togglePaused();
      } else if (event.key === 'Escape') {
        if (helpOpenRef.current) {
          event.preventDefault();
          setHelpOpen(false);
          return;
        }
        if (historyOpenRef.current) {
          event.preventDefault();
          setHistoryOpen(false);
          return;
        }
        const state = useMeridianStore.getState();
        if (state.lockedTarget !== null) {
          engineRef.current?.unlockCamera();
        } else if (state.radarArmed) {
          state.setRadarArmed(false);
        } else {
          engineRef.current?.clearSelection();
        }
      } else if (event.key === 'l' || event.key === 'L') {
        engineRef.current?.toggleLockSelected();
      } else if (event.key === '/') {
        event.preventDefault();
        setLeftOpen(true);
        setTimeout(() => {
          const searchEl = document.getElementById('meridian-entity-search') as HTMLInputElement | null;
          if (searchEl) {
            searchEl.focus();
            searchEl.select();
          }
        }, 0);
      } else if (event.key === 'r' || event.key === 'R') {
        setRightOpen(true);
        useMeridianStore.getState().toggleRadarArmed();
      } else if (event.key === 'h' || event.key === 'H') {
        setLeftOpen((prevLeft) => {
          const next = !prevLeft;
          setRightOpen(next);
          return next;
        });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      engineRef.current = null;
      engine?.dispose();
    };
  }, []);

  const handleCanvasKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const engine = engineRef.current;
    if (!engine) return;
    const stepRad = 0.12;
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        engine.nudgeCameraOrbit(-stepRad, 0);
        break;
      case 'ArrowRight':
        event.preventDefault();
        engine.nudgeCameraOrbit(stepRad, 0);
        break;
      case 'ArrowUp':
        event.preventDefault();
        engine.nudgeCameraOrbit(0, -stepRad);
        break;
      case 'ArrowDown':
        event.preventDefault();
        engine.nudgeCameraOrbit(0, stepRad);
        break;
      case '+':
      case '=':
        event.preventDefault();
        engine.nudgeCameraZoom(0.76);
        break;
      case '-':
      case '_':
        event.preventDefault();
        engine.nudgeCameraZoom(1.32);
        break;
    }
  }, []);

  const handleQuickSelect = useCallback((noradId: number) => {
    engineRef.current?.selectSatelliteByNoradId(noradId, true);
    useMeridianStore.getState().announce(`Selected satellite NORAD ${noradId}`);
  }, []);

  const handleToggleLock = useCallback(() => {
    const locked = engineRef.current?.toggleLockSelected();
    useMeridianStore.getState().announce(locked ? 'Camera locked onto target' : 'Camera unlocked');
  }, []);

  const handleFocusTarget = useCallback(() => {
    engineRef.current?.focusSelectedTarget();
  }, []);

  const handleRestoreVisibility = useCallback(() => {
    engineRef.current?.restoreSelectedTargetVisibility();
  }, []);

  const handleTriggerRadar = useCallback(
    (lat: number, lon: number, radiusKm?: number) => {
      const effectiveRadius =
        radiusKm ?? useMeridianStore.getState().radarRadiusKm ?? DEFAULT_RADAR_RADIUS_KM;
      const out = engineRef.current?.triggerRadarQuery(lat, lon, effectiveRadius);
      if (out) {
        const total =
          out.result.flights.length + out.result.ships.length + out.result.satellites.length;
        useMeridianStore
          .getState()
          .announce(`Spatial radar scanned ${total} contacts within ${Math.round(effectiveRadius)} km`);
      }
    },
    [],
  );

  const handleClearRadar = useCallback(() => {
    engineRef.current?.clearRadarQuery();
  }, []);

  const handleSelectTarget = useCallback(
    (kind: RadarHitKind | SearchMatchItem['kind'], id: number | string) => {
      setRightOpen(true);
      engineRef.current?.selectByKindAndId(kind, id, true);
      useMeridianStore.getState().announce(`Selected ${kind} ${id}`);
    },
    [],
  );

  const handleSetFeedMode = useCallback((mode: 'replay' | 'hybrid') => {
    void engineRef.current?.setTelemetryFeedMode(mode).then(() => {
      useMeridianStore.getState().announce(`Telemetry feed switched to ${mode}`);
    });
  }, []);

  const handleSeekHistoricalTime = useCallback(
    (
      targetMs: number,
      options?: {
        pause?: boolean;
        focusLat?: number;
        focusLon?: number;
        focusDistance?: number;
        ensureLayer?: 'satellites' | 'flights' | 'ships' | 'cables' | 'earthquakes' | 'clouds';
      },
    ) => {
      if (engineRef.current) {
        void engineRef.current.seekHistoricalTime(targetMs, options);
      } else {
        useMeridianStore.getState().enterHistoricalTime(targetMs, options);
      }
      useMeridianStore
        .getState()
        .announce(`Jumped to historical UTC timestamp ${new Date(targetMs).toISOString()}`);
    },
    [],
  );

  const handleResetLive = useCallback((nowMs?: number) => {
    if (engineRef.current) {
      engineRef.current.returnToLive(nowMs);
    } else {
      useMeridianStore.getState().resetToLiveTime(nowMs);
    }
    useMeridianStore.getState().announce('Returned to live telemetry clock');
  }, []);

  const handleRefreshHistoryStatus = useCallback(() => {
    void engineRef.current?.refreshHistoryStatus();
  }, []);

  const handleToggleHudBoth = useCallback(() => {
    const anyOpen = leftOpen || rightOpen;
    setLeftOpen(!anyOpen);
    setRightOpen(!anyOpen);
  }, [leftOpen, rightOpen]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-hud-bg text-slate-100">
      <main className="h-full w-full">
        <div
          ref={containerRef}
          tabIndex={0}
          role="application"
          aria-label={appMessages.canvasAria}
          onKeyDown={handleCanvasKeyDown}
          className={`h-full w-full ${radarArmed ? 'cursor-crosshair' : ''}`}
          data-testid="meridian-canvas-host"
        />
      </main>

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="meridian-live-announcer"
      >
        {liveAnnouncement}
      </div>

      {initError && (
        <div
          role="alert"
          className="fixed inset-0 z-30 flex items-center justify-center bg-hud-bg/95 p-6 text-center text-xs"
        >
          <div className="max-w-md border border-hud-alert/60 bg-hud-panel p-5">
            <div className="font-semibold tracking-widest text-hud-alert">
              {appMessages.webglInitFailed}
            </div>
            <p className="mt-2 text-slate-300">{initError}</p>
          </div>
        </div>
      )}

      {/* Full-viewport responsive Flex-Column HUD layout: mathematically prevents TopBar / Sidebar / TimeScrubber overlaps at every viewport size */}
      <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between gap-2 p-3">
        <TopBar hudExpanded={leftOpen || rightOpen} onToggleHud={handleToggleHudBoth} />

        <div className="pointer-events-none flex min-h-0 flex-1 items-start justify-between gap-2.5">
          {leftOpen ? (
            <LayerPanel
              onSelectSearchMatch={handleSelectTarget}
              onSetFeedMode={handleSetFeedMode}
              onCollapse={() => setLeftOpen(false)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setLeftOpen(true)}
              aria-expanded={false}
              aria-controls="meridian-layer-panel"
              data-testid="expand-left-panel"
              className="pointer-events-auto border border-hud-border bg-hud-panel px-2.5 py-1.5 text-[11px] font-semibold tracking-widest text-hud-accent backdrop-blur-sm transition hover:border-hud-accent"
            >
              » {appMessages.expandLeftPanel}
            </button>
          )}

          {rightOpen ? (
            <div
              id="meridian-right-rail"
              className="hud-scroll pointer-events-auto flex max-h-full w-64 shrink-0 flex-col gap-2.5 overflow-y-auto lg:w-72"
              data-testid="meridian-right-rail"
            >
              <Inspector
                onQuickSelect={handleQuickSelect}
                onToggleLock={handleToggleLock}
                onFocusTarget={handleFocusTarget}
                onRadarAtTarget={handleTriggerRadar}
                onRestoreVisibility={handleRestoreVisibility}
                onCollapseRight={() => setRightOpen(false)}
              />
              <RadarPanel
                onTriggerScan={handleTriggerRadar}
                onClearScan={handleClearRadar}
                onSelectHit={handleSelectTarget}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setRightOpen(true)}
              aria-expanded={false}
              aria-controls="meridian-right-rail"
              data-testid="expand-right-panel"
              className="pointer-events-auto border border-hud-border bg-hud-panel px-2.5 py-1.5 text-[11px] font-semibold tracking-widest text-hud-accent backdrop-blur-sm transition hover:border-hud-accent"
            >
              {appMessages.expandRightPanel} «
            </button>
          )}
        </div>

        <TimeScrubber
          helpOpen={helpOpen}
          onSetHelpOpen={setHelpOpen}
          historyOpen={historyOpen}
          onSetHistoryOpen={setHistoryOpen}
          onResetLive={handleResetLive}
          onSeekHistoricalTime={handleSeekHistoricalTime}
          onRefreshHistoryStatus={handleRefreshHistoryStatus}
        />
      </div>
    </div>
  );
}
