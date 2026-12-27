import { DEFAULT_RADAR_RADIUS_KM, type RadarQueryResult } from '@meridian/shared';
import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { getMessages, type Locale } from '../i18n/translations';
import { useMeridianStore } from '../store/useMeridianStore';
import type { RadarEntityHit, RadarHitKind } from '../utils/spatialRadar';
import { formatLatLon } from './Inspector';

export interface RadarPresetLocation {
  id: 'taipei' | 'tokyo' | 'london';
  label: string;
  lat: number;
  lon: number;
}

export const RADAR_PRESETS: readonly RadarPresetLocation[] = [
  { id: 'taipei', label: 'TAIPEI', lat: 25.033, lon: 121.5654 },
  { id: 'tokyo', label: 'TOKYO', lat: 35.6762, lon: 139.6503 },
  { id: 'london', label: 'LONDON', lat: 51.5074, lon: 0.0 },
] as const;

export const RADAR_RADIUS_PRESETS = [100, 250, 500, 1000] as const;
const INITIAL_HITS_VISIBLE = 30;
const HITS_PAGE_STEP = 50;

export interface RadarPanelViewProps {
  radarArmed: boolean;
  radarQuery: RadarQueryResult | null;
  radarRadiusKm?: number;
  radarRespectFilters?: boolean;
  radarFeedback?: string | null;
  satelliteHits: readonly RadarEntityHit[];
  flightHits: readonly RadarEntityHit[];
  shipHits: readonly RadarEntityHit[];
  onToggleArm: () => void;
  onToggleScope?: () => void;
  onSetRadiusKm?: (radiusKm: number) => void;
  onTriggerScan: (lat: number, lon: number, radiusKm?: number) => void;
  onClearScan: () => void;
  onSelectHit?: (kind: RadarHitKind, id: number) => void;
  locale?: Locale;
}

export function RadarPanelView({
  radarArmed,
  radarQuery,
  radarRadiusKm = DEFAULT_RADAR_RADIUS_KM,
  radarRespectFilters = true,
  radarFeedback = null,
  satelliteHits,
  flightHits,
  shipHits,
  onToggleArm,
  onToggleScope,
  onSetRadiusKm,
  onTriggerScan,
  onClearScan,
  onSelectHit,
  locale = 'en',
}: RadarPanelViewProps) {
  const t = getMessages(locale).radar;
  const [activeTab, setActiveTab] = useState<'all' | RadarHitKind>('all');
  const [latInput, setLatInput] = useState('25.03');
  const [lonInput, setLonInput] = useState('121.57');
  const [coordError, setCoordError] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_HITS_VISIBLE);

  const activeRadius = radarQuery?.radiusKm ?? radarRadiusKm;

  useEffect(() => {
    setVisibleLimit(INITIAL_HITS_VISIBLE);
  }, [activeTab, radarQuery?.centerLat, radarQuery?.centerLon, radarQuery?.radiusKm]);

  // Sync manual coordinate inputs and clear prior validation errors whenever a scan updates externally
  const scanCenterLat = radarQuery?.centerLat;
  const scanCenterLon = radarQuery?.centerLon;
  useEffect(() => {
    if (scanCenterLat === undefined || scanCenterLon === undefined) return;
    setLatInput(scanCenterLat.toFixed(2));
    setLonInput(scanCenterLon.toFixed(2));
    setCoordError(null);
  }, [scanCenterLat, scanCenterLon]);

  const handleLatChange = (raw: string) => {
    setCoordError(null);
    // Support pasting comma-separated "lat, lon" directly into the LAT field
    if (raw.includes(',')) {
      const parts = raw.split(',');
      if (parts.length === 2) {
        setLatInput(parts[0]!.trim());
        setLonInput(parts[1]!.trim());
        return;
      }
    }
    setLatInput(raw);
  };

  const handleManualSubmit = (event: FormEvent) => {
    event.preventDefault();
    const latTrim = latInput.trim();
    const lonTrim = lonInput.trim();
    const lat = Number(latTrim);
    const lon = Number(lonTrim);
    if (
      latTrim.length === 0 ||
      lonTrim.length === 0 ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      setCoordError(t.invalidCoordsError);
      return;
    }
    setCoordError(null);
    onTriggerScan(lat, lon, radarRadiusKm);
  };

  const handleCoordKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.currentTarget.blur();
    }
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

  const displayedHits = visibleHits.slice(0, visibleLimit);
  const remainingHits = Math.max(0, visibleHits.length - displayedHits.length);

  return (
    <section
      className="pointer-events-auto w-full border border-hud-border bg-hud-panel p-3 text-xs backdrop-blur-sm"
      aria-label={t.ariaLabel}
      data-testid="meridian-radar-panel"
    >
      <div className="flex items-center justify-between border-b border-hud-border/60 pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              radarQuery ? 'bg-cyan-400 shadow-[0_0_8px_#22d3ee]' : radarArmed ? 'bg-hud-amber' : 'bg-slate-500'
            }`}
          />
          <h2 className="truncate text-xs font-semibold tracking-widest text-hud-accent">
            {t.title}
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onToggleScope && (
            <button
              type="button"
              onClick={onToggleScope}
              aria-pressed={radarRespectFilters}
              title={t.scopeTooltip}
              data-testid="radar-scope-btn"
              className={`border px-1.5 py-0.5 text-[9px] font-semibold tracking-wider transition ${
                radarRespectFilters
                  ? 'border-hud-accent/60 bg-hud-accent/10 text-hud-accent'
                  : 'border-hud-border/60 bg-slate-900/60 text-slate-300 hover:border-hud-accent'
              }`}
            >
              {radarRespectFilters ? t.scopeFiltered : t.scopeAll}
            </button>
          )}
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
            {radarArmed ? t.armed : t.scan}
          </button>
          {radarQuery && (
            <button
              type="button"
              onClick={onClearScan}
              data-testid="radar-clear-btn"
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-alert hover:text-hud-alert"
            >
              {t.clear}
            </button>
          )}
        </div>
      </div>

      {/* Persistent presets, radius pills & manual coordinates so analysts can re-scan without clearing first */}
      <div className="mt-2 space-y-1.5">
        {!radarQuery && (
          <p className="leading-relaxed text-slate-300">
            {radarArmed ? t.armedHelp : t.idleHelp}
          </p>
        )}

        {radarFeedback === 'missed_earth' && (
          <div
            role="status"
            data-testid="radar-feedback"
            className="border border-hud-amber/60 bg-hud-amber/10 px-2 py-1 text-[10px] text-hud-amber"
          >
            {t.missedEarthHint}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap gap-1">
            {RADAR_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setCoordError(null);
                  setLatInput(preset.lat.toFixed(2));
                  setLonInput(preset.lon.toFixed(2));
                  onTriggerScan(preset.lat, preset.lon, radarRadiusKm);
                }}
                data-testid={`radar-preset-${preset.id}`}
                className="border border-hud-border/70 bg-slate-900/70 px-1.5 py-0.5 text-[10px] tracking-wider text-slate-200 transition hover:border-hud-accent hover:text-hud-accent"
              >
                {t.presets[preset.id]}
              </button>
            ))}
          </div>

          {onSetRadiusKm && (
            <div className="flex items-center gap-0.5" role="group" aria-label={t.radiusAria}>
              {RADAR_RADIUS_PRESETS.map((r) => {
                const active = Math.round(activeRadius) === r;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => onSetRadiusKm(r)}
                    aria-pressed={active}
                    data-testid={`radar-radius-${r}`}
                    className={`border px-1 py-0.5 text-[10px] tabular-nums transition ${
                      active
                        ? 'border-cyan-400 bg-cyan-500/20 font-semibold text-cyan-300'
                        : 'border-hud-border/40 bg-slate-900/50 text-slate-300 hover:text-slate-100'
                    }`}
                  >
                    {r}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <form onSubmit={handleManualSubmit} className="flex items-center gap-1">
          <input
            type="text"
            inputMode="decimal"
            aria-label={t.latAria}
            aria-invalid={coordError !== null}
            value={latInput}
            onChange={(e) => handleLatChange(e.target.value)}
            onKeyDown={handleCoordKeyDown}
            placeholder={t.latPlaceholder}
            data-testid="radar-lat-input"
            className={`w-16 border bg-slate-950/80 px-1.5 py-0.5 text-[11px] text-slate-100 placeholder-slate-400 focus:border-hud-accent ${
              coordError ? 'border-hud-alert' : 'border-hud-border/60'
            }`}
          />
          <input
            type="text"
            inputMode="decimal"
            aria-label={t.lonAria}
            aria-invalid={coordError !== null}
            value={lonInput}
            onChange={(e) => {
              setCoordError(null);
              setLonInput(e.target.value);
            }}
            onKeyDown={handleCoordKeyDown}
            placeholder={t.lonPlaceholder}
            data-testid="radar-lon-input"
            className={`w-16 border bg-slate-950/80 px-1.5 py-0.5 text-[11px] text-slate-100 placeholder-slate-400 focus:border-hud-accent ${
              coordError ? 'border-hud-alert' : 'border-hud-border/60'
            }`}
          />
          <button
            type="submit"
            title={t.submitTooltip}
            data-testid="radar-submit-btn"
            className="flex-1 border border-hud-accent/60 bg-hud-accent/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-hud-accent transition hover:bg-hud-accent/25"
          >
            {t.radiusButton(radarRadiusKm)}
          </button>
        </form>

        {coordError && (
          <div
            role="alert"
            data-testid="radar-error"
            className="text-[10px] text-hud-alert"
          >
            {coordError}
          </div>
        )}
      </div>

      {radarQuery && (
        <div className="mt-2 space-y-1.5 border-t border-hud-border/40 pt-2">
          <div className="flex items-center justify-between text-[11px] tabular-nums">
            <span className="text-slate-200" data-testid="radar-center-coords">
              {formatLatLon(radarQuery.centerLat, radarQuery.centerLon, 2)}
            </span>
            <span className="font-semibold text-cyan-300" data-testid="radar-radius">
              R {Math.round(radarQuery.radiusKm)} km
            </span>
          </div>

          <div className="grid grid-cols-4 gap-1 text-[10px] tabular-nums">
            {(
              [
                { id: 'all', label: `${t.tabAll} ${totalHits}` },
                { id: 'flights', label: `${t.tabFlt} ${radarQuery.flights.length}` },
                { id: 'ships', label: `${t.tabShp} ${radarQuery.ships.length}` },
                { id: 'satellite', label: `${t.tabSat} ${radarQuery.satellites.length}` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-pressed={activeTab === tab.id}
                data-testid={`radar-tab-${tab.id}`}
                className={`border px-1 py-0.5 text-center transition ${
                  activeTab === tab.id
                    ? 'border-hud-accent bg-hud-accent/20 text-hud-accent'
                    : 'border-hud-border/50 bg-slate-900/50 text-slate-300 hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            className="hud-scroll max-h-40 space-y-1 overflow-y-auto border-t border-hud-border/40 pt-1.5"
            data-testid="radar-hits-list"
          >
            {visibleHits.length === 0 ? (
              <div className="py-2 text-center text-[11px] text-slate-300">
                {t.noContactsByKind(activeTab, Math.round(radarQuery.radiusKm))}
              </div>
            ) : (
              <>
                {displayedHits.map((hit) => {
                  const badgeColor =
                    hit.kind === 'flights'
                      ? 'text-amber-300'
                      : hit.kind === 'ships'
                        ? 'text-emerald-300'
                        : 'text-sky-300';
                  const kindTag =
                    hit.kind === 'flights'
                      ? t.tabFlt
                      : hit.kind === 'ships'
                        ? t.tabShp
                        : t.tabSat;
                  const bearingLabel =
                    hit.bearingDeg !== undefined
                      ? `${String(Math.round(hit.bearingDeg) % 360).padStart(3, '0')}°`
                      : null;
                  return (
                    <button
                      key={`${hit.kind}-${hit.id}`}
                      type="button"
                      onClick={() => onSelectHit?.(hit.kind, hit.id)}
                      data-testid={`radar-hit-${hit.kind}-${hit.id}`}
                      className="flex w-full items-center justify-between gap-1.5 border border-transparent bg-slate-900/50 px-1.5 py-1 text-left transition hover:border-hud-accent/60 hover:bg-slate-900/90"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className={`text-[10px] font-semibold ${badgeColor}`}>{kindTag}</span>
                          <span className="truncate text-[11px] text-slate-100">{hit.label}</span>
                        </div>
                      </div>
                      <span className="shrink-0 text-[10px] tabular-nums text-slate-300">
                        {bearingLabel ? `${bearingLabel} · ` : ''}
                        {Math.round(hit.distanceKm)} km
                      </span>
                    </button>
                  );
                })}
                {visibleHits.length > displayedHits.length && (
                  <div
                    className="flex items-center justify-between border-t border-hud-border/30 px-1 pt-1 text-[10px] text-slate-400"
                    data-testid="radar-hits-footer"
                  >
                    <span>{t.showingOf(displayedHits.length, visibleHits.length)}</span>
                    {remainingHits > 0 && (
                      <button
                        type="button"
                        onClick={() => setVisibleLimit((n) => n + HITS_PAGE_STEP)}
                        data-testid="radar-load-more"
                        className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-hud-accent transition hover:border-hud-accent"
                      >
                        {t.loadMore(Math.min(HITS_PAGE_STEP, remainingHits))}
                      </button>
                    )}
                  </div>
                )}
              </>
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
  const radarRadiusKm = useMeridianStore((s) => s.radarRadiusKm);
  const radarRespectFilters = useMeridianStore((s) => s.radarRespectFilters);
  const radarFeedback = useMeridianStore((s) => s.radarFeedback);
  const satelliteHits = useMeridianStore((s) => s.radarSatelliteHits);
  const flightHits = useMeridianStore((s) => s.radarFlightHits);
  const shipHits = useMeridianStore((s) => s.radarShipHits);
  const toggleRadarArmed = useMeridianStore((s) => s.toggleRadarArmed);
  const toggleRadarRespectFilters = useMeridianStore((s) => s.toggleRadarRespectFilters);
  const setRadarRadiusKm = useMeridianStore((s) => s.setRadarRadiusKm);
  const locale = useMeridianStore((s) => s.locale);

  return (
    <RadarPanelView
      radarArmed={radarArmed}
      radarQuery={radarQuery}
      radarRadiusKm={radarRadiusKm}
      radarRespectFilters={radarRespectFilters}
      radarFeedback={radarFeedback}
      satelliteHits={satelliteHits}
      flightHits={flightHits}
      shipHits={shipHits}
      onToggleArm={toggleRadarArmed}
      onToggleScope={toggleRadarRespectFilters}
      onSetRadiusKm={setRadarRadiusKm}
      onTriggerScan={onTriggerScan}
      onClearScan={onClearScan}
      onSelectHit={onSelectHit}
      locale={locale}
    />
  );
}
