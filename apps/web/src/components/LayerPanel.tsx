import {
  QUALITY_PROFILES,
  type QualityOverride,
  type QualityTier,
  type ServerMode,
  type SurfaceMapStyle,
} from '@meridian/shared';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { getMessages, type Locale } from '../i18n/translations';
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

export const MAP_STYLE_OPTIONS: readonly SurfaceMapStyle[] = [
  'satellite',
  'hybrid',
  'osm',
  'topo',
  'dark',
  'globe',
] as const;

const INITIAL_SEARCH_VISIBLE = 20;
const SEARCH_PAGE_STEP = 30;
const MAX_CUSTOM_ALTITUDE_M = 20_000;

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
  searchTotalCount?: number;
  unfilteredSearchCount?: number;
  onToggleLayer: (layer: keyof LayerVisibility) => void;
  onSelectSatelliteGroup: (group: string) => void;
  onSetMinFlightAltitudeM: (altM: number) => void;
  onSetSearchQuery: (query: string) => void;
  onResetFilters: () => void;
  onClearFiltersAndShowAll?: () => void;
  onSelectSearchMatch?: (kind: SearchMatchItem['kind'], id: number | string) => void;
  qualityTier?: QualityTier;
  qualityOverride?: QualityOverride;
  bloomEnabled?: boolean;
  effectiveDprCap?: number;
  autoDegraded?: boolean;
  onSetQualityOverride?: (override: QualityOverride) => void;
  dayNightEnabled?: boolean;
  onSetDayNightEnabled?: (enabled: boolean) => void;
  mapStyle?: SurfaceMapStyle;
  activeTileZoom?: number | null;
  onSetMapStyle?: (style: SurfaceMapStyle) => void;
  serverMode?: ServerMode;
  feedSwitching?: boolean;
  onSetFeedMode?: (mode: 'replay' | 'hybrid') => void;
  onCollapse?: () => void;
  locale?: Locale;
}

function formatLayerCount(
  key: keyof LayerVisibility,
  counts: LayerPanelCounts,
  visible: boolean,
  onLabel: string,
  offLabel: string,
): string {
  if (!visible) return offLabel;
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
      return onLabel;
  }
}

function parseClampedAltitude(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, '');
  if (trimmed.length === 0) return 0;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  if (num <= 0) return 0;
  return Math.min(MAX_CUSTOM_ALTITUDE_M, Math.round(num));
}

export function LayerPanelView({
  layers,
  counts,
  filters,
  searchMatches,
  searchTotalCount = searchMatches.length,
  unfilteredSearchCount = searchTotalCount,
  onToggleLayer,
  onSelectSatelliteGroup,
  onSetMinFlightAltitudeM,
  onSetSearchQuery,
  onResetFilters,
  onClearFiltersAndShowAll,
  onSelectSearchMatch,
  qualityTier = 'high',
  qualityOverride = 'auto',
  bloomEnabled = QUALITY_PROFILES.high.bloomEnabled,
  effectiveDprCap = QUALITY_PROFILES.high.maxDpr,
  autoDegraded = false,
  onSetQualityOverride,
  dayNightEnabled = true,
  onSetDayNightEnabled,
  mapStyle = 'satellite',
  activeTileZoom = null,
  onSetMapStyle,
  serverMode = 'replay',
  feedSwitching = false,
  onSetFeedMode,
  onCollapse,
  locale = 'en',
}: LayerPanelViewProps) {
  const messages = getMessages(locale);
  const t = messages.layers;
  const topT = messages.topBar;
  const appT = messages.app;
  const filtersActive = hasActiveEntityFilters(filters);
  const queryTrimmed = filters.searchQuery.trim();
  const activeTierLabel = topT.qualityTiers[qualityTier].toUpperCase();

  // Independent draft string for custom altitude editing so clearing/decimals/scientific notation never corrupt digits
  const [altDraft, setAltDraft] = useState(String(filters.minFlightAltitudeM));
  const [altFocused, setAltFocused] = useState(false);
  const preFocusAltRef = useRef(filters.minFlightAltitudeM);
  useEffect(() => {
    if (!altFocused) {
      setAltDraft(String(filters.minFlightAltitudeM));
    }
  }, [filters.minFlightAltitudeM, altFocused]);

  // Search dropdown open/pagination/keyboard-selection state: collapses on match click/Enter, re-opens on typing/focus
  const [resultsOpen, setResultsOpen] = useState(true);
  const [visibleSearchLimit, setVisibleSearchLimit] = useState(INITIAL_SEARCH_VISIBLE);
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  useEffect(() => {
    setVisibleSearchLimit(INITIAL_SEARCH_VISIBLE);
    setActiveSearchIndex(0);
    if (queryTrimmed.length > 0) {
      setResultsOpen(true);
    }
  }, [queryTrimmed]);

  const handleAltChange = (raw: string) => {
    setAltDraft(raw);
    const parsed = parseClampedAltitude(raw);
    if (parsed !== null) {
      onSetMinFlightAltitudeM(parsed);
    }
  };

  const commitAltDraft = () => {
    setAltFocused(false);
    const parsed = parseClampedAltitude(altDraft);
    const committed = parsed !== null ? parsed : preFocusAltRef.current;
    onSetMinFlightAltitudeM(committed);
    setAltDraft(String(committed));
  };

  const handleAltKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      commitAltDraft();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      commitAltDraft();
      event.currentTarget.blur();
    }
  };

  const displayedMatches = searchMatches.slice(0, visibleSearchLimit);
  const clampedActiveSearchIndex =
    displayedMatches.length > 0
      ? Math.max(0, Math.min(displayedMatches.length - 1, activeSearchIndex))
      : 0;

  const selectSearchMatchItem = (match: SearchMatchItem) => {
    onSelectSearchMatch?.(match.kind, match.id);
    onSetSearchQuery('');
    setResultsOpen(false);
    setActiveSearchIndex(0);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      if (queryTrimmed.length > 0 && displayedMatches.length > 0) {
        event.preventDefault();
        setResultsOpen(true);
        setActiveSearchIndex((prev) => (prev + 1) % displayedMatches.length);
      }
    } else if (event.key === 'ArrowUp') {
      if (queryTrimmed.length > 0 && displayedMatches.length > 0) {
        event.preventDefault();
        setResultsOpen(true);
        setActiveSearchIndex((prev) => (prev - 1 + displayedMatches.length) % displayedMatches.length);
      }
    } else if (event.key === 'Enter') {
      if (resultsOpen && queryTrimmed.length > 0 && displayedMatches.length > 0) {
        event.preventDefault();
        const chosen = displayedMatches[clampedActiveSearchIndex] ?? displayedMatches[0];
        if (chosen) {
          selectSearchMatchItem(chosen);
        }
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      if (filters.searchQuery.length > 0) {
        onSetSearchQuery('');
      } else {
        event.currentTarget.blur();
      }
    }
  };

  const remainingShownPool = Math.max(0, searchMatches.length - displayedMatches.length);
  const totalCountDisplay = Math.max(searchTotalCount, searchMatches.length);
  const anyLayerHidden =
    !layers.satellites || !layers.flights || !layers.ships || !layers.cables || !layers.earthquakes;
  const hasRestrictingFilters =
    filters.satelliteGroup !== 'ALL' || filters.minFlightAltitudeM > 0 || anyLayerHidden;

  return (
    <aside
      id="meridian-layer-panel"
      className="hud-scroll pointer-events-auto max-h-full w-64 shrink-0 overflow-y-auto border border-hud-border bg-hud-panel p-2 text-xs backdrop-blur-sm lg:w-72"
      aria-label={t.ariaLabel}
      data-testid="meridian-layer-panel"
    >
      <div className="flex items-center justify-between border-b border-hud-border/60 pb-1.5">
        <h2 className="text-xs font-semibold tracking-widest text-hud-accent">{t.title}</h2>
        <div className="flex items-center gap-1">
          {filtersActive && (
            <button
              type="button"
              onClick={onResetFilters}
              data-testid="filter-reset-btn"
              className="border border-hud-amber/60 bg-hud-amber/10 px-1.5 py-0.5 text-[10px] tracking-wider text-hud-amber transition hover:bg-hud-amber/20"
            >
              {t.reset}
            </button>
          )}
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              aria-expanded={true}
              aria-controls="meridian-layer-panel"
              aria-label={appT.collapseLeftPanel}
              title={appT.collapseLeftPanel}
              data-testid="collapse-left-panel"
              className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-hud-accent hover:text-hud-accent"
            >
              «
            </button>
          )}
        </div>
      </div>

      {/* 6 Independent Layer Toggles (compact 2-column grid keeps settings above the fold on 720p laptops) */}
      <div className="mt-2 grid grid-cols-2 gap-1">
        {LAYER_TOGGLE_ITEMS.map((item) => {
          const isVisible = layers[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onToggleLayer(item.key)}
              aria-pressed={isVisible}
              title={t.layerTooltips[item.key]}
              data-testid={`layer-toggle-${item.key}`}
              className={`flex min-w-0 items-center justify-between gap-1 border px-1.5 py-1 text-left text-[11px] transition ${
                isVisible
                  ? 'border-hud-border/70 bg-slate-900/75 text-slate-100 hover:border-hud-accent'
                  : 'border-hud-border/30 bg-slate-950/40 text-slate-400 hover:border-hud-border/60 hover:text-slate-200'
              }`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${isVisible ? item.dotClass : 'bg-slate-600'}`}
                />
                <span className="truncate tracking-wide">{t.names[item.key]}</span>
              </span>
              <span
                className="shrink-0 text-[10px] tabular-nums text-slate-300"
                data-testid={`layer-count-${item.key}`}
              >
                {formatLayerCount(item.key, counts, isVisible, t.on, t.off)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Entity Search (Callsign / NORAD ID / MMSI) */}
      <div className="mt-2 border-t border-hud-border/40 pt-1.5">
        <label
          htmlFor="meridian-entity-search"
          className="mb-1 block text-[10px] tracking-widest text-slate-300"
        >
          {t.searchLabel}
        </label>
        <div className="flex items-center gap-1">
          <input
            id="meridian-entity-search"
            type="text"
            role="combobox"
            aria-expanded={queryTrimmed.length > 0 && resultsOpen}
            aria-controls="meridian-search-results-listbox"
            aria-autocomplete="list"
            aria-label={t.searchLabel}
            value={filters.searchQuery}
            onFocus={() => {
              if (queryTrimmed.length > 0) setResultsOpen(true);
            }}
            onChange={(e) => {
              setResultsOpen(true);
              setActiveSearchIndex(0);
              onSetSearchQuery(e.target.value);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder={t.searchPlaceholder}
            data-testid="filter-search-input"
            className="w-full border border-hud-border/60 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-100 placeholder-slate-400 focus:border-hud-accent"
          />
          {queryTrimmed.length > 0 && (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => onSetSearchQuery('')}
              aria-label={t.clearSearchAria}
              title={t.clearSearchAria}
              data-testid="filter-search-clear"
              className="border border-hud-border/60 px-1.5 py-1 text-[10px] text-slate-300 hover:border-hud-accent hover:text-hud-accent"
            >
              ×
            </button>
          )}
        </div>

        {queryTrimmed.length > 0 && resultsOpen && (
          <div
            id="meridian-search-results-listbox"
            role="listbox"
            className="hud-scroll mt-1.5 max-h-36 space-y-1 overflow-y-auto border border-hud-border/40 bg-slate-950/80 p-1"
            data-testid="filter-search-results"
          >
            {searchMatches.length === 0 ? (
              <div
                role="status"
                aria-live="polite"
                className="space-y-1.5 px-1.5 py-1 text-[11px] text-slate-300"
              >
                <div>
                  {hasRestrictingFilters && unfilteredSearchCount > 0
                    ? t.filteredZeroHint(unfilteredSearchCount)
                    : t.noMatches}
                </div>
                {hasRestrictingFilters && unfilteredSearchCount > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      onClearFiltersAndShowAll ? onClearFiltersAndShowAll() : onResetFilters()
                    }
                    data-testid="search-clear-filters-btn"
                    className="border border-hud-amber/70 bg-hud-amber/15 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-hud-amber transition hover:bg-hud-amber/25"
                  >
                    {t.clearFiltersAndShowAll}
                  </button>
                )}
              </div>
            ) : (
              <>
                {displayedMatches.map((match, matchIndex) => {
                  const isActiveMatch = matchIndex === clampedActiveSearchIndex;
                  const tag =
                    match.kind === 'flights'
                      ? topT.fltLabel
                      : match.kind === 'ships'
                        ? topT.shpLabel
                        : match.kind === 'cables'
                          ? topT.cblLabel
                          : match.kind === 'earthquakes'
                            ? topT.eqLabel
                            : topT.satLabel;
                  const tagClass =
                    match.kind === 'flights'
                      ? 'text-amber-300'
                      : match.kind === 'ships'
                        ? 'text-emerald-300'
                        : match.kind === 'cables'
                          ? 'text-cyan-300'
                          : match.kind === 'earthquakes'
                            ? 'text-orange-300'
                            : 'text-sky-300';
                  return (
                    <button
                      key={`${match.kind}-${match.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActiveMatch}
                      onMouseEnter={() => setActiveSearchIndex(matchIndex)}
                      onClick={() => selectSearchMatchItem(match)}
                      data-testid={`search-match-${match.kind}-${match.id}`}
                      className={`flex w-full items-center justify-between gap-2 px-1.5 py-1 text-left text-[11px] transition hover:bg-hud-accent/15 ${
                        isActiveMatch ? 'border-l-2 border-hud-accent bg-hud-accent/15' : ''
                      }`}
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
                })}
                {totalCountDisplay > displayedMatches.length && (
                  <div
                    className="flex items-center justify-between border-t border-hud-border/30 px-1.5 pt-1 text-[10px] text-slate-400"
                    data-testid="search-results-footer"
                  >
                    <span>{t.showingOf(displayedMatches.length, totalCountDisplay)}</span>
                    {remainingShownPool > 0 && (
                      <button
                        type="button"
                        onClick={() => setVisibleSearchLimit((n) => n + SEARCH_PAGE_STEP)}
                        data-testid="search-load-more-btn"
                        className="border border-hud-border/60 px-1.5 py-0.5 text-[10px] text-hud-accent transition hover:border-hud-accent"
                      >
                        {t.showMore(Math.min(SEARCH_PAGE_STEP, remainingShownPool))}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Satellite Group Filter */}
      <div className="mt-2 border-t border-hud-border/40 pt-1.5">
        <div className="mb-1 flex items-center justify-between text-[10px] tracking-widest text-slate-300">
          <h3>{t.satGroupTitle}</h3>
          <span className="tabular-nums text-sky-300" data-testid="filter-sat-visible-count">
            {counts.visibleSatellites.toLocaleString('en-US')}
          </span>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label={t.satGroupAria}>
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
                {t.satGroups[group] ?? group}
              </button>
            );
          })}
        </div>
      </div>

      {/* Flight Minimum Altitude Filter */}
      <div className="mt-2 border-t border-hud-border/40 pt-1.5">
        <div className="mb-1 flex items-center justify-between text-[10px] tracking-widest text-slate-300">
          <h3>{t.flightMinAltTitle}</h3>
          <span className="tabular-nums text-amber-300" data-testid="filter-flight-visible-count">
            {counts.visibleFlights.toLocaleString('en-US')}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1" role="group" aria-label={t.flightMinAltAria}>
          {FLIGHT_ALTITUDE_PRESETS.map((preset) => {
            const active = filters.minFlightAltitudeM === preset.meters;
            const presetLabel = preset.meters === 0 ? t.allPreset : preset.label;
            return (
              <button
                key={preset.meters}
                type="button"
                onClick={() => {
                  onSetMinFlightAltitudeM(preset.meters);
                  setAltDraft(String(preset.meters));
                }}
                aria-pressed={active}
                data-testid={`filter-flight-alt-${preset.meters}`}
                className={`border px-1 py-0.5 text-[10px] tabular-nums transition ${
                  active
                    ? 'border-hud-amber bg-hud-amber/20 font-semibold text-hud-amber'
                    : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-amber/70 hover:text-slate-100'
                }`}
              >
                {presetLabel}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-300">
          <label htmlFor="meridian-flight-alt-input">{t.customAltLabel}</label>
          <input
            id="meridian-flight-alt-input"
            type="text"
            inputMode="decimal"
            role="spinbutton"
            aria-label={t.customAltAria}
            aria-valuemin={0}
            aria-valuemax={MAX_CUSTOM_ALTITUDE_M}
            aria-valuenow={filters.minFlightAltitudeM}
            value={altDraft}
            onFocus={() => {
              preFocusAltRef.current = filters.minFlightAltitudeM;
              setAltFocused(true);
            }}
            onChange={(e) => handleAltChange(e.target.value)}
            onBlur={commitAltDraft}
            onKeyDown={handleAltKeyDown}
            data-testid="filter-flight-alt-input"
            className="w-24 border border-hud-border/60 bg-slate-950/80 px-1.5 py-0.5 text-right text-[11px] tabular-nums text-slate-100 focus:border-hud-amber"
          />
        </div>
      </div>

      {/* Phase 4: Selective Bloom & Quality Auto-Degradation Controls (AC-17) */}
      <div
        className="mt-2 border-t border-hud-border/40 pt-1.5"
        data-testid="meridian-quality-section"
      >
        <div className="mb-1 flex items-center justify-between text-[10px] tracking-widest text-slate-300">
          <h3>{t.renderQualityTitle}</h3>
          <span
            className={autoDegraded ? 'font-semibold text-hud-amber' : 'text-hud-accent'}
            data-testid="quality-active-tier"
          >
            {autoDegraded ? t.autoDegraded(activeTierLabel) : activeTierLabel}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1" role="group" aria-label={t.renderQualityTitle}>
          {QUALITY_OVERRIDE_OPTIONS.map((option) => {
            const active = qualityOverride === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => onSetQualityOverride?.(option.value)}
                aria-pressed={active}
                data-testid={`quality-mode-${option.value}`}
                className={`border px-1 py-0.5 text-[10px] tracking-wider transition ${
                  active
                    ? 'border-hud-accent bg-hud-accent/20 font-semibold text-hud-accent'
                    : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-accent/70 hover:text-slate-100'
                }`}
              >
                {t.qualityModes[option.value]}
              </button>
            );
          })}
        </div>
        <div className="mt-1 flex items-center justify-between text-[10px] tabular-nums text-slate-300">
          <span
            className={bloomEnabled ? 'text-sky-300' : 'text-slate-400'}
            title={t.tooltips.bloom}
            data-testid="quality-bloom-status"
          >
            {bloomEnabled ? t.bloomOn : t.bloomOff}
          </span>
          <span title={t.tooltips.dpr} data-testid="quality-dpr-cap">
            {t.dprCap(effectiveDprCap.toFixed(2))}
          </span>
        </div>
      </div>

      {/* Earth Day/Night Terminator vs Full Daylight Toggle */}
      <div
        className="mt-2 border-t border-hud-border/40 pt-1.5"
        data-testid="meridian-lighting-section"
      >
        <h3 className="mb-1 text-[10px] tracking-widest text-slate-300" title={t.tooltips.lighting}>
          {t.lightingTitle}
        </h3>
        <div className="grid grid-cols-2 gap-1" role="group" aria-label={t.lightingTitle}>
          <button
            type="button"
            onClick={() => onSetDayNightEnabled?.(true)}
            aria-pressed={dayNightEnabled}
            title={t.tooltips.lighting}
            data-testid="lighting-mode-daynight"
            className={`border px-1.5 py-1 text-[10px] tracking-wider transition ${
              dayNightEnabled
                ? 'border-hud-accent bg-hud-accent/20 font-semibold text-hud-accent'
                : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-accent/70 hover:text-slate-100'
            }`}
          >
            {t.lightingDayNight}
          </button>
          <button
            type="button"
            onClick={() => onSetDayNightEnabled?.(false)}
            aria-pressed={!dayNightEnabled}
            title={t.tooltips.lighting}
            data-testid="lighting-mode-daylight"
            className={`border px-1.5 py-1 text-[10px] tracking-wider transition ${
              !dayNightEnabled
                ? 'border-hud-amber bg-hud-amber/20 font-semibold text-hud-amber'
                : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-amber/70 hover:text-slate-100'
            }`}
          >
            {t.lightingDaylight}
          </button>
        </div>
      </div>

      {/* Switchable HD Surface Basemap Selector (Satellite / Hybrid / Streets / Topo / Dark / Offline) */}
      <div
        className="mt-2 border-t border-hud-border/40 pt-1.5"
        data-testid="meridian-basemap-section"
      >
        <div className="mb-1 flex items-center justify-between text-[10px] tracking-widest text-slate-300">
          <h3>{t.surfaceMapTitle}</h3>
          {activeTileZoom !== null && mapStyle !== 'globe' && (
            <span
              className="tabular-nums font-semibold text-emerald-300"
              data-testid="map-zoom-badge"
            >
              {t.mapZoomBadge(activeTileZoom)}
            </span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1" role="group" aria-label={t.surfaceMapTitle}>
          {MAP_STYLE_OPTIONS.map((style) => {
            const active = mapStyle === style;
            return (
              <button
                key={style}
                type="button"
                onClick={() => onSetMapStyle?.(style)}
                aria-pressed={active}
                title={t.mapStyleTooltips[style]}
                data-testid={`map-style-${style}`}
                className={`truncate border px-1 py-1 text-[10px] tracking-wide transition ${
                  active
                    ? style === 'globe'
                      ? 'border-hud-amber bg-hud-amber/20 font-semibold text-hud-amber'
                      : 'border-hud-accent bg-hud-accent/20 font-semibold text-hud-accent'
                    : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-accent/70 hover:text-slate-100'
                }`}
              >
                {t.mapStyles[style]}
              </button>
            );
          })}
        </div>
        <div className="mt-1 text-[9.5px] leading-snug text-slate-400" data-testid="map-style-hint">
          {mapStyle === 'globe' ? t.mapOfflineHint : t.mapZoomIdleHint}
        </div>
      </div>

      {/* Telemetry Data Source Switcher (Offline Replay vs Live Public Feeds) */}
      <div
        className="mt-2 border-t border-hud-border/40 pt-1.5"
        data-testid="meridian-feed-section"
      >
        <div className="mb-1 flex items-center justify-between text-[10px] tracking-widest text-slate-300">
          <h3 title={t.tooltips.feed}>{t.dataFeedTitle}</h3>
          {feedSwitching && (
            <span className="text-hud-amber" data-testid="feed-switching-badge">
              {t.dataFeedSwitching}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1" role="group" aria-label={t.dataFeedTitle}>
          <button
            type="button"
            disabled={feedSwitching}
            onClick={() => onSetFeedMode?.('replay')}
            aria-pressed={serverMode === 'replay'}
            title={t.tooltips.feed}
            data-testid="feed-mode-replay"
            className={`border px-1.5 py-1 text-[10px] tracking-wider transition disabled:opacity-60 ${
              serverMode === 'replay'
                ? 'border-hud-amber bg-hud-amber/20 font-semibold text-hud-amber'
                : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-hud-amber/70 hover:text-slate-100'
            }`}
          >
            {t.dataFeedReplay}
          </button>
          <button
            type="button"
            disabled={feedSwitching}
            onClick={() => onSetFeedMode?.('hybrid')}
            aria-pressed={serverMode !== 'replay'}
            title={t.tooltips.feed}
            data-testid="feed-mode-live"
            className={`border px-1.5 py-1 text-[10px] tracking-wider transition disabled:opacity-60 ${
              serverMode !== 'replay'
                ? 'border-emerald-400 bg-emerald-500/20 font-semibold text-emerald-300'
                : 'border-hud-border/50 bg-slate-900/60 text-slate-300 hover:border-emerald-400/70 hover:text-emerald-200'
            }`}
          >
            {t.dataFeedLive}
          </button>
        </div>
        <div className="mt-1 text-[10px] leading-snug text-slate-400" data-testid="feed-mode-hint">
          {serverMode === 'replay' ? t.dataFeedReplayHint : t.dataFeedLiveHint}
        </div>
      </div>
    </aside>
  );
}

export interface LayerPanelProps {
  onSelectSearchMatch?: (kind: SearchMatchItem['kind'], id: number | string) => void;
  onSetFeedMode?: (mode: 'replay' | 'hybrid') => void;
  onCollapse?: () => void;
}

export function LayerPanel({
  onSelectSearchMatch,
  onSetFeedMode,
  onCollapse,
}: LayerPanelProps) {
  const layers = useMeridianStore((s) => s.layers);
  const filters = useMeridianStore((s) => s.filters);
  const searchMatches = useMeridianStore((s) => s.searchMatches);
  const searchTotalCount = useMeridianStore((s) => s.searchTotalCount);
  const unfilteredSearchCount = useMeridianStore((s) => s.unfilteredSearchCount);
  const visibleSatellites = useMeridianStore((s) => s.visibleSatelliteCount);
  const totalSatellites = useMeridianStore((s) => s.satelliteCount);
  const visibleFlights = useMeridianStore((s) => s.visibleFlightCount);
  const totalFlights = useMeridianStore((s) => s.flightCount);
  const visibleShips = useMeridianStore((s) => s.visibleShipCount);
  const totalShips = useMeridianStore((s) => s.shipCount);
  const cables = useMeridianStore((s) => s.cableCount);
  const earthquakes = useMeridianStore((s) => s.earthquakeCount);

  const toggleLayer = useMeridianStore((s) => s.toggleLayer);
  const setLayerVisible = useMeridianStore((s) => s.setLayerVisible);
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
  const dayNightEnabled = useMeridianStore((s) => s.dayNightEnabled);
  const setDayNightEnabled = useMeridianStore((s) => s.setDayNightEnabled);
  const mapStyle = useMeridianStore((s) => s.mapStyle);
  const activeTileZoom = useMeridianStore((s) => s.activeTileZoom);
  const setMapStyle = useMeridianStore((s) => s.setMapStyle);
  const serverMode = useMeridianStore((s) => s.serverMode);
  const feedSwitching = useMeridianStore((s) => s.feedSwitching);
  const locale = useMeridianStore((s) => s.locale);

  const handleClearFiltersAndShowAll = () => {
    setLayerVisible('satellites', true);
    setLayerVisible('flights', true);
    setLayerVisible('ships', true);
    setLayerVisible('cables', true);
    setLayerVisible('earthquakes', true);
    setSatelliteGroupFilter('ALL');
    setMinFlightAltitudeM(0);
  };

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
      searchTotalCount={searchTotalCount}
      unfilteredSearchCount={unfilteredSearchCount}
      onToggleLayer={toggleLayer}
      onSelectSatelliteGroup={setSatelliteGroupFilter}
      onSetMinFlightAltitudeM={setMinFlightAltitudeM}
      onSetSearchQuery={setSearchQuery}
      onResetFilters={resetFilters}
      onClearFiltersAndShowAll={handleClearFiltersAndShowAll}
      onSelectSearchMatch={onSelectSearchMatch}
      qualityTier={qualityTier}
      qualityOverride={qualityOverride}
      bloomEnabled={bloomEnabled}
      effectiveDprCap={effectiveDprCap}
      autoDegraded={autoDegraded}
      onSetQualityOverride={setQualityOverride}
      dayNightEnabled={dayNightEnabled}
      onSetDayNightEnabled={setDayNightEnabled}
      mapStyle={mapStyle}
      activeTileZoom={activeTileZoom}
      onSetMapStyle={setMapStyle}
      serverMode={serverMode}
      feedSwitching={feedSwitching}
      onSetFeedMode={onSetFeedMode}
      onCollapse={onCollapse}
      locale={locale}
    />
  );
}
