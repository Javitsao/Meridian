import type { EntityMetadata, SatelliteTelemetry } from '@meridian/shared';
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
  selectedEntity?: EntityMetadata | null;
  orbitSampleCount: number;
  isLocked?: boolean;
  onClear: () => void;
  onToggleLock?: () => void;
  onQuickSelect?: (noradId: number) => void;
}

export function InspectorView({
  selectedSatellite,
  selectedEntity = null,
  orbitSampleCount,
  isLocked = false,
  onClear,
  onToggleLock,
  onQuickSelect,
}: InspectorViewProps) {
  if (!selectedSatellite && !selectedEntity) {
    return (
      <aside
        className="pointer-events-auto w-72 border border-hud-border bg-hud-panel p-3.5 text-xs backdrop-blur-sm"
        aria-label="Target Inspector"
        data-testid="meridian-inspector"
      >
        <div className="flex items-center justify-between border-b border-hud-border/60 pb-2">
          <span className="font-semibold tracking-widest text-hud-accent">INSPECTOR</span>
          <span className="text-[10px] tracking-widest text-slate-400">STANDBY</span>
        </div>

        <p className="mt-2.5 leading-relaxed text-slate-400">
          Click any satellite, flight, or ship on the globe to inspect live telemetry, orbital
          predictions, or Lock-On tracking.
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

  const lockButton = onToggleLock ? (
    <button
      type="button"
      onClick={onToggleLock}
      aria-pressed={isLocked}
      data-testid="inspector-lock-btn"
      className={`border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider transition ${
        isLocked
          ? 'border-hud-amber bg-hud-amber/20 text-hud-amber'
          : 'border-hud-accent/60 bg-hud-accent/10 text-hud-accent hover:bg-hud-accent/20'
      }`}
    >
      {isLocked ? 'UNLOCK' : 'LOCK'}
    </button>
  ) : null;

  if (selectedEntity && !selectedSatellite) {
    const isFlight = selectedEntity.layer === 'flights';
    const speedKnots = selectedEntity.speed * 1.943844;
    const altFeet = Math.round(selectedEntity.alt * 3.28084);
    const idLabel = isFlight ? 'ICAO24 / ID' : 'MMSI';
    const idFormatted = isFlight
      ? `${selectedEntity.entityId.toString(16).toUpperCase().padStart(6, '0')} (${selectedEntity.entityId})`
      : String(selectedEntity.entityId);

    return (
      <aside
        className="pointer-events-auto w-72 border border-hud-border bg-hud-panel p-3.5 text-xs backdrop-blur-sm"
        aria-label="Target Inspector"
        data-testid="meridian-inspector"
      >
        <div className="flex items-center justify-between border-b border-hud-border/60 pb-2">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${isFlight ? 'bg-amber-400' : 'bg-emerald-400'}`}
            />
            <span className="font-semibold tracking-widest text-hud-accent">
              {isFlight ? 'FLIGHT TELEMETRY' : 'VESSEL TELEMETRY'}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {lockButton}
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
        </div>

        <div className="mt-3 space-y-2.5 select-text">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] tracking-widest text-slate-400">
                {isFlight ? 'CALLSIGN' : 'VESSEL'}
              </div>
              <div
                className="mt-0.5 truncate text-sm font-semibold text-slate-100"
                data-testid="inspector-name"
              >
                {selectedEntity.name || selectedEntity.callsign}
              </div>
            </div>
            {isLocked && (
              <span
                className="shrink-0 border border-hud-amber/60 bg-hud-amber/15 px-1.5 py-0.5 text-[9px] font-semibold tracking-widest text-hud-amber"
                data-testid="inspector-lock-status"
              >
                CAM LOCKED
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5 border-t border-hud-border/40 pt-2.5 tabular-nums">
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">{idLabel}</div>
              <div className="mt-0.5 truncate text-slate-100" data-testid="inspector-entity-id">
                {idFormatted}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">CATEGORY</div>
              <div className="mt-0.5 truncate text-hud-accent" data-testid="inspector-category">
                {selectedEntity.category ?? (isFlight ? 'Aircraft' : 'Vessel')}
              </div>
            </div>

            <div>
              <div className="text-[10px] tracking-widest text-slate-400">ALTITUDE</div>
              <div className="mt-0.5 text-slate-100" data-testid="inspector-altitude">
                {isFlight
                  ? `${Math.round(selectedEntity.alt).toLocaleString('en-US')} m (${altFeet.toLocaleString('en-US')} ft)`
                  : 'SURFACE (0 m)'}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">SPEED</div>
              <div className="mt-0.5 text-slate-100" data-testid="inspector-speed">
                {speedKnots.toFixed(1)} kts ({selectedEntity.speed.toFixed(1)} m/s)
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 border-t border-hud-border/40 pt-2.5 tabular-nums">
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">HEADING</div>
              <div className="mt-0.5 text-slate-200" data-testid="inspector-heading">
                {String(Math.round(selectedEntity.heading) % 360).padStart(3, '0')}°
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-widest text-slate-400">ORIGIN</div>
              <div className="mt-0.5 truncate text-slate-200" data-testid="inspector-origin">
                {selectedEntity.originCountry ?? 'N/A'}
              </div>
            </div>
          </div>

          <div className="border-t border-hud-border/40 pt-2.5 tabular-nums">
            <div className="text-[10px] tracking-widest text-slate-400">COORDINATES</div>
            <div className="mt-0.5 text-slate-200" data-testid="inspector-coords">
              {formatLatLon(selectedEntity.lat, selectedEntity.lon)}
            </div>
          </div>
        </div>
      </aside>
    );
  }

  const sat = selectedSatellite!;
  return (
    <aside
      className="pointer-events-auto w-72 border border-hud-border bg-hud-panel p-3.5 text-xs backdrop-blur-sm"
      aria-label="Target Inspector"
      data-testid="meridian-inspector"
    >
      <div className="flex items-center justify-between border-b border-hud-border/60 pb-2">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-hud-amber" />
          <span className="font-semibold tracking-widest text-hud-accent">TARGET TELEMETRY</span>
        </div>
        <div className="flex items-center gap-1.5">
          {lockButton}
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
      </div>

      <div className="mt-3 space-y-2.5 select-text">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] tracking-widest text-slate-400">NAME</div>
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
              CAM LOCKED
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5 border-t border-hud-border/40 pt-2.5 tabular-nums">
          <div>
            <div className="text-[10px] tracking-widest text-slate-400">NORAD ID</div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-norad-id">
              {sat.noradId}
            </div>
          </div>
          <div>
            <div className="text-[10px] tracking-widest text-slate-400">REGIME / GROUP</div>
            <div className="mt-0.5 text-hud-accent" data-testid="inspector-regime">
              {sat.regime} · {sat.group}
            </div>
          </div>

          <div>
            <div className="text-[10px] tracking-widest text-slate-400">ALTITUDE</div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-altitude">
              {sat.altKm.toFixed(1)} km
            </div>
          </div>
          <div>
            <div className="text-[10px] tracking-widest text-slate-400">VELOCITY</div>
            <div className="mt-0.5 text-slate-100" data-testid="inspector-velocity">
              {sat.velocityKmS.toFixed(2)} km/s
            </div>
          </div>
        </div>

        <div className="border-t border-hud-border/40 pt-2.5 tabular-nums">
          <div className="text-[10px] tracking-widest text-slate-400">SUB-SATELLITE COORDS</div>
          <div className="mt-0.5 text-slate-200" data-testid="inspector-coords">
            {formatLatLon(sat.lat, sat.lon)}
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
  onToggleLock?: () => void;
}

export function Inspector({ onQuickSelect, onToggleLock }: InspectorProps) {
  const selectedSatellite = useMeridianStore((s) => s.selectedSatellite);
  const selectedEntity = useMeridianStore((s) => s.selectedEntity);
  const orbitSampleCount = useMeridianStore((s) => s.orbitSampleCount);
  const lockedTarget = useMeridianStore((s) => s.lockedTarget);
  const clearSelection = useMeridianStore((s) => s.clearSelection);
  const toggleLockSelected = useMeridianStore((s) => s.toggleLockSelected);

  return (
    <InspectorView
      selectedSatellite={selectedSatellite}
      selectedEntity={selectedEntity}
      orbitSampleCount={orbitSampleCount}
      isLocked={lockedTarget !== null}
      onClear={clearSelection}
      onToggleLock={onToggleLock ?? toggleLockSelected}
      onQuickSelect={onQuickSelect}
    />
  );
}
