import {
  QUALITY_PROFILES,
  type QualityOverride,
  type QualityTier,
} from '@meridian/shared';
import {
  useMeridianStore,
  type LayerVisibility,
} from '../store/useMeridianStore';
import {
  FLIGHT_ALTITUDE_PRESETS,
  SATELLITE_GROUP_OPTIONS,
  hasActiveEntityFilters,
  type EntityFilters,
  type SearchMatchItem,
} from '../utils/entityFilters';

export interface LayerToggleMeta {
  key: keyof LayerVisibility;
  label: string;
  dotClass: string;
}

export const LAYER_TOGGLE_ITEMS: readonly LayerToggleMeta[] = [
  { key: 'satellites', label: 'Satellites', dotClass: 'bg-sky-400' },
  { key: 'flights', label: 'Flights', dotClass: 'bg-amber-400' },
  { key: 'ships', label: 'Ships', dotClass: 'bg-emerald-400' },
  { key: 'cables', label: 'Cables', dotClass: 'bg-cyan-400' },
  { key: 'earthquakes', label: 'Earthquakes', dotClass: 'bg-orange-400' },
  { key: 'clouds', label: 'Clouds', dotClass: 'bg-slate-200' },
] as const;

export const QUALITY_OVERRIDE_OPTIONS: ReadonlyArray<{
  value: QualityOverride;
  label: string;
}> = [
  { value: 'auto', label: 'AUTO' },
  { value: 'high', label: 'HIGH' },
  { value: 'medium', label: 'MED' },
  { value: 'low', label: 'LOW' },
] as const;

export interface LayerPanelCounts {
  visibleSatellites: number;
  totalSatellites: number;
  visibleFlights: number;
  totalFlights: number;
  visibleShips: number;
  totalShips: number;
  cables: number;
  earthquakes: number;
}

export interface LayerPanelViewProps {
  layers: LayerVisibility;
  counts: LayerPanelCounts;
  filters: EntityFilters;
  searchMatches: readonly SearchMatchItem[];
  onToggleLayer: (layer: keyof LayerVisibility) => void;
  onSelectSatelliteGroup: (group: string) => void;
  onSetMinFlightAltitudeM: (altM: number) => void;
  onSetSearchQuery: (query: string) => void;
  onResetFilters: () => void;
  onSelectSearchMatch?: (kind: SearchMatchItem['kind'], id: number) => void;
  qualityTier?: QualityTier;
  qualityOverride?: QualityOverride;
  bloomEnabled?: boolean;
  effectiveDprCap?: number;
  autoDegraded?: boolean;
  onSetQualityOverride?: (override: QualityOverride) => void;
}

function formatLayerCount(key: keyof LayerVisibility, counts: LayerPanelCounts, visible: boolean): string {
  if (!visible) return 'OFF';
  switch (key) {
    case 'satellites':
      return counts.visibleSatellites !== counts.totalSatellites
        ? `${counts.visibleSatellites.toLocaleString('en-US')}/${counts.totalSatellites.toLocaleString('en-US')}`
        : counts.totalSatellites.toLocaleString('en-US');
    case 'flights':
      return counts.visibleFlights !== counts.totalFlights
        ? `${counts.visibleFlights.toLocaleString('en-US')}/${counts.totalFlights.toLocaleString('en-US')}`
        : counts.totalFlights.toLocaleString('en-US');
    case 'ships':
      return counts.visibleShips !== counts.totalShips
        ? `${counts.visibleShips.toLocaleString('en-US')}/${counts.totalShips.toLocaleString('en-US')}`
        : counts.totalShips.toLocaleString('en-US');
    case 'cables':
      return counts.cables.toLocaleString('en-US');
    case 'earthquakes':
      return counts.earthquakes.toLocaleString('en-US');
    case 'clouds':
      return 'ON';
  }
}

export function LayerPanelView({
  layers,
  counts,
  filters,
  searchMatches,
  onToggleLayer,
  onSelectSatelliteGroup,
  onSetMinFlightAltitudeM,
  onSetSearchQuery,
  onResetFilters,
  onSelectSearchMatch,
  qualityTier = 'high',
  qualityOverride = 'auto',
  bloomEnabled = QUALITY_PROFILES.high.bloomEnabled,
  effectiveDprCap = QUALITY_PROFILES.high.maxDpr,
  autoDegraded = false,
  onSetQualityOverride,
}: LayerPanelViewProps) {
  const filtersActive = hasActiveEntityFilters(filters);
  const queryTrimmed = filters.searchQuery.trim();

  return (
    <aside
      className="pointer-events-auto fixed left-4 top-20 z-20 max-h-[calc(100vh-9.5rem)] w-72 overflow-y-auto border border-hud-border bg-hud-panel p-3.5 text-xs backdrop-blur-sm"
      aria-label="Layers and Filters"
      data-testid="meridian-layer-panel"
    >
      <div className="flex items-center justify-between border-b border-hud-border/60 pb-2">
        <span className="font-semibold tracking-widest text-hud-accent">LAYERS &amp; FILTERS</span>
        {filtersActive && (
          <button
            type="button"
            onClick={onResetFilters}
            data-testid="filter-reset-btn"
            className="border border-hud-amber/60 bg-hud-amber/10 px-1.5 py-0.5 text-[10px] tracking-wider text-hud-amber transition hover:bg-hud-amber/20"
          >
            RESET
          </button>
        )}
      </div>

      {/* 6 Independent Layer Toggles */}
      <div className="mt-2.5 space-y-1">
        {LAYER_TOGGLE_ITEMS.map((item) => {
          const isVisible = layers[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onToggleLayer(item.key)}
              aria-pressed={isVisible}
              data-testid={`layer-toggle-${item.key}`}
              className={`flex w-full items-center justify-between border px-2 py-1.5 text-left transition ${
                isVisible
                  ? 'border-hud-border/70 bg-slate-900/75 text-slate-100 hover:border-hud-accent'
                  : 'border-hud-border/30 bg-slate-950/40 text-slate-500 hover:border-hud-border/60 hover:text-slate-300'
              }`}
            >
              <span className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${isVisible ? item.dotClass : 'bg-slate-600'}`}
                />
                <span className="uppercase tracking-wider">{item.label}</span>
              </span>
              <span
                className="text-[11px] tabular-nums text-slate-300"
                data-testid={`layer-count-${item.key}`}
              >
                {formatLayerCount(item.key, counts, isVisible)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Entity Search (Callsign / NORAD ID / MMSI) */}
      <div className="mt-3 border-t border-hud-border/40 pt-2.5">
        <label
          htmlFor="meridian-entity-search"
          className="mb-1.5 block text-[10px] tracking-widest text-slate-400"
        >
          SEARCH (CALLSIGN / NORAD / MMSI)
        </label>
        <div className="flex items-center gap-1">
          <input
            id="meridian-entity-search"
            type="text"
            value={filters.searchQuery}
            onChange={(e) => onSetSearchQuery(e.target.value)}
            placeholder="e.g. ISS, 25544, EVA, 987654321"
            data-testid="filter-search-input"
            className="w-full border border-hud-border/60 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-100 placeholder-slate-500 outline-none focus:border-hud-accent"
          />
          {queryTrimmed.length > 0 && (
            <button
              type="button"
              onClick={() => onSetSearchQuery('')}
              aria-label="Clear search query"
              data-testid="filter-search-clear"
              className="border border-hud-border/60 px-1.5 py-1 text-[10px] text-slate-300 hover:border-hud-accent hover:text-hud-accent"
            >
              X
            </button>
          )}
        </div>

        {queryTrimmed.length > 0 && (
          <div
            className="mt-1.5 max-h-28 space-y-1 overflow-y-auto border border-hud-border/40 bg-slate-950/70 p-1"
            data-testid="filter-search-results"
          >
            {searchMatches.length === 0 ? (
              <div className="px-1.5 py-1 text-[11px] text-slate-400">No matching entities.</div>
            ) : (
              searchMatches.map((match) => {
                const tag =
                  match.kind === 'flights' ? 'FLT' : match.kind === 'ships' ? 'SHP' : 'SAT';
                const tagClass =
                  match.kind === 'flights'
                    ? 'text-amber-300'
                    : match.kind === 'ships'
                      ? 'text-emerald-300'
                      : 'text-sky-300';
                return (
                  <button
                    key={`${match.kind}-${match.id}`}
                    type="button"
                    onClick={() => onSelectSearchMatch?.(match.kind, match.id)}
                    data-testid={`search-match-${match.kind}-${match.id}`}
                    className="flex w-full items-center justify-between gap-2 px-1.5 py-1 text-left text-[11px] transition hover:bg-hud-accent/15"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className={`text-[10px] font-semibold ${tagClass}`}>{tag}</span>
                      <span className="truncate text-slate-100">{match.label}</span>
                    </span>
                    <span className="shrink-0 text-[10px] tabular-nums text-slate-400">
                      {match.detail}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Satellite Group Filter */}
      <div className="mt-3 border-t border-hud-border/40 pt-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[10px] tracking-widest text-slate-400">
          <span>SATELLITE GROUP</span>
          <span className="tabular-nums text-sky-300" data-testid="filter-sat-visible-count">
            {counts.visibleSatellites.toLocaleString('en-US')}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {SATELLITE_GROUP_OPTIONS.map((group) => {
            const active = filters.satelliteGroup === group;
            return (
              <button
                key={group}
                type="button"
                onClick={() => onSelectSatelliteGroup(group)}
                aria-pressed={active}
                data-testid={`filter-sat-group-${group}`}
                className={`border px-1.5 py-0.5 text-[10px] tracking-wider transition ${
                  active
                    ? 'border-hud-accent bg-hud-accent/20 font-semibold text-hud-accent'
                    : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-accent/70 hover:text-slate-100'
                }`}
              >
                {group}
              </button>
            );
          })}
        </div>
      </div>

      {/* Flight Minimum Altitude Filter */}
      <div className="mt-3 border-t border-hud-border/40 pt-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[10px] tracking-widest text-slate-400">
          <span>FLIGHT MIN ALTITUDE</span>
          <span className="tabular-nums text-amber-300" data-testid="filter-flight-visible-count">
            {counts.visibleFlights.toLocaleString('en-US')}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {FLIGHT_ALTITUDE_PRESETS.map((preset) => {
            const active = filters.minFlightAltitudeM === preset.meters;
            return (
              <button
                key={preset.meters}
                type="button"
                onClick={() => onSetMinFlightAltitudeM(preset.meters)}
                aria-pressed={active}
                data-testid={`filter-flight-alt-${preset.meters}`}
                className={`border px-1 py-1 text-[10px] tabular-nums transition ${
                  active
                    ? 'border-hud-amber bg-hud-amber/20 font-semibold text-hud-amber'
                    : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-amber/70 hover:text-slate-100'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-400">
          <label htmlFor="meridian-flight-alt-input">CUSTOM (m)</label>
          <input
            id="meridian-flight-alt-input"
            type="number"
            min={0}
            max={20000}
            step={500}
            value={filters.minFlightAltitudeM}
            onChange={(e) => {
              const parsed = Number.parseInt(e.target.value, 10);
              onSetMinFlightAltitudeM(Number.isFinite(parsed) && parsed >= 0 ? parsed : 0);
            }}
            data-testid="filter-flight-alt-input"
            className="w-24 border border-hud-border/60 bg-slate-950/80 px-1.5 py-0.5 text-right text-[11px] tabular-nums text-slate-100 outline-none focus:border-hud-amber"
          />
        </div>
      </div>

      {/* Phase 4: Selective Bloom & Quality Auto-Degradation Controls (AC-17) */}
      <div
        className="mt-3 border-t border-hud-border/40 pt-2.5"
        data-testid="meridian-quality-section"
      >
        <div className="mb-1.5 flex items-center justify-between text-[10px] tracking-widest text-slate-400">
          <span>RENDER QUALITY</span>
          <span
            className={autoDegraded ? 'font-semibold text-hud-amber' : 'text-hud-accent'}
            data-testid="quality-active-tier"
          >
            {autoDegraded ? `AUTO-DEGRADED (${qualityTier.toUpperCase()})` : qualityTier.toUpperCase()}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {QUALITY_OVERRIDE_OPTIONS.map((option) => {
            const active = qualityOverride === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => onSetQualityOverride?.(option.value)}
                aria-pressed={active}
                data-testid={`quality-mode-${option.value}`}
                className={`border px-1 py-1 text-[10px] tracking-wider transition ${
                  active
                    ? 'border-hud-accent bg-hud-accent/20 font-semibold text-hud-accent'
                    : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-accent/70 hover:text-slate-100'
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[10px] tabular-nums text-slate-400">
          <span
            className={bloomEnabled ? 'text-sky-300' : 'text-slate-400'}
            data-testid="quality-bloom-status"
          >
            {bloomEnabled ? 'BLOOM ON' : 'BLOOM OFF'}
          </span>
          <span data-testid="quality-dpr-cap">DPR &lt;= {effectiveDprCap.toFixed(2)}x</span>
        </div>
      </div>
    </aside>
  );
}

export interface LayerPanelProps {
  onSelectSearchMatch?: (kind: SearchMatchItem['kind'], id: number) => void;
}

export function LayerPanel({ onSelectSearchMatch }: LayerPanelProps) {
  const layers = useMeridianStore((s) => s.layers);
  const filters = useMeridianStore((s) => s.filters);
  const searchMatches = useMeridianStore((s) => s.searchMatches);
  const visibleSatellites = useMeridianStore((s) => s.visibleSatelliteCount);
  const totalSatellites = useMeridianStore((s) => s.satelliteCount);
  const visibleFlights = useMeridianStore((s) => s.visibleFlightCount);
  const totalFlights = useMeridianStore((s) => s.flightCount);
  const visibleShips = useMeridianStore((s) => s.visibleShipCount);
  const totalShips = useMeridianStore((s) => s.shipCount);
  const cables = useMeridianStore((s) => s.cableCount);
  const earthquakes = useMeridianStore((s) => s.earthquakeCount);

  const toggleLayer = useMeridianStore((s) => s.toggleLayer);
  const setSatelliteGroupFilter = useMeridianStore((s) => s.setSatelliteGroupFilter);
  const setMinFlightAltitudeM = useMeridianStore((s) => s.setMinFlightAltitudeM);
  const setSearchQuery = useMeridianStore((s) => s.setSearchQuery);
  const resetFilters = useMeridianStore((s) => s.resetFilters);
  const qualityTier = useMeridianStore((s) => s.qualityTier);
  const qualityOverride = useMeridianStore((s) => s.qualityOverride);
  const bloomEnabled = useMeridianStore((s) => s.bloomEnabled);
  const effectiveDprCap = useMeridianStore((s) => s.effectiveDprCap);
  const autoDegraded = useMeridianStore((s) => s.autoDegraded);
  const setQualityOverride = useMeridianStore((s) => s.setQualityOverride);

  return (
    <LayerPanelView
      layers={layers}
      counts={{
        visibleSatellites,
        totalSatellites,
        visibleFlights,
        totalFlights,
        visibleShips,
        totalShips,
        cables,
        earthquakes,
      }}
      filters={filters}
      searchMatches={searchMatches}
      onToggleLayer={toggleLayer}
      onSelectSatelliteGroup={setSatelliteGroupFilter}
      onSetMinFlightAltitudeM={setMinFlightAltitudeM}
      onSetSearchQuery={setSearchQuery}
      onResetFilters={resetFilters}
      onSelectSearchMatch={onSelectSearchMatch}
      qualityTier={qualityTier}
      qualityOverride={qualityOverride}
      bloomEnabled={bloomEnabled}
      effectiveDprCap={effectiveDprCap}
      autoDegraded={autoDegraded}
      onSetQualityOverride={setQualityOverride}
    />
  );
}
