import { useEffect, useRef } from 'react';
import { MeridianEngine } from './engine/MeridianEngine';
import { useMeridianStore } from './store/useMeridianStore';

function formatUtcTimestamp(epochMs: number): string {
  return new Date(epochMs).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fps = useMeridianStore((state) => state.fps);
  const simTimeMs = useMeridianStore((state) => state.simTimeMs);
  const connectionStatus = useMeridianStore((state) => state.connectionStatus);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const engine = new MeridianEngine({
      container,
      onFpsSample: (value) => useMeridianStore.getState().setFps(value),
      onFrameDelta: (deltaMs) => useMeridianStore.getState().advanceSimTime(deltaMs),
    });
    engine.start();

    return () => {
      engine.dispose();
    };
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden bg-hud-bg text-slate-100">
      <div ref={containerRef} className="h-full w-full" data-testid="meridian-canvas-host" />

      <header className="pointer-events-none fixed left-4 right-4 top-4 flex items-center justify-between border border-hud-border bg-hud-panel px-4 py-2 text-xs tracking-wider backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <span className="h-2 w-2 rounded-full bg-hud-accent" />
          <span className="font-semibold text-hud-accent">MERIDIAN</span>
          <span className="text-slate-400">GLOBAL 3D TELEMETRY</span>
        </div>

        <div className="flex items-center gap-5 tabular-nums text-slate-300">
          <span>{formatUtcTimestamp(simTimeMs)}</span>
          <span>FPS: {fps}</span>
          <span className="uppercase text-hud-amber">LINK: {connectionStatus}</span>
        </div>
      </header>
    </div>
  );
}
