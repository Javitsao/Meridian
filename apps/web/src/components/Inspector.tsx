import type { SatelliteTelemetry } from '@meridian/shared';
import { useMeridianStore } from '../store/useMeridianStore';

export function formatLatLon(lat: number, lon: number): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lonHem = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latHem}  ${Math.abs(lon).toFixed(2)}°${lonHem}`;
}

export interface QuickTargetPreset {
  noradId: number;
  label: string;
}

export const QUICK_TARGETS: readonly QuickTargetPreset[] = [
  { noradId: 25544, label: 'ISS (25544)' },
  { noradId: 48274, label: 'CSS (48274)' },
  { noradId: 20580, label: 'HST (20580)' },
] as const;

export interface InspectorViewProps {
  selectedSatellite: SatelliteTelemetry | null;
  orbitSampleCount: number;
  onClear: () => void;
  onQuickSelect?: (noradId: number) => void;
}

export function InspectorView({
  selectedSatellite,
  orbitSampleCount,
  onClear,
  onQuickSelect,
}: InspectorViewProps) {
  if (!selectedSatellite) {
    return (
      <aside
        className="pointer-events-auto fixed right-4 top-20 z-20 w-72 border border-hud-border bg-hud-panel p-3.5 text-xs backdrop-blur-sm"
        aria-label="Satellite Inspector"
        data-testid="meridian-inspector"
      >
        <div className="flex items-center justify-between border-b border-hud-border/60 pb-2">
          <span className="font-semibold tracking-widest text-hud-accent">INSPECTOR</span>
          <span className="text-[10px] tracking-widest text-slate-400">STANDBY</span>
        </div>

        <p className="mt-2.5 leading-relaxed text-slate-400">
          Click any satellite on the globe to inspect live telemetry and its 90-minute predicted
          orbit.
        </p>

        {onQuickSelect && (
          <div className="mt-3 border-t border-hud-border/40 pt-2.5">
            <div className="mb-1.5 text-[10px] tracking-widest text-slate-400">QUICK ACQUIRE</div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TARGETS.map((target) => (
                <button
                  key={target.noradId}
                  type="button"
                  onClick={() => onQuickSelect(target.noradId)}
                  data-testid={`quick-select-${target.noradId}`}
                  className="border border-hud-border/70 bg-slate-900/70 px-2 py-1 text-[11px] text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
                >
                  {target.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>
    );
  }

  return (
    <aside
      className="pointer-events-auto fixed right-4 top-20 z-20 w-72 border border-hud-border bg-hud-panel p-3.5 text-xs backdrop-blur-sm"
      aria-label="Satellite Inspector"
      data-testid="meridian-inspector"
    >
      <div className="flex items-center justify-between border-b border-hud-border/60 pb-2">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-hud-amber" />
          <span className="font-semibold tracking-widest text-hud-accent">TARGET TELEMETRY</span>
        </div>
        <button
          type="button"
          onClick={onClear}
          aria-label="Clear target selection"
          data-testid="inspector-clear-btn"
          className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
        >
          ESC
        </button>
      </div>

      <div className="mt-3 space-y-2.5 select-text">
        <div>
          <div className="text-[10px] tracking-widest text-slate-400">NAME</div>
          <div
            className="mt-0.5 truncate text-sm font-semibold text-slate-100"
            data-testid="inspector-name"
          >
            {selectedSatellite.name}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 border-t border-hud-border/40 pt-2.5 tabular-nums">
          <div>
            <div className="text-[10px] tracking-widest text-slate-400">NORAD ID</div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-norad-id">
              {selectedSatellite.noradId}
            </div>
          </div>
          <div>
            <div className="text-[10px] tracking-widest text-slate-400">REGIME / GROUP</div>
            <div className="mt-0.5 text-hud-accent" data-testid="inspector-regime">
              {selectedSatellite.regime} · {selectedSatellite.group}
            </div>
          </div>

          <div>
            <div className="text-[10px] tracking-widest text-slate-400">ALTITUDE</div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-altitude">
              {selectedSatellite.altKm.toFixed(1)} km
            </div>
          </div>
          <div>
            <div className="text-[10px] tracking-widest text-slate-400">VELOCITY</div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-velocity">
              {selectedSatellite.velocityKmS.toFixed(2)} km/s
            </div>
          </div>
        </div>

        <div className="border-t border-hud-border/40 pt-2.5 tabular-nums">
          <div className="text-[10px] tracking-widest text-slate-400">SUB-SATELLITE COORDS</div>
          <div className="mt-0.5 text-slate-200" data-testid="inspector-coords">
            {formatLatLon(selectedSatellite.lat, selectedSatellite.lon)}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-hud-border/40 pt-2 text-[10px] tracking-wider text-slate-400 tabular-nums">
          <span>ORBIT TRACK</span>
          <span className="text-hud-accent" data-testid="inspector-orbit-status">
            {orbitSampleCount > 0 ? `+90 MIN (${orbitSampleCount} PTS)` : 'COMPUTING...'}
          </span>
        </div>
      </div>
    </aside>
  );
}

export interface InspectorProps {
  onQuickSelect?: (noradId: number) => void;
}

export function Inspector({ onQuickSelect }: InspectorProps) {
  const selectedSatellite = useMeridianStore((s) => s.selectedSatellite);
  const orbitSampleCount = useMeridianStore((s) => s.orbitSampleCount);
  const clearSelection = useMeridianStore((s) => s.clearSelection);

  return (
    <InspectorView
      selectedSatellite={selectedSatellite}
      orbitSampleCount={orbitSampleCount}
      onClear={clearSelection}
      onQuickSelect={onQuickSelect}
    />
  );
}
