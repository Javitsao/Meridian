import { DEFAULT_RADAR_RADIUS_KM, type RadarQueryResult } from '@meridian/shared';
import { useState, type FormEvent } from 'react';
import { useMeridianStore } from '../store/useMeridianStore';
import type { RadarEntityHit, RadarHitKind } from '../utils/spatialRadar';
import { formatLatLon } from './Inspector';

export interface RadarPresetLocation {
  id: string;
  label: string;
  lat: number;
  lon: number;
}

export const RADAR_PRESETS: readonly RadarPresetLocation[] = [
  { id: 'taipei', label: 'TAIPEI', lat: 25.033, lon: 121.5654 },
  { id: 'tokyo', label: 'TOKYO', lat: 35.6762, lon: 139.6503 },
  { id: 'london', label: 'LONDON', lat: 51.5074, lon: 0.0 },
] as const;

export interface RadarPanelViewProps {
  radarArmed: boolean;
  radarQuery: RadarQueryResult | null;
  satelliteHits: readonly RadarEntityHit[];
  flightHits: readonly RadarEntityHit[];
  shipHits: readonly RadarEntityHit[];
  onToggleArm: () => void;
  onTriggerScan: (lat: number, lon: number, radiusKm?: number) => void;
  onClearScan: () => void;
  onSelectHit?: (kind: RadarHitKind, id: number) => void;
}

export function RadarPanelView({
  radarArmed,
  radarQuery,
  satelliteHits,
  flightHits,
  shipHits,
  onToggleArm,
  onTriggerScan,
  onClearScan,
  onSelectHit,
}: RadarPanelViewProps) {
  const [activeTab, setActiveTab] = useState<'all' | RadarHitKind>('all');
  const [latInput, setLatInput] = useState('25.03');
  const [lonInput, setLonInput] = useState('121.57');

  const handleManualSubmit = (event: FormEvent) => {
    event.preventDefault();
    const lat = Number.parseFloat(latInput);
    const lon = Number.parseFloat(lonInput);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return;
    onTriggerScan(lat, lon, DEFAULT_RADAR_RADIUS_KM);
  };

  const totalHits =
    (radarQuery?.satellites.length ?? 0) +
    (radarQuery?.flights.length ?? 0) +
    (radarQuery?.ships.length ?? 0);

  const visibleHits: RadarEntityHit[] =
    activeTab === 'satellite'
      ? [...satelliteHits]
      : activeTab === 'flights'
        ? [...flightHits]
        : activeTab === 'ships'
          ? [...shipHits]
          : [...flightHits, ...shipHits, ...satelliteHits].sort(
              (a, b) => a.distanceKm - b.distanceKm || a.id - b.id,
            );

  return (
    <section
      className="pointer-events-auto w-72 border border-hud-border bg-hud-panel p-3.5 text-xs backdrop-blur-sm"
      aria-label="Spatial Radar Query"
      data-testid="meridian-radar-panel"
    >
      <div className="flex items-center justify-between border-b border-hud-border/60 pb-2">
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              radarQuery ? 'bg-cyan-400 shadow-[0_0_8px_#22d3ee]' : radarArmed ? 'bg-hud-amber' : 'bg-slate-500'
            }`}
          />
          <span className="font-semibold tracking-widest text-hud-accent">SPATIAL RADAR</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleArm}
            aria-pressed={radarArmed}
            data-testid="radar-arm-btn"
            className={`border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider transition ${
              radarArmed
                ? 'border-hud-amber bg-hud-amber/20 text-hud-amber'
                : 'border-hud-border/60 text-slate-300 hover:border-hud-accent hover:text-hud-accent'
            }`}
          >
            {radarArmed ? 'ARMED' : 'SCAN'}
          </button>
          {radarQuery && (
            <button
              type="button"
              onClick={onClearScan}
              data-testid="radar-clear-btn"
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-alert hover:text-hud-alert"
            >
              CLR
            </button>
          )}
        </div>
      </div>

      {!radarQuery ? (
        <div className="mt-2.5 space-y-2.5">
          <p className="leading-relaxed text-slate-400">
            {radarArmed
              ? 'Click anywhere on the Earth surface to sweep a 500 km geodesic radius.'
              : 'Shift+Click globe or arm SCAN to list flights, ships, and overhead satellites within 500 km.'}
          </p>

          <div className="flex flex-wrap gap-1.5">
            {RADAR_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onTriggerScan(preset.lat, preset.lon, DEFAULT_RADAR_RADIUS_KM)}
                data-testid={`radar-preset-${preset.id}`}
                className="border border-hud-border/70 bg-slate-900/70 px-2 py-1 text-[10px] tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleManualSubmit} className="flex items-center gap-1.5 pt-1">
            <input
              type="text"
              inputMode="decimal"
              aria-label="Radar center latitude"
              value={latInput}
              onChange={(e) => setLatInput(e.target.value)}
              placeholder="LAT"
              data-testid="radar-lat-input"
              className="w-16 border border-hud-border/60 bg-slate-950/80 px-1.5 py-1 text-[11px] text-slate-100 outline-none focus:border-hud-accent"
            />
            <input
              type="text"
              inputMode="decimal"
              aria-label="Radar center longitude"
              value={lonInput}
              onChange={(e) => setLonInput(e.target.value)}
              placeholder="LON"
              data-testid="radar-lon-input"
              className="w-16 border border-hud-border/60 bg-slate-950/80 px-1.5 py-1 text-[11px] text-slate-100 outline-none focus:border-hud-accent"
            />
            <button
              type="submit"
              data-testid="radar-submit-btn"
              className="flex-1 border border-hud-accent/60 bg-hud-accent/15 px-2 py-1 text-[10px] font-semibold tracking-wider text-hud-accent transition hover:bg-hud-accent/25"
            >
              500 KM
            </button>
          </form>
        </div>
      ) : (
        <div className="mt-2.5 space-y-2">
          <div className="flex items-center justify-between text-[11px] tabular-nums">
            <span className="text-slate-200" data-testid="radar-center-coords">
              {formatLatLon(radarQuery.centerLat, radarQuery.centerLon)}
            </span>
            <span className="font-semibold text-cyan-300" data-testid="radar-radius">
              R {Math.round(radarQuery.radiusKm)} km
            </span>
          </div>

          <div className="grid grid-cols-4 gap-1 text-[10px] tabular-nums">
            {(
              [
                { id: 'all', label: `ALL ${totalHits}` },
                { id: 'flights', label: `FLT ${radarQuery.flights.length}` },
                { id: 'ships', label: `SHP ${radarQuery.ships.length}` },
                { id: 'satellite', label: `SAT ${radarQuery.satellites.length}` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                data-testid={`radar-tab-${tab.id}`}
                className={`border px-1 py-0.5 text-center transition ${
                  activeTab === tab.id
                    ? 'border-hud-accent bg-hud-accent/20 text-hud-accent'
                    : 'border-hud-border/50 bg-slate-900/50 text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            className="max-h-40 space-y-1 overflow-y-auto border-t border-hud-border/40 pt-2"
            data-testid="radar-hits-list"
          >
            {visibleHits.length === 0 ? (
              <div className="py-2 text-center text-[11px] text-slate-400">
                No contacts detected within {Math.round(radarQuery.radiusKm)} km.
              </div>
            ) : (
              visibleHits.slice(0, 60).map((hit) => {
                const badgeColor =
                  hit.kind === 'flights'
                    ? 'text-amber-300'
                    : hit.kind === 'ships'
                      ? 'text-emerald-300'
                      : 'text-sky-300';
                const kindTag =
                  hit.kind === 'flights' ? 'FLT' : hit.kind === 'ships' ? 'SHP' : 'SAT';
                return (
                  <button
                    key={`${hit.kind}-${hit.id}`}
                    type="button"
                    onClick={() => onSelectHit?.(hit.kind, hit.id)}
                    data-testid={`radar-hit-${hit.kind}-${hit.id}`}
                    className="flex w-full items-center justify-between gap-2 border border-transparent bg-slate-900/50 px-2 py-1 text-left transition hover:border-hud-accent/60 hover:bg-slate-900/90"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className={`text-[10px] font-semibold ${badgeColor}`}>{kindTag}</span>
                        <span className="truncate text-[11px] text-slate-100">{hit.label}</span>
                      </div>
                    </div>
                    <span className="shrink-0 text-[10px] tabular-nums text-slate-400">
                      {Math.round(hit.distanceKm)} km
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export interface RadarPanelProps {
  onTriggerScan: (lat: number, lon: number, radiusKm?: number) => void;
  onClearScan: () => void;
  onSelectHit?: (kind: RadarHitKind, id: number) => void;
}

export function RadarPanel({ onTriggerScan, onClearScan, onSelectHit }: RadarPanelProps) {
  const radarArmed = useMeridianStore((s) => s.radarArmed);
  const radarQuery = useMeridianStore((s) => s.radarQuery);
  const satelliteHits = useMeridianStore((s) => s.radarSatelliteHits);
  const flightHits = useMeridianStore((s) => s.radarFlightHits);
  const shipHits = useMeridianStore((s) => s.radarShipHits);
  const toggleRadarArmed = useMeridianStore((s) => s.toggleRadarArmed);

  return (
    <RadarPanelView
      radarArmed={radarArmed}
      radarQuery={radarQuery}
      satelliteHits={satelliteHits}
      flightHits={flightHits}
      shipHits={shipHits}
      onToggleArm={toggleRadarArmed}
      onTriggerScan={onTriggerScan}
      onClearScan={onClearScan}
      onSelectHit={onSelectHit}
    />
  );
}
