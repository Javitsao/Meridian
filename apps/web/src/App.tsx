import { DEFAULT_RADAR_RADIUS_KM } from '@meridian/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Inspector } from './components/Inspector';
import { LayerPanel } from './components/LayerPanel';
import { RadarPanel } from './components/RadarPanel';
import { TimeScrubber } from './components/TimeScrubber';
import { TopBar } from './components/TopBar';
import { MeridianEngine } from './engine/MeridianEngine';
import { useMeridianStore } from './store/useMeridianStore';
import type { SearchMatchItem } from './utils/entityFilters';
import type { RadarHitKind } from './utils/spatialRadar';

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<MeridianEngine | null>(null);
  const [initError, setInitError] = useState<string | null>(null);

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
          : 'WebGL2 renderer could not be initialized on this device.',
      );
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.code === 'Space') {
        event.preventDefault();
        useMeridianStore.getState().togglePaused();
      } else if (event.key === 'Escape') {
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
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      engineRef.current = null;
      engine?.dispose();
    };
  }, []);

  const handleQuickSelect = useCallback((noradId: number) => {
    engineRef.current?.selectSatelliteByNoradId(noradId, true);
  }, []);

  const handleToggleLock = useCallback(() => {
    engineRef.current?.toggleLockSelected();
  }, []);

  const handleTriggerRadar = useCallback(
    (lat: number, lon: number, radiusKm: number = DEFAULT_RADAR_RADIUS_KM) => {
      engineRef.current?.triggerRadarQuery(lat, lon, radiusKm);
    },
    [],
  );

  const handleClearRadar = useCallback(() => {
    engineRef.current?.clearRadarQuery();
  }, []);

  const handleSelectTarget = useCallback(
    (kind: RadarHitKind | SearchMatchItem['kind'], id: number) => {
      engineRef.current?.selectByKindAndId(kind, id, true);
    },
    [],
  );

  return (
    <div className="relative h-full w-full overflow-hidden bg-hud-bg text-slate-100">
      <div ref={containerRef} className="h-full w-full" data-testid="meridian-canvas-host" />

      {initError && (
        <div
          role="alert"
          className="fixed inset-0 z-30 flex items-center justify-center bg-hud-bg/95 p-6 text-center text-xs"
        >
          <div className="max-w-md border border-hud-alert/60 bg-hud-panel p-5">
            <div className="font-semibold tracking-widest text-hud-alert">
              WEBGL INITIALIZATION FAILED
            </div>
            <p className="mt-2 text-slate-300">{initError}</p>
          </div>
        </div>
      )}

      <TopBar />
      <LayerPanel onSelectSearchMatch={handleSelectTarget} />

      <div className="pointer-events-none fixed right-4 top-20 z-20 flex max-h-[calc(100vh-9.5rem)] w-72 flex-col gap-3 overflow-y-auto">
        <Inspector onQuickSelect={handleQuickSelect} onToggleLock={handleToggleLock} />
        <RadarPanel
          onTriggerScan={handleTriggerRadar}
          onClearScan={handleClearRadar}
          onSelectHit={handleSelectTarget}
        />
      </div>

      <TimeScrubber />
    </div>
  );
}
