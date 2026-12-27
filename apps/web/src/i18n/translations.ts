import {
  lookupAirlineByIcao,
  type OrbitalRegime,
  type QualityOverride,
  type QualityTier,
  type SurfaceMapStyle,
} from '@meridian/shared';
import type { ConnectionStatus, LayerVisibility, TleSourceStatus } from '../store/useMeridianStore';

export type Locale = 'en' | 'zh-TW' | 'zh-CN' | 'ja';

export interface LocaleOption {
  code: Locale;
  shortLabel: string;
  nativeLabel: string;
}

export const SUPPORTED_LOCALES: readonly LocaleOption[] = [
  { code: 'en', shortLabel: 'EN', nativeLabel: 'English' },
  { code: 'zh-TW', shortLabel: '繁中', nativeLabel: '繁體中文' },
  { code: 'zh-CN', shortLabel: '简中', nativeLabel: '简体中文' },
  { code: 'ja', shortLabel: '日本語', nativeLabel: '日本語' },
] as const;

export const LOCALE_STORAGE_KEY = 'meridian.locale';
const VALID_LOCALE_CODES = new Set<string>(SUPPORTED_LOCALES.map((item) => item.code));

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === 'string' && VALID_LOCALE_CODES.has(value);
}

export function loadSavedLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = window.localStorage?.getItem(LOCALE_STORAGE_KEY);
    if (isSupportedLocale(saved)) return saved;
  } catch {
    // Ignore storage restriction errors in sandboxed/private browsers
  }
  return 'en';
}

export function persistLocale(locale: Locale): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage restriction errors
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

const COUNTRY_NAME_TO_ISO2: Readonly<Record<string, string>> = {
  TAIWAN: 'TW',
  'CHINESE TAIPEI': 'TW',
  JAPAN: 'JP',
  SINGAPORE: 'SG',
  'UNITED STATES': 'US',
  'UNITED STATES OF AMERICA': 'US',
  USA: 'US',
  CHINA: 'CN',
  "PEOPLE'S REPUBLIC OF CHINA": 'CN',
  'UNITED KINGDOM': 'GB',
  UK: 'GB',
  'GREAT BRITAIN': 'GB',
  'SOUTH KOREA': 'KR',
  'REPUBLIC OF KOREA': 'KR',
  'KOREA, REPUBLIC OF': 'KR',
  'KOREA (SOUTH)': 'KR',
  'NORTH KOREA': 'KP',
  'HONG KONG': 'HK',
  MACAU: 'MO',
  MACAO: 'MO',
  'THE NETHERLANDS': 'NL',
  TURKEY: 'TR',
  TURKIYE: 'TR',
  'TÜRKIYE': 'TR',
  UAE: 'AE',
  RUSSIA: 'RU',
  'RUSSIAN FEDERATION': 'RU',
  'VIET NAM': 'VN',
  'THE BAHAMAS': 'BS',
  'ANTIGUA & BARBUDA': 'AG',
  'REPUBLIC OF MOLDOVA': 'MD',
  'ST KITTS AND NEVIS': 'KN',
  'ST. KITTS AND NEVIS': 'KN',
  'ST. KITTS & NEVIS': 'KN',
  'ST KITTS & NEVIS': 'KN',
  'ST VINCENT AND THE GRENADINES': 'VC',
  'ST. VINCENT & GRENADINES': 'VC',
  'ST. VINCENT AND THE GRENADINES': 'VC',
  'ST. LUCIA': 'LC',
  'ST LUCIA': 'LC',
  'SÃO TOMÉ & PRÍNCIPE': 'ST',
  'SAO TOME & PRINCIPE': 'ST',
  'SAO TOME AND PRINCIPE': 'ST',
  'SÃO TOMÉ AND PRÍNCIPE': 'ST',
  'MYANMAR (BURMA)': 'MM',
  BURMA: 'MM',
  'CZECH REPUBLIC': 'CZ',
  'BRUNEI DARUSSALAM': 'BN',
  CURACAO: 'CW',
  'CURAÇAO': 'CW',
  'US VIRGIN ISLANDS': 'VI',
  'U.S. VIRGIN ISLANDS': 'VI',
  'CONGO - KINSHASA': 'CD',
  'CONGO - BRAZZAVILLE': 'CG',
  'IVORY COAST': 'CI',
  "CÔTE D'IVOIRE": 'CI',
  'COTE DIVOIRE': 'CI',
  'CAPE VERDE': 'CV',
  'CABO VERDE': 'CV',
  ESWATINI: 'SZ',
  SWAZILAND: 'SZ',
  'NORTH MACEDONIA': 'MK',
  MACEDONIA: 'MK',
  MICRONESIA: 'FM',
  'FEDERATED STATES OF MICRONESIA': 'FM',
  'PALESTINIAN TERRITORIES': 'PS',
  PALESTINE: 'PS',
  'TIMOR-LESTE': 'TL',
  'EAST TIMOR': 'TL',
  'TRINIDAD & TOBAGO': 'TT',
  'BOSNIA & HERZEGOVINA': 'BA',
  'TURKS & CAICOS ISLANDS': 'TC',
  'FALKLAND ISLANDS': 'FK',
  'WALLIS & FUTUNA': 'WF',
  'ST. PIERRE & MIQUELON': 'PM',
  'ST. HELENA': 'SH',
  'SINT MAARTEN': 'SX',
  'CARIBBEAN NETHERLANDS': 'BQ',
  VATICAN: 'VA',
  'VATICAN CITY': 'VA',
  'HONG KONG SAR CHINA': 'HK',
  'MACAO SAR CHINA': 'MO',
};

let cachedEnglishRegionLookup: Map<string, string> | null = null;

function normalizeCountryLookupKey(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*&\s*/g, ' AND ')
    .replace(/\bST\.\s*/g, 'SAINT ')
    .replace(/\bST\s+/g, 'SAINT ')
    .replace(/\s+/g, ' ');
}

function getEnglishRegionLookup(): Map<string, string> {
  if (cachedEnglishRegionLookup) return cachedEnglishRegionLookup;
  const map = new Map<string, string>();
  for (const [name, iso2] of Object.entries(COUNTRY_NAME_TO_ISO2)) {
    map.set(name, iso2);
    map.set(normalizeCountryLookupKey(name), iso2);
  }
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const enNames = new Intl.DisplayNames(['en'], { type: 'region' });
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      for (let i = 0; i < 26; i++) {
        for (let j = 0; j < 26; j++) {
          const code = `${letters[i]}${letters[j]}`;
          const name = enNames.of(code);
          if (!name || name === code || name === 'Unknown Region') continue;
          const upper = name.toUpperCase();
          if (!map.has(upper)) map.set(upper, code);
          const norm = normalizeCountryLookupKey(name);
          if (!map.has(norm)) map.set(norm, code);
          // Also index parenthetical short form, e.g. "Myanmar (Burma)" -> "MYANMAR"
          const noParen = norm.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
          if (noParen && !map.has(noParen)) map.set(noParen, code);
        }
      }
    }
  } catch {
    // Retain explicit alias map if Intl.DisplayNames is unavailable
  }
  cachedEnglishRegionLookup = map;
  return map;
}

const CATEGORY_TRANSLATIONS: Record<Locale, Readonly<Record<string, string>>> = {
  en: {},
  'zh-TW': {
    AIRCRAFT: '航空器',
    COMMERCIAL: '民航客機',
    HEAVY: '重型機',
    LIGHT: '輕型機',
    CARGO: '貨運',
    VESSEL: '船隻',
    'CONTAINER SHIP': '貨櫃輪',
    'BULK CARRIER': '散裝貨輪',
    TANKER: '油輪',
    'TANKER VESSEL': '油輪',
    'CARGO SHIP': '貨輪',
    PASSENGER: '客輪',
    'PASSENGER SHIP': '客輪',
    FISHING: '漁船',
    TUG: '拖船',
    TOWING: '拖曳船',
    'LAW ENFORCEMENT': '海巡 / 執法船',
    PILOT: '引水船',
    SAILING: '帆船',
    'PLEASURE CRAFT': '遊艇',
    'HIGH SPEED CRAFT': '高速客輪',
    HSC: '高速客輪',
    DREDGING: '疏浚船',
    DIVING: '潛水作業船',
    'SEARCH & RESCUE': '搜救船',
    SAR: '搜救船',
    'ANTI-POLLUTION': '防污船',
    MEDICAL: '醫療船',
    'PORT TENDER': '港務交通船',
    WIG: '地效翼船',
    'SPECIAL CRAFT': '特種作業船',
    OTHER: '其他船隻',
    MILITARY: '軍用',
  },
  'zh-CN': {
    AIRCRAFT: '航空器',
    COMMERCIAL: '民航客机',
    HEAVY: '重型机',
    LIGHT: '轻型机',
    CARGO: '货运',
    VESSEL: '船只',
    'CONTAINER SHIP': '集装箱船',
    'BULK CARRIER': '散货船',
    TANKER: '油轮',
    'TANKER VESSEL': '油轮',
    'CARGO SHIP': '货轮',
    PASSENGER: '客轮',
    'PASSENGER SHIP': '客轮',
    FISHING: '渔船',
    TUG: '拖船',
    TOWING: '拖曳船',
    'LAW ENFORCEMENT': '海警 / 执法船',
    PILOT: '引航船',
    SAILING: '帆船',
    'PLEASURE CRAFT': '游艇',
    'HIGH SPEED CRAFT': '高速客轮',
    HSC: '高速客轮',
    DREDGING: '疏浚船',
    DIVING: '潜水作业船',
    'SEARCH & RESCUE': '搜救船',
    SAR: '搜救船',
    'ANTI-POLLUTION': '防污船',
    MEDICAL: '医疗船',
    'PORT TENDER': '港务交通船',
    WIG: '地效翼船',
    'SPECIAL CRAFT': '特种作业船',
    OTHER: '其他船只',
    MILITARY: '军用',
  },
  ja: {
    AIRCRAFT: '航空機',
    COMMERCIAL: '民間航空機',
    HEAVY: '大型機',
    LIGHT: '小型機',
    CARGO: '貨物',
    VESSEL: '船舶',
    'CONTAINER SHIP': 'コンテナ船',
    'BULK CARRIER': 'ばら積み船',
    TANKER: 'タンカー',
    'TANKER VESSEL': 'タンカー',
    'CARGO SHIP': '貨物船',
    PASSENGER: '旅客船',
    'PASSENGER SHIP': '旅客船',
    FISHING: '漁船',
    TUG: 'タグボート',
    TOWING: '曳船',
    'LAW ENFORCEMENT': '巡視船 / 警備艇',
    PILOT: '水先案内船',
    SAILING: 'ヨット / 帆船',
    'PLEASURE CRAFT': 'プレジャーボート',
    'HIGH SPEED CRAFT': '高速船',
    HSC: '高速船',
    DREDGING: '浚渫船',
    DIVING: '潜水作業船',
    'SEARCH & RESCUE': '捜索救助船',
    SAR: '捜索救助船',
    'ANTI-POLLUTION': '防除船',
    MEDICAL: '医療船',
    'PORT TENDER': '港務艇',
    WIG: '表面効果翼船',
    'SPECIAL CRAFT': '特殊作業船',
    OTHER: 'その他船舶',
    MILITARY: '軍用',
  },
};

const LAYER_CATEGORY_OVERRIDES: Record<
  Locale,
  Partial<Record<'flights' | 'ships', Readonly<Record<string, string>>>>
> = {
  en: {},
  'zh-TW': {
    flights: { CARGO: '貨機', MILITARY: '軍機', OTHER: '其他航空器' },
    ships: { CARGO: '貨輪', MILITARY: '軍艦', OTHER: '其他船隻' },
  },
  'zh-CN': {
    flights: { CARGO: '货机', MILITARY: '军机', OTHER: '其他航空器' },
    ships: { CARGO: '货轮', MILITARY: '军舰', OTHER: '其他船只' },
  },
  ja: {
    flights: { CARGO: '貨物機', MILITARY: '軍用機', OTHER: 'その他航空機' },
    ships: { CARGO: '貨物船', MILITARY: '軍艦', OTHER: 'その他船舶' },
  },
};

const REGIME_TRANSLATIONS: Record<Locale, Record<OrbitalRegime, string>> = {
  en: { LEO: 'LEO', MEO: 'MEO', GEO: 'GEO', HEO: 'HEO' },
  'zh-TW': { LEO: '低軌道 LEO', MEO: '中軌道 MEO', GEO: '同步軌道 GEO', HEO: '高橢圓 HEO' },
  'zh-CN': { LEO: '低轨道 LEO', MEO: '中轨道 MEO', GEO: '同步轨道 GEO', HEO: '高椭圆 HEO' },
  ja: { LEO: '低軌道 LEO', MEO: '中軌道 MEO', GEO: '静止軌道 GEO', HEO: '高楕円 HEO' },
};

const EXTRA_SAT_GROUP_TRANSLATIONS: Record<Locale, Readonly<Record<string, string>>> = {
  en: { ACTIVE: 'ACTIVE', ONEWEB: 'ONEWEB', IRIDIUM: 'IRIDIUM' },
  'zh-TW': { ACTIVE: '現役衛星', ONEWEB: 'ONEWEB', IRIDIUM: '銥衛星' },
  'zh-CN': { ACTIVE: '现役卫星', ONEWEB: 'ONEWEB', IRIDIUM: '铱星' },
  ja: { ACTIVE: '運用中', ONEWEB: 'ONEWEB', IRIDIUM: 'イリジウム' },
};

export function translateCategory(
  locale: Locale,
  raw: string | undefined,
  fallback: string,
  layer?: 'flights' | 'ships',
): string {
  if (!raw || raw.trim().length === 0) return fallback;
  if (locale === 'en') return raw;
  const key = raw.trim().toUpperCase();
  if (layer) {
    const layerOverride = LAYER_CATEGORY_OVERRIDES[locale][layer]?.[key];
    if (layerOverride) return layerOverride;
  }
  return CATEGORY_TRANSLATIONS[locale][key] ?? raw;
}

export function translateCountry(locale: Locale, raw: string | undefined, fallback: string): string {
  if (!raw || raw.trim().length === 0) return fallback;
  const trimmed = raw.trim();
  const upper = trimmed.toUpperCase();
  const lookup = getEnglishRegionLookup();
  const iso2 =
    lookup.get(upper) ??
    lookup.get(normalizeCountryLookupKey(trimmed)) ??
    (/^[A-Z]{2}$/.test(upper) ? upper : undefined);
  if (!iso2) return trimmed;
  if (locale === 'en' && trimmed.length > 2) return trimmed;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const display = new Intl.DisplayNames([locale], { type: 'region' });
      const localized = display.of(iso2);
      if (localized && localized !== iso2) return localized;
    }
  } catch {
    // Fallback to raw country name
  }
  return trimmed;
}

export function translateRegime(locale: Locale, regime: OrbitalRegime): string {
  return REGIME_TRANSLATIONS[locale][regime] ?? regime;
}

export function translateSatGroup(locale: Locale, group: string): string {
  const upper = group.trim().toUpperCase();
  return (
    TRANSLATIONS[locale].layers.satGroups[upper] ??
    EXTRA_SAT_GROUP_TRANSLATIONS[locale][upper] ??
    group
  );
}

const COMMERCIAL_SUFFIX_LABELS: Record<Locale, string> = {
  en: 'Commercial',
  'zh-TW': '民航',
  'zh-CN': '民航',
  ja: '民間',
};

export function localizeEntityDisplayName(locale: Locale, raw: string): string {
  if (locale === 'en' || !raw) return raw;
  return raw.replace(/\bCommercial\b/g, COMMERCIAL_SUFFIX_LABELS[locale]);
}

export function translateAirline(
  locale: Locale,
  airlineIcao: string | undefined,
  rawAirline: string | undefined,
): string | null {
  const ref = lookupAirlineByIcao(airlineIcao);
  if (ref) {
    if (locale === 'zh-TW') return ref.zhTW;
    if (locale === 'zh-CN') return ref.zhCN;
    if (locale === 'ja') return ref.ja;
    return ref.en;
  }
  const trimmed = rawAirline?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

export interface TranslationDictionary {
  app: {
    documentTitle: string;
    webglInitFailed: string;
    webglFallbackError: string;
    canvasAria: string;
    expandLeftPanel: string;
    expandRightPanel: string;
    collapseLeftPanel: string;
    collapseRightPanel: string;
    toggleHudShort: string;
    toggleHudTooltip: string;
    controlsHint: string;
    closeAria: string;
    helpToggleAria: string;
    helpTitle: string;
    helpItems: readonly string[];
  };
  topBar: {
    subtitle: string;
    simPaused: string;
    simLive: string;
    simHistory: string;
    simPrefix: string;
    satLabel: string;
    fltLabel: string;
    shpLabel: string;
    cblLabel: string;
    eqLabel: string;
    fpsLabel: string;
    gfxLabel: string;
    tleLabel: string;
    linkLabel: string;
    languageAria: string;
    tzToggleAria: string;
    tzSourceIp: string;
    tzSourceSystem: string;
    tzAutoTooltip: (ianaTz: string, sourceLabel: string, location: string | null) => string;
    tzUtcTooltip: (detectedIanaTz: string) => string;
    tleSources: Record<TleSourceStatus, string>;
    linkStatuses: Record<ConnectionStatus, string>;
    qualityTiers: Record<QualityTier, string>;
    tooltips: {
      simMode: string;
      utcClock: string;
      sat: string;
      flt: string;
      shp: string;
      fps: string;
      gfx: string;
      gfxAutoDegraded: string;
      tle: string;
      link: string;
      language: string;
    };
  };
  layers: {
    ariaLabel: string;
    title: string;
    reset: string;
    on: string;
    off: string;
    names: Record<keyof LayerVisibility, string>;
    layerTooltips: Record<keyof LayerVisibility, string>;
    searchLabel: string;
    searchPlaceholder: string;
    clearSearchAria: string;
    noMatches: string;
    filteredZeroHint: (unfilteredCount: number) => string;
    clearFiltersAndShowAll: string;
    showingOf: (shown: number, total: number) => string;
    showMore: (remaining: number) => string;
    satGroupTitle: string;
    satGroupAria: string;
    satGroups: Record<string, string>;
    flightMinAltTitle: string;
    flightMinAltAria: string;
    allPreset: string;
    customAltLabel: string;
    customAltAria: string;
    renderQualityTitle: string;
    autoDegraded: (tierLabel: string) => string;
    qualityModes: Record<QualityOverride, string>;
    bloomOn: string;
    bloomOff: string;
    dprCap: (dpr: string) => string;
    lightingTitle: string;
    lightingDayNight: string;
    lightingDaylight: string;
    surfaceMapTitle: string;
    mapStyles: Record<SurfaceMapStyle, string>;
    mapStyleTooltips: Record<SurfaceMapStyle, string>;
    mapZoomBadge: (z: number) => string;
    mapZoomIdleHint: string;
    mapOfflineHint: string;
    dataFeedTitle: string;
    dataFeedReplay: string;
    dataFeedLive: string;
    dataFeedSwitching: string;
    dataFeedReplayHint: string;
    dataFeedLiveHint: string;
    tooltips: {
      bloom: string;
      dpr: string;
      lighting: string;
      feed: string;
    };
  };
  inspector: {
    ariaLabel: string;
    titleStandby: string;
    standbyBadge: string;
    standbyHelp: string;
    quickAcquire: string;
    quickTargets: Record<25544 | 48274 | 20580, { label: string; tooltip: string }>;
    lock: string;
    unlock: string;
    focus: string;
    copy: string;
    copied: string;
    radarHere: string;
    camLocked: string;
    clearAria: string;
    hiddenByLayerBanner: string;
    hiddenByFilterBanner: string;
    restoreVisibility: string;
    flightTitle: string;
    vesselTitle: string;
    satelliteTitle: string;
    earthquakeTitle: string;
    cableTitle: string;
    callsign: string;
    vessel: string;
    name: string;
    icao24Id: string;
    mmsi: string;
    noradId: string;
    category: string;
    regimeGroup: string;
    altitude: string;
    surfaceZero: string;
    speed: string;
    velocity: string;
    inclination: string;
    period: string;
    heading: string;
    origin: string;
    coordinates: string;
    quakeCoordsLabel: string;
    cableCoordsLabel: string;
    subSatCoords: string;
    orbitTrack: string;
    orbitSamples: (count: number) => string;
    computing: string;
    updatedSecondsAgo: (seconds: number) => string;
    updatedMinutesAgo: (minutes: number) => string;
    updatedHoursAgo: (hours: number) => string;
    updatedJustNow: string;
    defaultAircraft: string;
    defaultVessel: string;
    notAvailable: string;
    altitudeScaleTitle: string;
    machGroundSpeedTooltip: string;
    altitudeProfileLabel: string;
    profileMinMaxLabel: string;
    profileDeltaLabel: string;
    profileAvgSpeedLabel: string;
    profileSpanLabel: string;
    profileSpeedOverlay: string;
    profileSpeedOverlayTooltip: string;
    profileCollectingHint: string;
    profileHoverHint: string;
    profilePeakBadge: string;
    profileNowLabel: string;
    orbitScaleTitle: string;
    altRefTaipei101: string;
    altRefYushan: string;
    altRefEverest: string;
    altRefCruiseBand: string;
    altRefStratosphere: string;
    climbLabel: string;
    descentLabel: string;
    levelFlightLabel: string;
    trackSummary: (points: number, distKm: number) => string;
    projectedFlightCourse: string;
    projectedShipCourse: string;
    vesselMooredLabel: string;
    squawkLabel: string;
    aircraftTypeLabel: string;
    airlineLabel: string;
    registrationLabel: string;
    routeLabel: string;
    scheduleEstimatedBadge: string;
    scheduleLiveBadge: string;
    scheduleEstimatedTooltip: string;
    scheduleLiveTooltip: string;
    departureLabel: string;
    arrivalLabel: string;
    timeEstimatedPrefix: string;
    timeActualPrefix: string;
    timeScheduledPrefix: string;
    remainingEtaLabel: string;
    routeProgressSummary: (flownKm: number, remainingKm: number, pct: number) => string;
    delayMinutesLabel: (min: number) => string;
    earlyMinutesLabel: (min: number) => string;
    onTimeLabel: string;
    flightStatuses: Record<'scheduled' | 'en-route' | 'landed' | 'cancelled' | 'diverted', string>;
    destinationLabel: string;
    dimensionsLabel: string;
    draughtLabel: string;
    navStatusLabel: string;
    quakeLocationLabel: string;
    quakeMagnitudeLabel: string;
    quakeDepthLabel: string;
    quakeTimeLabel: string;
    quakeTimeWithTzLabel: (tzLabel: string) => string;
    quakeDepthScaleTitle: string;
    depthShallow: string;
    depthIntermediate: string;
    depthDeep: string;
    crustLabel: string;
    quakeSeverity: Record<'minor' | 'light' | 'moderate' | 'strong' | 'major' | 'great', string>;
    cableNameLabel: string;
    cableLengthLabel: string;
    cableRfsLabel: string;
    cableStatusActive: string;
    cableStatusPlanned: string;
    cableOwnersLabel: string;
    cableSuppliersLabel: string;
    cableLandingPointsLabel: (count: number) => string;
    cableSegmentsLabel: string;
    cableOfflineHint: string;
    tooltips: {
      norad: string;
      mmsi: string;
      icao24: string;
      speed: string;
      regime: string;
      lock: string;
      lockDisabledHidden: string;
      focus: string;
      copy: string;
      radarHere: string;
    };
  };
  radar: {
    ariaLabel: string;
    title: string;
    scan: string;
    armed: string;
    clear: string;
    scopeFiltered: string;
    scopeAll: string;
    scopeTooltip: string;
    radiusAria: string;
    armedHelp: string;
    idleHelp: string;
    missedEarthHint: string;
    invalidCoordsError: string;
    presets: Record<'taipei' | 'tokyo' | 'london', string>;
    latAria: string;
    lonAria: string;
    latPlaceholder: string;
    lonPlaceholder: string;
    radiusButton: (radiusKm: number) => string;
    submitTooltip: string;
    tabAll: string;
    tabFlt: string;
    tabShp: string;
    tabSat: string;
    showingOf: (shown: number, total: number) => string;
    loadMore: (remaining: number) => string;
    noContacts: (radiusKm: number) => string;
    noContactsByKind: (kind: 'all' | 'flights' | 'ships' | 'satellite', radiusKm: number) => string;
  };
  time: {
    toolbarAria: string;
    speedGroupAria: string;
    pause: string;
    resume: string;
    live: string;
    history: string;
    historyTitle: string;
    historyUtcLabel: string;
    historyTimeWithTzLabel: (tzLabel: string) => string;
    historyGo: string;
    historyLoading: string;
    historyQuickLabel: string;
    historyHualienPreset: string;
    historyRecordedTitle: string;
    historyNoArchiveHint: string;
    historyFramesSummary: (flightFrames: number, shipFrames: number) => string;
    historyCoveragePhysics: string;
    historyCoverageQuakes: (count: number) => string;
    historyCoverageFlights: (available: boolean, count: number, driftSec: number | null) => string;
    historyCoverageShips: (available: boolean, count: number, driftSec: number | null) => string;
    historyInvalidTime: string;
    historyRangeError: string;
    synced: string;
    hourUnit: string;
    minuteUnit: string;
    secondUnit: string;
  };
}

export const TRANSLATIONS: Record<Locale, TranslationDictionary> = {
  en: {
    app: {
      documentTitle: 'MERIDIAN // Global 3D Telemetry',
      webglInitFailed: 'WEBGL INITIALIZATION FAILED',
      webglFallbackError: 'WebGL2 renderer could not be initialized on this device.',
      canvasAria:
        'Interactive 3D Earth telemetry globe. Drag to rotate, scroll to zoom, or focus and use arrow keys to rotate and plus or minus to zoom.',
      expandLeftPanel: 'LAYERS',
      expandRightPanel: 'INTEL',
      collapseLeftPanel: 'Collapse Layers & Filters panel',
      collapseRightPanel: 'Collapse Inspector & Radar panels',
      toggleHudShort: 'HUD',
      toggleHudTooltip: 'Toggle sidebars (shortcut: H)',
      controlsHint: 'Drag: Rotate · Scroll: Zoom · Click: Inspect · Shift+Click: Radar · / Search · H HUD · Esc Clear',
      closeAria: 'Close dialog',
      helpToggleAria: 'Toggle controls & keyboard shortcuts guide',
      helpTitle: 'CONTROLS & SHORTCUTS',
      helpItems: [
        'Drag globe: 1:1 surface-tracked orbit rotation (Arrows when focused)',
        'Scroll wheel: Zoom in / out to HD satellite imagery (+ / - when canvas focused)',
        'Click target: Inspect telemetry, 3D tracks, altitude/depth scales & cable details',
        'L / Esc: Lock-On camera tracking / Step-wise unlock & clear',
        'Shift+Click or R: Run geodesic Spatial Radar sweep',
        '/ (Slash) · Space · H: Focus Search · Pause/Resume · Toggle HUD',
      ],
    },
    topBar: {
      subtitle: 'GLOBAL 3D TELEMETRY',
      simPaused: 'PAUSED',
      simLive: 'LIVE',
      simHistory: 'HISTORY',
      simPrefix: 'SIM',
      satLabel: 'SAT',
      fltLabel: 'FLT',
      shpLabel: 'SHP',
      cblLabel: 'CBL',
      eqLabel: 'EQ',
      fpsLabel: 'FPS',
      gfxLabel: 'GFX',
      tleLabel: 'TLE',
      linkLabel: 'LINK',
      languageAria: 'Select display language',
      tzToggleAria: 'Toggle automatic IP/local timezone and UTC',
      tzSourceIp: 'IP geolocation',
      tzSourceSystem: 'browser timezone',
      tzAutoTooltip: (ianaTz, sourceLabel, location) =>
        `Auto timezone: ${ianaTz}${location ? ` (${location})` : ''} via ${sourceLabel} — click to switch to UTC`,
      tzUtcTooltip: (detectedIanaTz) =>
        `Strict UTC mode — click to switch back to auto timezone (${detectedIanaTz})`,
      tleSources: {
        loading: 'loading',
        bundled: 'bundled',
        cache: 'cache',
        fallback: 'fallback',
        live: 'live',
      },
      linkStatuses: {
        live: 'live',
        replay: 'replay',
        connecting: 'connecting',
        offline: 'offline',
      },
      qualityTiers: {
        high: 'high',
        medium: 'medium',
        low: 'low',
      },
      tooltips: {
        simMode: 'Simulation clock state (LIVE synced to UTC, SIM accelerated, or PAUSED)',
        utcClock: 'Current simulation UTC timestamp driving solar terminator & SGP4 orbits',
        sat: 'Active orbital satellites tracked via SGP4 (visible / total when filtered)',
        flt: 'Active commercial aircraft tracked via ADS-B (visible / total when filtered)',
        shp: 'Active maritime vessels tracked via AIS (visible / total when filtered)',
        fps: 'Current WebGL rendering frame rate (frames per second)',
        gfx: 'Active WebGL graphics quality tier (Bloom & pixel ratio cap)',
        gfxAutoDegraded: 'Graphics quality auto-degraded after sustained < 40 FPS to maintain smoothness',
        tle: 'Two-Line Element orbital catalog origin (live CelesTrak, cache, or offline fallback)',
        link: 'Telemetry WebSocket backend connection & stream mode (live or offline replay)',
        language: 'Switch HUD display language',
      },
    },
    layers: {
      ariaLabel: 'Layers and Filters',
      title: 'LAYERS & FILTERS',
      reset: 'RESET',
      on: 'ON',
      off: 'OFF',
      names: {
        satellites: 'Satellites',
        flights: 'Flights',
        ships: 'Ships',
        cables: 'Cables',
        earthquakes: 'Earthquakes',
        clouds: 'Clouds',
      },
      layerTooltips: {
        satellites: 'Toggle real-time SGP4 orbital satellites layer',
        flights: 'Toggle commercial aviation ADS-B flights layer',
        ships: 'Toggle maritime AIS vessels layer',
        cables: 'Toggle TeleGeography global submarine fiber-optic cables layer',
        earthquakes: 'Toggle USGS global seismic earthquake ripples layer',
        clouds: 'Toggle animated global cloud cover sphere',
      },
      searchLabel: 'SEARCH (TARGET / CABLE / QUAKE)',
      searchPlaceholder: 'ISS, EVA, 987654321, FASTER, Hualien',
      clearSearchAria: 'Clear search query',
      noMatches: 'No matching entities.',
      filteredZeroHint: (n) =>
        `0 matches under active filters/layers (${n.toLocaleString('en-US')} ${n === 1 ? 'exists' : 'exist'} overall).`,
      clearFiltersAndShowAll: 'CLEAR FILTERS & SHOW ALL',
      showingOf: (shown, total) =>
        `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`,
      showMore: (remaining) => `SHOW MORE (+${remaining})`,
      satGroupTitle: 'SATELLITE GROUP',
      satGroupAria: 'Satellite constellation group filter',
      satGroups: {
        ALL: 'ALL',
        STARLINK: 'STARLINK',
        STATIONS: 'STATIONS',
        'EARTH-OBS': 'EARTH-OBS',
        GPS: 'GPS',
        GALILEO: 'GALILEO',
        GEO: 'GEO',
      },
      flightMinAltTitle: 'FLIGHT MIN ALTITUDE',
      flightMinAltAria: 'Flight minimum altitude presets',
      allPreset: 'ALL',
      customAltLabel: 'CUSTOM (m)',
      customAltAria: 'Custom minimum flight altitude in meters (0 to 20000)',
      renderQualityTitle: 'RENDER QUALITY',
      autoDegraded: (tier) => `AUTO-DEGRADED (${tier.toUpperCase()})`,
      qualityModes: {
        auto: 'AUTO',
        high: 'HIGH',
        medium: 'MED',
        low: 'LOW',
      },
      bloomOn: 'BLOOM ON',
      bloomOff: 'BLOOM OFF',
      dprCap: (dpr) => `DPR <= ${dpr}x`,
      lightingTitle: 'EARTH LIGHTING',
      lightingDayNight: 'DAY / NIGHT',
      lightingDaylight: 'FULL DAYLIGHT',
      surfaceMapTitle: 'SURFACE BASEMAP',
      mapStyles: {
        satellite: 'SAT HD',
        hybrid: 'SAT+LBL',
        osm: 'STREETS',
        topo: 'TOPO',
        dark: 'DARK TAC',
        globe: 'OFFLINE',
      },
      mapStyleTooltips: {
        satellite: 'ESRI World Imagery HD satellite tiles (z4–z16 on close zoom)',
        hybrid: 'ESRI HD Satellite imagery with crisp country, city & place labels',
        osm: 'OpenStreetMap crisp vector-rendered street & landmark map (z3–z16)',
        topo: 'ESRI World Topographic relief map with terrain shading & roads (z3–z16)',
        dark: 'ESRI Dark Tactical basemap with subtle street & city labels (z3–z15)',
        globe: 'Offline local 3D NASA / procedural globe only (zero external tile fetches)',
      },
      mapZoomBadge: (z) => `HD Z${z}`,
      mapZoomIdleHint: 'Zoom in to auto-stream HD tiles (up to Z16), or pick Streets / Topo / Dark',
      mapOfflineHint: 'Local 3D globe only (zero external map tiles)',
      dataFeedTitle: 'TELEMETRY FEED',
      dataFeedReplay: 'OFFLINE DEMO',
      dataFeedLive: 'LIVE FEEDS',
      dataFeedSwitching: 'SWITCHING...',
      dataFeedReplayHint: 'Offline demo fixtures (no internet required)',
      dataFeedLiveHint: 'Live CelesTrak, OpenSky, Open Waters AIS & USGS + history recorder',
      tooltips: {
        bloom: 'Selective GPU glow pass highlighting night city lights, orbits, and radar',
        dpr: 'Device Pixel Ratio ceiling controlling internal WebGL rendering resolution',
        lighting: 'Switch between real-time solar shadow + city lights vs uniform full daylight',
        feed: 'Switch between deterministic offline replay demo data and live public telemetry feeds',
      },
    },
    inspector: {
      ariaLabel: 'Target Inspector',
      titleStandby: 'INSPECTOR',
      standbyBadge: 'STANDBY',
      standbyHelp:
        'Click any satellite, flight, ship, earthquake ripple, or submarine cable on the globe to inspect telemetry, trajectories, altitude/depth scales, or Lock-On tracking.',
      quickAcquire: 'QUICK ACQUIRE',
      quickTargets: {
        25544: { label: 'ISS (25544)', tooltip: 'International Space Station (NORAD 25544)' },
        48274: { label: 'CSS (48274)', tooltip: 'Tiangong / China Space Station (NORAD 48274)' },
        20580: { label: 'HST (20580)', tooltip: 'Hubble Space Telescope (NORAD 20580)' },
      },
      lock: 'LOCK',
      unlock: 'UNLOCK',
      focus: 'FOCUS',
      copy: 'COPY',
      copied: 'COPIED',
      radarHere: 'RADAR',
      camLocked: 'CAM LOCKED',
      clearAria: 'Clear target selection',
      hiddenByLayerBanner: 'Target hidden — layer is turned OFF. Camera lock released.',
      hiddenByFilterBanner: 'Target hidden by active filter. Camera lock released.',
      restoreVisibility: 'SHOW TARGET',
      flightTitle: 'FLIGHT TELEMETRY',
      vesselTitle: 'VESSEL TELEMETRY',
      satelliteTitle: 'SATELLITE TELEMETRY',
      earthquakeTitle: 'SEISMIC EVENT',
      cableTitle: 'SUBMARINE CABLE',
      callsign: 'CALLSIGN',
      vessel: 'VESSEL',
      name: 'NAME',
      icao24Id: 'ICAO24 / ID',
      mmsi: 'MMSI',
      noradId: 'NORAD ID',
      category: 'CATEGORY',
      regimeGroup: 'REGIME / GROUP',
      altitude: 'ALTITUDE',
      surfaceZero: 'SURFACE (0 m)',
      speed: 'SPEED',
      velocity: 'VELOCITY',
      inclination: 'INCLINATION',
      period: 'ORBIT PERIOD',
      heading: 'HEADING',
      origin: 'ORIGIN',
      coordinates: 'COORDINATES',
      quakeCoordsLabel: 'EPICENTER COORDS',
      cableCoordsLabel: 'CABLE REF COORDS',
      subSatCoords: 'SUB-SATELLITE COORDS',
      orbitTrack: 'ORBIT TRACK',
      orbitSamples: (count) => `+90 MIN (${count} PTS)`,
      computing: 'COMPUTING...',
      updatedSecondsAgo: (s) => `FIX ${s}s AGO`,
      updatedMinutesAgo: (m) => `FIX ${m}m AGO`,
      updatedHoursAgo: (h) => `FIX ${h}h AGO`,
      updatedJustNow: 'FIX JUST NOW',
      defaultAircraft: 'Aircraft',
      defaultVessel: 'Vessel',
      notAvailable: 'N/A',
      altitudeScaleTitle: 'ALTITUDE REFERENCE SCALE',
      machGroundSpeedTooltip: 'Estimated from ADS-B ground speed (GS); jet-stream tailwinds or headwinds affect true airspeed Mach',
      altitudeProfileLabel: 'TRACK ALTITUDE & SPEED PROFILE',
      profileMinMaxLabel: 'MIN / MAX',
      profileDeltaLabel: 'Δ ALT',
      profileAvgSpeedLabel: 'AVG GS',
      profileSpanLabel: 'SPAN',
      profileSpeedOverlay: 'GS',
      profileSpeedOverlayTooltip: 'Toggle dashed Ground Speed (GS, knots) overlay curve',
      profileCollectingHint: 'Live tracking — showing projected trend until more fixes arrive',
      profileHoverHint: 'Hover chart to inspect waypoint',
      profilePeakBadge: 'MAX',
      profileNowLabel: 'NOW',
      orbitScaleTitle: 'ORBITAL ALTITUDE SCALE',
      altRefTaipei101: 'Taipei 101',
      altRefYushan: 'Yushan Peak',
      altRefEverest: 'Mt. Everest',
      altRefCruiseBand: 'Commercial Cruise Band (10–12 km)',
      altRefStratosphere: 'Stratosphere',
      climbLabel: 'CLIMB',
      descentLabel: 'DESC',
      levelFlightLabel: 'LEVEL CRUISE',
      trackSummary: (pts, km) => `TRACK: ${pts} PTS · ${km.toLocaleString('en-US')} km`,
      projectedFlightCourse: '+15 MIN PROJECTED',
      projectedShipCourse: '+45 MIN PROJECTED',
      vesselMooredLabel: 'MOORED / ANCHORED',
      squawkLabel: 'SQUAWK',
      aircraftTypeLabel: 'AIRCRAFT MODEL',
      airlineLabel: 'AIRLINE / OPERATOR',
      registrationLabel: 'REGISTRATION',
      routeLabel: 'FLIGHT ROUTE',
      scheduleEstimatedBadge: 'EST. KINEMATICS',
      scheduleLiveBadge: 'LIVE SCHEDULE',
      scheduleEstimatedTooltip:
        'Estimated from airport great-circle distance and live ADS-B ground speed (set AIRLABS_API_KEY for official FIDS times)',
      scheduleLiveTooltip: 'Official airline departure/arrival schedule from AirLabs',
      departureLabel: 'DEPARTURE',
      arrivalLabel: 'ARRIVAL',
      timeEstimatedPrefix: 'Est.',
      timeActualPrefix: 'Act.',
      timeScheduledPrefix: 'Sch.',
      remainingEtaLabel: 'ETA IN',
      routeProgressSummary: (flown, rem, pct) =>
        `${flown.toLocaleString('en-US')} km flown · ${rem.toLocaleString('en-US')} km left (${pct}%)`,
      delayMinutesLabel: (m) => `+${m}m LATE`,
      earlyMinutesLabel: (m) => `-${m}m EARLY`,
      onTimeLabel: 'ON TIME',
      flightStatuses: {
        scheduled: 'SCHEDULED',
        'en-route': 'EN ROUTE',
        landed: 'LANDED',
        cancelled: 'CANCELLED',
        diverted: 'DIVERTED',
      },
      destinationLabel: 'DESTINATION',
      dimensionsLabel: 'LENGTH × BEAM',
      draughtLabel: 'DRAUGHT',
      navStatusLabel: 'NAV STATUS',
      quakeLocationLabel: 'EPICENTER REGION',
      quakeMagnitudeLabel: 'MAGNITUDE',
      quakeDepthLabel: 'FOCAL DEPTH',
      quakeTimeLabel: 'ORIGIN TIME (UTC)',
      quakeTimeWithTzLabel: (tz) => `ORIGIN TIME (${tz})`,
      quakeDepthScaleTitle: 'DEPTH REFERENCE SCALE',
      depthShallow: 'SHALLOW',
      depthIntermediate: 'INTERMEDIATE',
      depthDeep: 'DEEP',
      crustLabel: 'Moho',
      quakeSeverity: {
        minor: 'MINOR',
        light: 'LIGHT',
        moderate: 'MODERATE',
        strong: 'STRONG',
        major: 'MAJOR',
        great: 'GREAT',
      },
      cableNameLabel: 'CABLE SYSTEM',
      cableLengthLabel: 'LENGTH',
      cableRfsLabel: 'READY FOR SERVICE',
      cableStatusActive: 'ACTIVE',
      cableStatusPlanned: 'PLANNED',
      cableOwnersLabel: 'OWNERS',
      cableSuppliersLabel: 'SUPPLIERS',
      cableLandingPointsLabel: (n) => `LANDING POINTS (${n})`,
      cableSegmentsLabel: 'ROUTE SEGMENTS',
      cableOfflineHint: 'Switch to LIVE FEEDS to load owners & landing points from TeleGeography.',
      tooltips: {
        norad: 'NORAD Satellite Catalog Number (5-digit orbital identifier)',
        mmsi: 'Maritime Mobile Service Identity (9-digit ship transponder ID)',
        icao24: '24-bit ICAO aircraft transponder hex address & decimal ID',
        speed: 'Ground speed in knots (nautical miles/hour) and meters/second',
        regime: 'Orbital altitude regime (LEO/MEO/GEO/HEO) & constellation group',
        lock: 'Engage third-person camera tracking (shortcut: L, release: Esc)',
        lockDisabledHidden: 'Re-enable target layer or clear filter before locking camera',
        focus: 'Slew camera to center on this target without locking',
        copy: 'Copy target identifier and 4-decimal coordinates to clipboard',
        radarHere: 'Run Spatial Radar scan centered on this target',
      },
    },
    radar: {
      ariaLabel: 'Spatial Radar Query',
      title: 'SPATIAL RADAR',
      scan: 'SCAN',
      armed: 'ARMED',
      clear: 'CLR',
      scopeFiltered: 'FILTERED',
      scopeAll: 'ALL LAYERS',
      scopeTooltip: 'Toggle whether radar respects active layer toggles & filters or scans all layers',
      radiusAria: 'Spatial radar scan radius in kilometers',
      armedHelp: 'Click anywhere on the Earth surface to sweep a geodesic radar radius (Esc to cancel).',
      idleHelp:
        'Shift+Click / Alt+Click globe, press R, or arm SCAN to sweep flights, ships, and overhead satellites.',
      missedEarthHint: 'Clicked outside Earth surface — click directly on the globe, or press Esc to cancel.',
      invalidCoordsError: 'Enter valid coordinates: LAT -90..90, LON -180..180.',
      presets: {
        taipei: 'TAIPEI',
        tokyo: 'TOKYO',
        london: 'LONDON',
      },
      latAria: 'Radar center latitude',
      lonAria: 'Radar center longitude',
      latPlaceholder: 'LAT',
      lonPlaceholder: 'LON',
      radiusButton: (radiusKm) => `SCAN ${radiusKm} KM`,
      submitTooltip: 'Run spatial radar scan centered on the entered latitude/longitude coordinates',
      tabAll: 'ALL',
      tabFlt: 'FLT',
      tabShp: 'SHP',
      tabSat: 'SAT',
      showingOf: (shown, total) => `Showing nearest ${shown} of ${total}`,
      loadMore: (remaining) => `LOAD MORE (+${remaining})`,
      noContacts: (radiusKm) => `No contacts detected within ${radiusKm} km.`,
      noContactsByKind: (kind, radiusKm) => {
        if (kind === 'flights') return `No flights detected within ${radiusKm} km.`;
        if (kind === 'ships') return `No ships detected within ${radiusKm} km.`;
        if (kind === 'satellite') return `No satellites detected within ${radiusKm} km.`;
        return `No contacts detected within ${radiusKm} km.`;
      },
    },
    time: {
      toolbarAria: 'Simulation Time Controls',
      speedGroupAria: 'Time Speed Multiplier',
      pause: 'PAUSE',
      resume: 'RESUME',
      live: 'LIVE',
      history: 'HISTORY',
      historyTitle: 'POINT-IN-TIME HISTORY',
      historyUtcLabel: 'TARGET UTC TIME',
      historyTimeWithTzLabel: (tz) => `TARGET TIME (${tz})`,
      historyGo: 'JUMP',
      historyLoading: 'LOADING SNAPSHOT...',
      historyQuickLabel: 'QUICK JUMP',
      historyHualienPreset: '2024-04-03 Hualien M7.4',
      historyRecordedTitle: 'RECORDED TRAFFIC ARCHIVE',
      historyNoArchiveHint:
        'No recorded flight/ship frames yet. Switch to LIVE FEEDS to record real AIS/ADS-B history continuously; Earth lighting, SGP4 orbits & USGS earthquakes work for any past UTC time.',
      historyFramesSummary: (f, s) => `Recorded frames: ${f} flights · ${s} ships`,
      historyCoveragePhysics: 'EARTH & SGP4: REAL',
      historyCoverageQuakes: (n) => `USGS QUAKES (24H): ${n}`,
      historyCoverageFlights: (avail, count, drift) =>
        avail
          ? `FLIGHTS: ${count.toLocaleString('en-US')}${drift !== null && Math.abs(drift) >= 1 ? ` (Δ${drift > 0 ? '+' : ''}${drift}s)` : ''}`
          : 'FLIGHTS: NO ARCHIVE',
      historyCoverageShips: (avail, count, drift) =>
        avail
          ? `SHIPS: ${count.toLocaleString('en-US')}${drift !== null && Math.abs(drift) >= 1 ? ` (Δ${drift > 0 ? '+' : ''}${drift}s)` : ''}`
          : 'SHIPS: NO ARCHIVE',
      historyInvalidTime: 'Enter a valid UTC date and time.',
      historyRangeError: 'Target UTC time must be between 1970-01-01 and current UTC time (not in the future).',
      synced: 'SYNCED',
      hourUnit: 'h',
      minuteUnit: 'm',
      secondUnit: 's',
    },
  },

  'zh-TW': {
    app: {
      documentTitle: 'MERIDIAN // 全球 3D 即時遙測',
      webglInitFailed: 'WEBGL 初始化失敗',
      webglFallbackError: '此裝置無法初始化 WebGL2 渲染器。',
      canvasAria: '互動式 3D 全球遙測地球儀。拖曳旋轉、滾輪縮放，或聚焦後以方向鍵旋轉、+/- 鍵縮放。',
      expandLeftPanel: '圖層',
      expandRightPanel: '情資',
      collapseLeftPanel: '收合圖層與篩選面板',
      collapseRightPanel: '收合目標檢視與空間雷達面板',
      toggleHudShort: '面板',
      toggleHudTooltip: '顯示或隱藏兩側面板（快捷鍵：H）',
      controlsHint: '拖曳旋轉 · 滾輪縮放 · 點擊目標 · Shift+點擊雷達 · / 搜尋 · H 收合面板 · Esc 取消',
      closeAria: '關閉視窗',
      helpToggleAria: '切換操作說明與快捷鍵清單',
      helpTitle: '操作方式與快捷鍵',
      helpItems: [
        '左鍵拖曳地球：1:1 貼合地表旋轉（聚焦畫布時可用方向鍵）',
        '滑鼠滾輪：縮放至高解析衛星圖資（聚焦畫布時可用 + / -）',
        '點擊目標：檢視即時遙測、3D 航跡、高度/深度對照表與海纜詳情',
        'L / Esc：鎖定追蹤鏡頭 / 依序解除鎖定、取消雷達、清除選取',
        'Shift+點擊 或 R：執行空間雷達地理半徑掃描',
        '/ · Space · H：快速搜尋 · 暫停/繼續時間 · 收合兩側面板',
      ],
    },
    topBar: {
      subtitle: '全球 3D 即時遙測',
      simPaused: '已暫停',
      simLive: '即時',
      simHistory: '歷史回溯',
      simPrefix: '模擬',
      satLabel: '衛星',
      fltLabel: '航班',
      shpLabel: '船隻',
      cblLabel: '海纜',
      eqLabel: '地震',
      fpsLabel: '幀率',
      gfxLabel: '畫質',
      tleLabel: '軌道',
      linkLabel: '連線',
      languageAria: '切換顯示語言',
      tzToggleAria: '切換自動 IP／本地時區與 UTC',
      tzSourceIp: 'IP 位置自動偵測',
      tzSourceSystem: '瀏覽器本地時區',
      tzAutoTooltip: (ianaTz, sourceLabel, location) =>
        `自動時區：${ianaTz}${location ? `（${location}）` : ''}（來源：${sourceLabel}）— 點擊切換為 UTC`,
      tzUtcTooltip: (detectedIanaTz) =>
        `目前為標準 UTC 時間 — 點擊切換回自動時區（${detectedIanaTz}）`,
      tleSources: {
        loading: '載入中',
        bundled: '內建',
        cache: '快取',
        fallback: '離線備援',
        live: '即時',
      },
      linkStatuses: {
        live: '即時連線',
        replay: '重播模式',
        connecting: '連線中',
        offline: '離線',
      },
      qualityTiers: {
        high: '高',
        medium: '中',
        low: '低',
      },
      tooltips: {
        simMode: '模擬時鐘狀態（即時同步 UTC、加速模擬或暫停）',
        utcClock: '目前模擬的 UTC 世界協調時間，同步驅動日夜晨昏線與衛星軌道',
        sat: '透過 SGP4 追蹤的現役衛星數量（篩選時顯示 可見/總數）',
        flt: '透過 ADS-B 追蹤的民航機數量（篩選時顯示 可見/總數）',
        shp: '透過 AIS 追蹤的海上船隻數量（篩選時顯示 可見/總數）',
        fps: '目前 WebGL 畫面更新率（每秒張數）',
        gfx: '目前 3D 渲染畫質等級（控制泛光效果與解析度像素比上限）',
        gfxAutoDegraded: '因幀率持續低於 40 FPS，系統已自動降階以維持流暢度',
        tle: '衛星兩行軌道參數（TLE）資料來源（即時 CelesTrak、快取或離線備援）',
        link: '與後端遙測 WebSocket 伺服器的連線與串流模式',
        language: '切換介面顯示語言',
      },
    },
    layers: {
      ariaLabel: '圖層與篩選',
      title: '圖層與篩選',
      reset: '重設',
      on: '開啟',
      off: '關閉',
      names: {
        satellites: '人造衛星',
        flights: '即時航班',
        ships: '海上船隻',
        cables: '海底電纜',
        earthquakes: '全球地震',
        clouds: '全球雲層',
      },
      layerTooltips: {
        satellites: '切換顯示 SGP4 即時人造衛星軌道圖層',
        flights: '切換顯示全球 ADS-B 民航即時航班圖層',
        ships: '切換顯示全球 AIS 海上船隻圖層',
        cables: '切換顯示 TeleGeography 全球海底光纖電纜圖層',
        earthquakes: '切換顯示 USGS 全球地震波紋事件圖層',
        clouds: '切換顯示全球動態雲層外殼',
      },
      searchLabel: '搜尋（目標 / 海纜 / 地震）',
      searchPlaceholder: '例：ISS、EVA、FASTER、花蓮、M7',
      clearSearchAria: '清除搜尋關鍵字',
      noMatches: '找不到符合條件的目標。',
      filteredZeroHint: (n) => `目前篩選/圖層設定下無符合項目（全部資料中共有 ${n} 筆）。`,
      clearFiltersAndShowAll: '清除篩選並顯示全部',
      showingOf: (shown, total) => `顯示 ${shown} / 共 ${total} 筆`,
      showMore: (remaining) => `顯示更多 (+${remaining})`,
      satGroupTitle: '衛星分組',
      satGroupAria: '衛星星座分組篩選',
      satGroups: {
        ALL: '全部',
        STARLINK: 'STARLINK',
        STATIONS: '太空站',
        'EARTH-OBS': '對地觀測',
        GPS: 'GPS',
        GALILEO: '伽利略',
        GEO: '地球同步',
      },
      flightMinAltTitle: '航班最低高度',
      flightMinAltAria: '航班最低高度快速篩選',
      allPreset: '全部',
      customAltLabel: '自訂 (公尺)',
      customAltAria: '自訂航班最低高度（公尺，0 至 20000）',
      renderQualityTitle: '渲染畫質',
      autoDegraded: (tier) => `自動降階 (${tier})`,
      qualityModes: {
        auto: '自動',
        high: '高',
        medium: '中',
        low: '低',
      },
      bloomOn: '泛光 開啟',
      bloomOff: '泛光 關閉',
      dprCap: (dpr) => `像素比 <= ${dpr}x`,
      lightingTitle: '地球光照模式',
      lightingDayNight: '真實日夜',
      lightingDaylight: '全亮地圖',
      surfaceMapTitle: '高清地表底圖',
      mapStyles: {
        satellite: '高清衛星',
        hybrid: '衛星+地名',
        osm: '高清街道',
        topo: '高清地形',
        dark: '深色戰術',
        globe: '離線地球',
      },
      mapStyleTooltips: {
        satellite: 'ESRI 高解析衛星圖資（拉近自動載入最高 Z16，洋面自動平滑補圖）',
        hybrid: 'ESRI 高解析衛星影像疊加清晰國界與城市地名標註',
        osm: 'OpenStreetMap 高清街道地圖（含繁中道路、地標與海岸線，最高 Z16）',
        topo: 'ESRI 高清地形等高線地圖（含山脈陰影、水系與路網，最高 Z16）',
        dark: 'ESRI 深色戰術底圖與地名標註（日夜皆高對比清晰，適合遙測標點）',
        globe: '純離線 3D 地球儀貼圖（不載入任何外部地圖圖磚）',
      },
      mapZoomBadge: (z) => `高清 Z${z}`,
      mapZoomIdleHint: '滾輪拉近自動載入高清圖磚（最高 Z16），或切換街道／地形／深色圖',
      mapOfflineHint: '純離線 3D 貼圖模式（零外部地圖連線）',
      dataFeedTitle: '資料來源模式',
      dataFeedReplay: '離線示範',
      dataFeedLive: '即時連線',
      dataFeedSwitching: '切換中…',
      dataFeedReplayHint: '離線示範資料（無需網路，固定模擬航跡）',
      dataFeedLiveHint: '即時串流（衛星、航班、Open Waters 船隻、地震）並自動錄製歷史',
      tooltips: {
        bloom: '選擇性 GPU 泛光特效，突顯夜間城市燈火、衛星軌道與雷達光環',
        dpr: '裝置像素比（DPR）上限，控制 3D 畫布內部渲染解析度',
        lighting: '切換依 UTC 太陽位置計算的真實日夜陰影，或全亮均勻照明地圖',
        feed: '切換離線重播示範資料或連線公開即時遙測來源',
      },
    },
    inspector: {
      ariaLabel: '目標檢視器',
      titleStandby: '目標檢視器',
      standbyBadge: '待機',
      standbyHelp: '點擊地球上的衛星、航班、船隻、地震波紋或海底電纜，即可檢視詳細遙測、航行軌跡、對照高度/深度表或鎖定追蹤。',
      quickAcquire: '快速鎖定目標',
      quickTargets: {
        25544: { label: '國際太空站 ISS', tooltip: '國際太空站 International Space Station (NORAD 25544)' },
        48274: { label: '天宮太空站 CSS', tooltip: '天宮太空站 China Space Station (NORAD 48274)' },
        20580: { label: '哈伯望遠鏡 HST', tooltip: '哈伯太空望遠鏡 Hubble Space Telescope (NORAD 20580)' },
      },
      lock: '鎖定',
      unlock: '解除鎖定',
      focus: '定位',
      copy: '複製',
      copied: '已複製',
      radarHere: '雷達',
      camLocked: '鏡頭鎖定中',
      clearAria: '清除選取目標',
      hiddenByLayerBanner: '此目標所屬圖層已關閉，鏡頭鎖定已自動解除。',
      hiddenByFilterBanner: '此目標已被目前的篩選條件隱藏，鏡頭鎖定已自動解除。',
      restoreVisibility: '重新顯示目標',
      flightTitle: '航班遙測',
      vesselTitle: '船隻遙測',
      satelliteTitle: '衛星遙測',
      earthquakeTitle: '地震事件資訊',
      cableTitle: '海底光纖電纜',
      callsign: '航班呼號',
      vessel: '船隻名稱',
      name: '目標名稱',
      icao24Id: 'ICAO24 / 編號',
      mmsi: 'MMSI 水上識別碼',
      noradId: 'NORAD 編號',
      category: '類型',
      regimeGroup: '軌道 / 分組',
      altitude: '高度',
      surfaceZero: '海平面 (0 m)',
      speed: '航速',
      velocity: '軌道速度',
      inclination: '軌道傾角',
      period: '公轉週期',
      heading: '航向',
      origin: '註冊國 / 來源',
      coordinates: '目前座標',
      quakeCoordsLabel: '震央座標',
      cableCoordsLabel: '電纜參考座標',
      subSatCoords: '星下點座標',
      orbitTrack: '軌道預測',
      orbitSamples: (count) => `未來 90 分鐘 (${count} 點)`,
      computing: '計算中...',
      updatedSecondsAgo: (s) => `${s} 秒前更新`,
      updatedMinutesAgo: (m) => `${m} 分鐘前更新`,
      updatedHoursAgo: (h) => `${h} 小時前更新`,
      updatedJustNow: '剛剛更新',
      defaultAircraft: '航空器',
      defaultVessel: '船隻',
      notAvailable: '無資料',
      altitudeScaleTitle: '對照高度表',
      machGroundSpeedTooltip: '依 ADS-B 對地航速 (GS) 估算；高空噴射氣流順逆風會影響實際對空馬赫數',
      altitudeProfileLabel: '軌跡高度與航速剖面圖',
      profileMinMaxLabel: '最低 / 最高',
      profileDeltaLabel: '高度變化',
      profileAvgSpeedLabel: '平均航速',
      profileSpanLabel: '時長',
      profileSpeedOverlay: '航速線',
      profileSpeedOverlayTooltip: '切換顯示對地航速（節 kt）虛線疊加曲線',
      profileCollectingHint: '即時收錄中 — 顯示依升降率推估趨勢，累積更多航點後更新完整曲線',
      profileHoverHint: '滑鼠移過曲線檢視各航點數值',
      profilePeakBadge: '峰值',
      profileNowLabel: '目前',
      orbitScaleTitle: '軌道高度對照表',
      altRefTaipei101: '台北 101',
      altRefYushan: '玉山主峰',
      altRefEverest: '聖母峰',
      altRefCruiseBand: '民航巡航高度帶 (10–12 km)',
      altRefStratosphere: '平流層邊界',
      climbLabel: '爬升',
      descentLabel: '下降',
      levelFlightLabel: '平飛巡航',
      trackSummary: (pts, km) => `軌跡：${pts} 點 · ${km.toLocaleString('en-US')} km`,
      projectedFlightCourse: '前方 +15 分鐘航線預測',
      projectedShipCourse: '前方 +45 分鐘航向預測',
      vesselMooredLabel: '停泊 / 錨泊中',
      squawkLabel: '應答機代碼',
      aircraftTypeLabel: '機型',
      airlineLabel: '航空公司 / 營運商',
      registrationLabel: '機身註冊號',
      routeLabel: '執飛航線',
      scheduleEstimatedBadge: '航速推算',
      scheduleLiveBadge: '即時班表',
      scheduleEstimatedTooltip:
        '依起降機場大圓距離與即時對地航速推算（設定 AIRLABS_API_KEY 可升級為官方實際班表與登機門）',
      scheduleLiveTooltip: '來自 AirLabs 官方航空時刻表之起降與延誤資訊',
      departureLabel: '起飛時間',
      arrivalLabel: '預計降落',
      timeEstimatedPrefix: '推算',
      timeActualPrefix: '實際',
      timeScheduledPrefix: '表定',
      remainingEtaLabel: '預計剩餘',
      routeProgressSummary: (flown, rem, pct) =>
        `已飛 ${flown.toLocaleString('en-US')} km · 剩餘 ${rem.toLocaleString('en-US')} km (${pct}%)`,
      delayMinutesLabel: (m) => `延誤 ${m} 分`,
      earlyMinutesLabel: (m) => `提前 ${m} 分`,
      onTimeLabel: '準點',
      flightStatuses: {
        scheduled: '尚未起飛',
        'en-route': '飛行中',
        landed: '已降落',
        cancelled: '已取消',
        diverted: '轉降',
      },
      destinationLabel: '目的港',
      dimensionsLabel: '船長 × 船寬',
      draughtLabel: '吃水深度',
      navStatusLabel: '航行狀態',
      quakeLocationLabel: '震央位置',
      quakeMagnitudeLabel: '規模',
      quakeDepthLabel: '震源深度',
      quakeTimeLabel: '發震時間 (UTC)',
      quakeTimeWithTzLabel: (tz) => `發震時間 (${tz})`,
      quakeDepthScaleTitle: '震源深度對照表',
      depthShallow: '淺層地震',
      depthIntermediate: '中層地震',
      depthDeep: '深層地震',
      crustLabel: '地殼底',
      quakeSeverity: {
        minor: '微震',
        light: '輕震',
        moderate: '中度有感',
        strong: '強烈地震',
        major: '重大強震',
        great: '特大地震',
      },
      cableNameLabel: '海纜系統名稱',
      cableLengthLabel: '總長度',
      cableRfsLabel: '啟用時間 (RFS)',
      cableStatusActive: '營運中',
      cableStatusPlanned: '規劃中',
      cableOwnersLabel: '擁有者 / 聯盟',
      cableSuppliersLabel: '承建商',
      cableLandingPointsLabel: (n) => `登陸站 (${n} 處)`,
      cableSegmentsLabel: '路由節點段數',
      cableOfflineHint: '切換至「即時連線」可自動向 TeleGeography 載入完整海纜擁有者與各國登陸站資訊。',
      tooltips: {
        norad: '北美防空司令部（NORAD）衛星目錄 5 位數識別碼',
        mmsi: '水上行動業務識別碼（9 位數船隻 AIS 應答機編號）',
        icao24: '國際民航組織 24 位元機載應答機十六進位位址與十進位編號',
        speed: '對地航速，單位為節（kts，海里/小時）與公尺/秒（m/s）',
        regime: '衛星軌道高度分類（LEO/MEO/GEO/HEO）與星座分組',
        lock: '啟動第三人稱鏡頭追蹤目標（快捷鍵：L，按 Esc 解除）',
        lockDisabledHidden: '請先重新顯示此目標所屬圖層或清除篩選，才能鎖定鏡頭',
        focus: '將地球視角旋轉對準此目標（不啟用持續鎖定）',
        copy: '複製目標識別碼與高精確度經緯度座標至剪貼簿',
        radarHere: '以此目標目前座標為中心執行空間雷達掃描',
      },
    },
    radar: {
      ariaLabel: '空間雷達掃描',
      title: '空間雷達',
      scan: '掃描',
      armed: '待點擊',
      clear: '清除',
      scopeFiltered: '套用篩選',
      scopeAll: '全部圖層',
      scopeTooltip: '切換雷達是否僅掃描已開啟與符合篩選的圖層，或掃描全部圖層',
      radiusAria: '空間雷達掃描半徑（公里）',
      armedHelp: '請點擊地球表面任意位置執行雷達掃描（按 Esc 取消）。',
      idleHelp: '按住 Shift 或 Alt 點擊地球、按 R，或點選「掃描」，即可列出半徑內所有目標。',
      missedEarthHint: '點擊位置在地球範圍外 — 請直接點擊地球表面，或按 Esc 取消。',
      invalidCoordsError: '請輸入有效座標：緯度 -90..90，經度 -180..180。',
      presets: {
        taipei: '台北',
        tokyo: '東京',
        london: '倫敦',
      },
      latAria: '雷達中心緯度',
      lonAria: '雷達中心經度',
      latPlaceholder: '緯度',
      lonPlaceholder: '經度',
      radiusButton: (radiusKm) => `掃描 ${radiusKm} km`,
      submitTooltip: '以輸入的經緯度座標為中心執行空間雷達掃描',
      tabAll: '全部',
      tabFlt: '航班',
      tabShp: '船隻',
      tabSat: '衛星',
      showingOf: (shown, total) => `顯示最近 ${shown} / 共 ${total} 個目標`,
      loadMore: (remaining) => `載入更多 (+${remaining})`,
      noContacts: (radiusKm) => `半徑 ${radiusKm} km 內未偵測到目標。`,
      noContactsByKind: (kind, radiusKm) => {
        if (kind === 'flights') return `半徑 ${radiusKm} km 內未偵測到航班。`;
        if (kind === 'ships') return `半徑 ${radiusKm} km 內未偵測到船隻。`;
        if (kind === 'satellite') return `半徑 ${radiusKm} km 內未偵測到過境衛星。`;
        return `半徑 ${radiusKm} km 內未偵測到目標。`;
      },
    },
    time: {
      toolbarAria: '模擬時間控制',
      speedGroupAria: '時間倍速',
      pause: '暫停',
      resume: '繼續',
      live: '即時',
      history: '歷史時點',
      historyTitle: '歷史時間點回溯',
      historyUtcLabel: '目標 UTC 時間',
      historyTimeWithTzLabel: (tz) => `目標時間 (${tz})`,
      historyGo: '前往',
      historyLoading: '載入該時點資料中…',
      historyQuickLabel: '快速跳轉',
      historyHualienPreset: '2024/04/03 花蓮強震 M7.4',
      historyRecordedTitle: '已錄製真實航跡區間',
      historyNoArchiveHint:
        '目前尚無錄製的航班/船隻歷史。切換至「即時連線」後會持續錄製真實 AIS/ADS-B 航跡；即使尚未錄製，日夜光照、衛星軌道與 USGS 歷史地震仍可查詢任意過去時間。',
      historyFramesSummary: (f, s) => `已錄製影格：航班 ${f} 筆 · 船隻 ${s} 筆`,
      historyCoveragePhysics: '日夜與衛星：真實推算',
      historyCoverageQuakes: (n) => `USGS 地震 (24H)：${n} 筆`,
      historyCoverageFlights: (avail, count, drift) =>
        avail
          ? `航班：${count.toLocaleString('en-US')}${drift !== null && Math.abs(drift) >= 1 ? ` (誤差 ${drift > 0 ? '+' : ''}${drift}秒)` : ''}`
          : '航班：此時段無錄製紀錄',
      historyCoverageShips: (avail, count, drift) =>
        avail
          ? `船隻：${count.toLocaleString('en-US')}${drift !== null && Math.abs(drift) >= 1 ? ` (誤差 ${drift > 0 ? '+' : ''}${drift}秒)` : ''}`
          : '船隻：此時段無錄製紀錄',
      historyInvalidTime: '請輸入有效的 UTC 日期與時間。',
      historyRangeError: '目標 UTC 時間必須介於 1970-01-01 與目前 UTC 時間之間（不可為未來時間）。',
      synced: '已同步',
      hourUnit: '時',
      minuteUnit: '分',
      secondUnit: '秒',
    },
  },

  'zh-CN': {
    app: {
      documentTitle: 'MERIDIAN // 全球 3D 实时遥测',
      webglInitFailed: 'WEBGL 初始化失败',
      webglFallbackError: '此设备无法初始化 WebGL2 渲染器。',
      canvasAria: '交互式 3D 全球遥测地球仪。拖拽旋转、滚轮缩放，或聚焦后使用方向键旋转、+/- 键缩放。',
      expandLeftPanel: '图层',
      expandRightPanel: '情报',
      collapseLeftPanel: '收起图层与筛选面板',
      collapseRightPanel: '收起目标检视与空间雷达面板',
      toggleHudShort: '面板',
      toggleHudTooltip: '显示或隐藏两侧面板（快捷键：H）',
      controlsHint: '拖拽旋转 · 滚轮缩放 · 点击目标 · Shift+点击雷达 · / 搜索 · H 收起面板 · Esc 取消',
      closeAria: '关闭窗口',
      helpToggleAria: '切换操作说明与快捷键列表',
      helpTitle: '操作方式与快捷键',
      helpItems: [
        '左键拖拽地球：1:1 贴合地表旋转（聚焦画布时可用方向键）',
        '鼠标滚轮：缩放至高清卫星图资（聚焦画布时可用 + / -）',
        '点击目标：查看实时遥测、3D 航迹、高度/深度对照表与海缆详情',
        'L / Esc：锁定追踪视角 / 依次解锁、取消雷达、清除选中',
        'Shift+点击 或 R：执行空间雷达地理半径扫描',
        '/ · Space · H：快速搜索 · 暂停/继续时间 · 收起两侧面板',
      ],
    },
    topBar: {
      subtitle: '全球 3D 实时遥测',
      simPaused: '已暂停',
      simLive: '实时',
      simHistory: '历史回溯',
      simPrefix: '模拟',
      satLabel: '卫星',
      fltLabel: '航班',
      shpLabel: '船只',
      cblLabel: '海缆',
      eqLabel: '地震',
      fpsLabel: '帧率',
      gfxLabel: '画质',
      tleLabel: '轨道',
      linkLabel: '连接',
      languageAria: '切换显示语言',
      tzToggleAria: '切换自动 IP / 本地时区与 UTC',
      tzSourceIp: 'IP 位置自动检测',
      tzSourceSystem: '浏览器本地时区',
      tzAutoTooltip: (ianaTz, sourceLabel, location) =>
        `自动时区：${ianaTz}${location ? `（${location}）` : ''}（来源：${sourceLabel}）— 点击切换为 UTC`,
      tzUtcTooltip: (detectedIanaTz) =>
        `当前为标准 UTC 时间 — 点击切换回自动时区（${detectedIanaTz}）`,
      tleSources: {
        loading: '加载中',
        bundled: '内置',
        cache: '缓存',
        fallback: '离线备用',
        live: '实时',
      },
      linkStatuses: {
        live: '实时连接',
        replay: '回放模式',
        connecting: '连接中',
        offline: '离线',
      },
      qualityTiers: {
        high: '高',
        medium: '中',
        low: '低',
      },
      tooltips: {
        simMode: '模拟时钟状态（实时同步 UTC、加速模拟或暂停）',
        utcClock: '当前模拟的 UTC 世界协调时间，驱动日夜晨昏线与卫星轨道',
        sat: '通过 SGP4 追踪的在轨卫星数量（筛选时显示 可见/总数）',
        flt: '通过 ADS-B 追踪的民航航班数量（筛选时显示 可见/总数）',
        shp: '通过 AIS 追踪的海上船只数量（筛选时显示 可见/总数）',
        fps: '当前 WebGL 渲染帧率（每秒帧数）',
        gfx: '当前 3D 渲染画质等级（控制泛光与像素比上限）',
        gfxAutoDegraded: '因帧率持续低于 40 FPS，系统已自动降级以保持流畅',
        tle: '卫星两行轨道根数（TLE）来源（实时 CelesTrak、缓存或离线备用）',
        link: '与后端遥测 WebSocket 服务的连接与流模式',
        language: '切换界面显示语言',
      },
    },
    layers: {
      ariaLabel: '图层与筛选',
      title: '图层与筛选',
      reset: '重置',
      on: '开启',
      off: '关闭',
      names: {
        satellites: '人造卫星',
        flights: '实时航班',
        ships: '海上船只',
        cables: '海底光缆',
        earthquakes: '全球地震',
        clouds: '全球云层',
      },
      layerTooltips: {
        satellites: '切换显示 SGP4 实时人造卫星轨道图层',
        flights: '切换显示全球 ADS-B 民航实时航班图层',
        ships: '切换显示全球 AIS 海上船只图层',
        cables: '切换显示 TeleGeography 全球海底光缆图层',
        earthquakes: '切换显示 USGS 全球地震波纹事件图层',
        clouds: '切换显示全球动态云层外壳',
      },
      searchLabel: '搜索（目标 / 海缆 / 地震）',
      searchPlaceholder: '例：ISS、EVA、FASTER、花莲、M7',
      clearSearchAria: '清除搜索关键字',
      noMatches: '未找到匹配的目标。',
      filteredZeroHint: (n) => `当前筛选/图层设置下无匹配项（全部数据中共 ${n} 条）。`,
      clearFiltersAndShowAll: '清除筛选并显示全部',
      showingOf: (shown, total) => `显示 ${shown} / 共 ${total} 条`,
      showMore: (remaining) => `显示更多 (+${remaining})`,
      satGroupTitle: '卫星分组',
      satGroupAria: '卫星星座分组筛选',
      satGroups: {
        ALL: '全部',
        STARLINK: 'STARLINK',
        STATIONS: '空间站',
        'EARTH-OBS': '对地观测',
        GPS: 'GPS',
        GALILEO: '伽利略',
        GEO: '地球同步',
      },
      flightMinAltTitle: '航班最低高度',
      flightMinAltAria: '航班最低高度快速筛选',
      allPreset: '全部',
      customAltLabel: '自定义 (米)',
      customAltAria: '自定义航班最低高度（米，0 至 20000）',
      renderQualityTitle: '渲染画质',
      autoDegraded: (tier) => `自动降级 (${tier})`,
      qualityModes: {
        auto: '自动',
        high: '高',
        medium: '中',
        low: '低',
      },
      bloomOn: '泛光 开启',
      bloomOff: '泛光 关闭',
      dprCap: (dpr) => `像素比 <= ${dpr}x`,
      lightingTitle: '地球光照模式',
      lightingDayNight: '真实日夜',
      lightingDaylight: '全亮地图',
      surfaceMapTitle: '高清地表底图',
      mapStyles: {
        satellite: '高清卫星',
        hybrid: '卫星+地名',
        osm: '高清街道',
        topo: '高清地形',
        dark: '深色战术',
        globe: '离线地球',
      },
      mapStyleTooltips: {
        satellite: 'ESRI 高清卫星图资（放大自动加载最高 Z16）',
        hybrid: 'ESRI 高清卫星影像叠加清晰国界与城市地名标注',
        osm: 'OpenStreetMap 高清街道地图（含路网与地标标注，最高 Z16）',
        topo: 'ESRI 高清地形等高线地图（含地形阴影与道路，最高 Z16）',
        dark: 'ESRI 深色战术底图与地名标注（昼夜高对比清晰）',
        globe: '纯离线 3D 地球仪贴图（不加载任何外部地图瓦片）',
      },
      mapZoomBadge: (z) => `高清 Z${z}`,
      mapZoomIdleHint: '放大自动加载高清瓦片（最高 Z16），或切换街道／地形／深色图',
      mapOfflineHint: '纯离线 3D 贴图模式（零外部地图请求）',
      dataFeedTitle: '数据源模式',
      dataFeedReplay: '离线演示',
      dataFeedLive: '实时连接',
      dataFeedSwitching: '切换中…',
      dataFeedReplayHint: '离线演示数据（无需网络，固定模拟航迹）',
      dataFeedLiveHint: '实时流（卫星、航班、Open Waters 船只、地震）并自动录制历史',
      tooltips: {
        bloom: '选择性 GPU 泛光特效，突出夜间城市灯光、轨道与雷达',
        dpr: '设备像素比（DPR）上限，控制 3D 画布内部渲染分辨率',
        lighting: '切换真实日夜阴影与城市灯光，或全亮均匀照明地图',
        feed: '切换离线回放演示数据或连接公开实时遥测源',
      },
    },
    inspector: {
      ariaLabel: '目标检视器',
      titleStandby: '目标检视器',
      standbyBadge: '待机',
      standbyHelp: '点击地球上的任意卫星、航班、船只、地震波纹或海底光缆，查看遥测数据、轨迹、对照高度/深度表或锁定追踪。',
      quickAcquire: '快速锁定目标',
      quickTargets: {
        25544: { label: '国际空间站 ISS', tooltip: '国际空间站 International Space Station (NORAD 25544)' },
        48274: { label: '天宫空间站 CSS', tooltip: '天宫空间站 China Space Station (NORAD 48274)' },
        20580: { label: '哈勃望远镜 HST', tooltip: '哈勃太空望远镜 Hubble Space Telescope (NORAD 20580)' },
      },
      lock: '锁定',
      unlock: '解除锁定',
      focus: '定位',
      copy: '复制',
      copied: '已复制',
      radarHere: '雷达',
      camLocked: '视角锁定中',
      clearAria: '清除选中目标',
      hiddenByLayerBanner: '该目标所属图层已关闭，视角锁定已自动解除。',
      hiddenByFilterBanner: '该目标已被当前筛选条件隐藏，视角锁定已自动解除。',
      restoreVisibility: '重新显示目标',
      flightTitle: '航班遥测',
      vesselTitle: '船只遥测',
      satelliteTitle: '卫星遥测',
      earthquakeTitle: '地震事件信息',
      cableTitle: '海底光纤光缆',
      callsign: '航班呼号',
      vessel: '船只名称',
      name: '目标名称',
      icao24Id: 'ICAO24 / 编号',
      mmsi: 'MMSI 识别码',
      noradId: 'NORAD 编号',
      category: '类型',
      regimeGroup: '轨道 / 分组',
      altitude: '高度',
      surfaceZero: '海平面 (0 m)',
      speed: '航速',
      velocity: '轨道速度',
      inclination: '轨道倾角',
      period: '公转周期',
      heading: '航向',
      origin: '注册国 / 来源',
      coordinates: '当前坐标',
      quakeCoordsLabel: '震中坐标',
      cableCoordsLabel: '光缆参考坐标',
      subSatCoords: '星下点坐标',
      orbitTrack: '轨道预测',
      orbitSamples: (count) => `未来 90 分钟 (${count} 点)`,
      computing: '计算中...',
      updatedSecondsAgo: (s) => `${s} 秒前更新`,
      updatedMinutesAgo: (m) => `${m} 分钟前更新`,
      updatedHoursAgo: (h) => `${h} 小时前更新`,
      updatedJustNow: '刚刚更新',
      defaultAircraft: '航空器',
      defaultVessel: '船只',
      notAvailable: '无数据',
      altitudeScaleTitle: '对照高度表',
      machGroundSpeedTooltip: '按 ADS-B 地速 (GS) 估算；高空急流顺逆风会影响真实真空马赫数',
      altitudeProfileLabel: '轨迹高度与航速剖面图',
      profileMinMaxLabel: '最低 / 最高',
      profileDeltaLabel: '高度变化',
      profileAvgSpeedLabel: '平均航速',
      profileSpanLabel: '时长',
      profileSpeedOverlay: '航速线',
      profileSpeedOverlayTooltip: '切换显示对地航速（节 kt）虚线叠加曲线',
      profileCollectingHint: '实时记录中 — 显示按升降率推估趋势，累积更多航点后更新完整曲线',
      profileHoverHint: '悬停曲线查看各航点数值',
      profilePeakBadge: '峰值',
      profileNowLabel: '当前',
      orbitScaleTitle: '轨道高度对照表',
      altRefTaipei101: '台北 101',
      altRefYushan: '玉山主峰',
      altRefEverest: '珠穆朗玛峰',
      altRefCruiseBand: '民航巡航高度带 (10–12 km)',
      altRefStratosphere: '平流层边界',
      climbLabel: '爬升',
      descentLabel: '下降',
      levelFlightLabel: '平飞巡航',
      trackSummary: (pts, km) => `轨迹：${pts} 点 · ${km.toLocaleString('en-US')} km`,
      projectedFlightCourse: '前方 +15 分钟航线预测',
      projectedShipCourse: '前方 +45 分钟航向预测',
      vesselMooredLabel: '停泊 / 锚泊中',
      squawkLabel: '应答机编码',
      aircraftTypeLabel: '机型',
      airlineLabel: '航空公司 / 运营商',
      registrationLabel: '机身注册号',
      routeLabel: '执飞航线',
      scheduleEstimatedBadge: '航速推算',
      scheduleLiveBadge: '实时时刻表',
      scheduleEstimatedTooltip:
        '按起降机场大圆距离与实时对地航速推算（配置 AIRLABS_API_KEY 可升级为官方实际时刻表与登机口）',
      scheduleLiveTooltip: '来自 AirLabs 官方航空时刻表的起降与延误信息',
      departureLabel: '起飞时间',
      arrivalLabel: '预计降落',
      timeEstimatedPrefix: '推算',
      timeActualPrefix: '实际',
      timeScheduledPrefix: '计划',
      remainingEtaLabel: '预计剩余',
      routeProgressSummary: (flown, rem, pct) =>
        `已飞 ${flown.toLocaleString('en-US')} km · 剩余 ${rem.toLocaleString('en-US')} km (${pct}%)`,
      delayMinutesLabel: (m) => `延误 ${m} 分`,
      earlyMinutesLabel: (m) => `提前 ${m} 分`,
      onTimeLabel: '准点',
      flightStatuses: {
        scheduled: '尚未起飞',
        'en-route': '飞行中',
        landed: '已降落',
        cancelled: '已取消',
        diverted: '备降',
      },
      destinationLabel: '目的港',
      dimensionsLabel: '船长 × 船宽',
      draughtLabel: '吃水深度',
      navStatusLabel: '航行状态',
      quakeLocationLabel: '震中位置',
      quakeMagnitudeLabel: '震级',
      quakeDepthLabel: '震源深度',
      quakeTimeLabel: '发震时间 (UTC)',
      quakeTimeWithTzLabel: (tz) => `发震时间 (${tz})`,
      quakeDepthScaleTitle: '震源深度对照表',
      depthShallow: '浅源地震',
      depthIntermediate: '中源地震',
      depthDeep: '深源地震',
      crustLabel: '莫霍面',
      quakeSeverity: {
        minor: '微震',
        light: '轻震',
        moderate: '中强震',
        strong: '强震',
        major: '大震',
        great: '特大地震',
      },
      cableNameLabel: '海缆系统名称',
      cableLengthLabel: '总长度',
      cableRfsLabel: '投入使用 (RFS)',
      cableStatusActive: '运营中',
      cableStatusPlanned: '规划中',
      cableOwnersLabel: '所有者 / 联盟',
      cableSuppliersLabel: '承建商',
      cableLandingPointsLabel: (n) => `登陆站 (${n} 处)`,
      cableSegmentsLabel: '路由段数',
      cableOfflineHint: '切换至“实时连接”可自动从 TeleGeography 加载完整海缆所有者与登陆站信息。',
      tooltips: {
        norad: 'NORAD 卫星目录 5 位数识别码',
        mmsi: '水上移动业务识别码（9 位数船只 AIS 应答机编号）',
        icao24: '24 位 ICAO 机载应答机十六进制地址与十进制编号',
        speed: '对地航速，单位为节（kts）与米/秒（m/s）',
        regime: '轨道高度类型（LEO/MEO/GEO/HEO）与星座分组',
        lock: '启动第三人称视角追踪（快捷键：L，按 Esc 解除）',
        lockDisabledHidden: '请先重新显示目标图层或清除筛选后再锁定视角',
        focus: '将地球视角对准该目标（不启用持续锁定）',
        copy: '复制目标编号与 4 位小数经纬度坐标到剪贴板',
        radarHere: '以该目标当前位置为中心执行空间雷达扫描',
      },
    },
    radar: {
      ariaLabel: '空间雷达扫描',
      title: '空间雷达',
      scan: '扫描',
      armed: '待点击',
      clear: '清除',
      scopeFiltered: '应用筛选',
      scopeAll: '全部图层',
      scopeTooltip: '切换雷达仅扫描已开启且符合筛选的图层，或扫描全部图层',
      radiusAria: '空间雷达扫描半径（公里）',
      armedHelp: '点击地球表面任意位置执行雷达扫描（按 Esc 取消）。',
      idleHelp: '按住 Shift 或 Alt 点击地球、按 R，或点击“扫描”，列出半径内的所有目标。',
      missedEarthHint: '点击位置在地球范围外 — 请直接点击地球表面，或按 Esc 取消。',
      invalidCoordsError: '请输入有效坐标：纬度 -90..90，经度 -180..180。',
      presets: {
        taipei: '台北',
        tokyo: '东京',
        london: '伦敦',
      },
      latAria: '雷达中心纬度',
      lonAria: '雷达中心经度',
      latPlaceholder: '纬度',
      lonPlaceholder: '经度',
      radiusButton: (radiusKm) => `扫描 ${radiusKm} km`,
      submitTooltip: '以输入的经纬度坐标为中心执行空间雷达扫描',
      tabAll: '全部',
      tabFlt: '航班',
      tabShp: '船只',
      tabSat: '卫星',
      showingOf: (shown, total) => `显示最近 ${shown} / 共 ${total} 个目标`,
      loadMore: (remaining) => `加载更多 (+${remaining})`,
      noContacts: (radiusKm) => `半径 ${radiusKm} km 内未检测到目标。`,
      noContactsByKind: (kind, radiusKm) => {
        if (kind === 'flights') return `半径 ${radiusKm} km 内未检测到航班。`;
        if (kind === 'ships') return `半径 ${radiusKm} km 内未检测到船只。`;
        if (kind === 'satellite') return `半径 ${radiusKm} km 内未检测到过境卫星。`;
        return `半径 ${radiusKm} km 内未检测到目标。`;
      },
    },
    time: {
      toolbarAria: '模拟时间控制',
      speedGroupAria: '时间倍速',
      pause: '暂停',
      resume: '继续',
      live: '实时',
      history: '历史时点',
      historyTitle: '历史时间点回溯',
      historyUtcLabel: '目标 UTC 时间',
      historyTimeWithTzLabel: (tz) => `目标时间 (${tz})`,
      historyGo: '前往',
      historyLoading: '载入该时点数据中…',
      historyQuickLabel: '快速跳转',
      historyHualienPreset: '2024/04/03 花莲强震 M7.4',
      historyRecordedTitle: '已录制真实航迹区间',
      historyNoArchiveHint:
        '当前尚无录制的航班/船只历史。切换至“实时连接”后会持续录制真实 AIS/ADS-B 航迹；即使尚未录制，日夜光照、卫星轨道与 USGS 历史地震仍可查询任意过去时间。',
      historyFramesSummary: (f, s) => `已录制帧：航班 ${f} 帧 · 船只 ${s} 帧`,
      historyCoveragePhysics: '日夜与卫星：真实推算',
      historyCoverageQuakes: (n) => `USGS 地震 (24H)：${n} 条`,
      historyCoverageFlights: (avail, count, drift) =>
        avail
          ? `航班：${count.toLocaleString('en-US')}${drift !== null && Math.abs(drift) >= 1 ? ` (误差 ${drift > 0 ? '+' : ''}${drift}秒)` : ''}`
          : '航班：此时段无录制记录',
      historyCoverageShips: (avail, count, drift) =>
        avail
          ? `船只：${count.toLocaleString('en-US')}${drift !== null && Math.abs(drift) >= 1 ? ` (误差 ${drift > 0 ? '+' : ''}${drift}秒)` : ''}`
          : '船只：此时段无录制记录',
      historyInvalidTime: '请输入有效的 UTC 日期与时间。',
      historyRangeError: '目标 UTC 时间必须介于 1970-01-01 与当前 UTC 时间之间（不可为未来时间）。',
      synced: '已同步',
      hourUnit: '时',
      minuteUnit: '分',
      secondUnit: '秒',
    },
  },

  ja: {
    app: {
      documentTitle: 'MERIDIAN // グローバル 3D テレメトリ',
      webglInitFailed: 'WEBGL 初期化エラー',
      webglFallbackError: 'このデバイスでは WebGL2 レンダラーを初期化できませんでした。',
      canvasAria:
        'インタラクティブ 3D 地球儀。ドラッグで回転、スクロールで拡大縮小、フォーカス時は矢印キーと +/- キーで操作できます。',
      expandLeftPanel: 'レイヤー',
      expandRightPanel: '詳細',
      collapseLeftPanel: 'レイヤー・フィルターパネルを折りたたむ',
      collapseRightPanel: '詳細・空間レーダーパネルを折りたたむ',
      toggleHudShort: 'パネル',
      toggleHudTooltip: '左右パネルの表示切替（ショートカット: H）',
      controlsHint: 'ドラッグ: 回転 · ホイール: ズーム · クリック: 詳細 · Shift+クリック: レーダー · / 検索 · H パネル · Esc 解除',
      closeAria: '閉じる',
      helpToggleAria: '操作ガイドとショートカット一覧を切替',
      helpTitle: '操作方法・ショートカット',
      helpItems: [
        'ドラッグ: 1:1 地表追従回転（フォーカス中は矢印キー）',
        'ホイール: 高解像度衛星画像へズームイン / アウト（フォーカス中は + / -）',
        'クリック: ライブテレメトリ・3D 航跡・高度/深度スケール・海底ケーブル詳細を表示',
        'L / Esc: カメラ追尾ロック / 段階的に解除・クリア',
        'Shift+クリック または R: 空間レーダー半径スキャン',
        '/ · Space · H: 検索フォーカス · 一時停止/再開 · パネル表示切替',
      ],
    },
    topBar: {
      subtitle: 'グローバル 3D テレメトリ',
      simPaused: '一時停止',
      simLive: 'ライブ',
      simHistory: '履歴再生',
      simPrefix: '模擬',
      satLabel: '衛星',
      fltLabel: '航空',
      shpLabel: '船舶',
      cblLabel: '海纜',
      eqLabel: '地震',
      fpsLabel: '描画',
      gfxLabel: '画質',
      tleLabel: '軌道',
      linkLabel: '接続',
      languageAria: '表示言語を選択',
      tzToggleAria: '自動 IP / ローカルタイムゾーンと UTC を切替',
      tzSourceIp: 'IP 位置自動判定',
      tzSourceSystem: 'ブラウザのタイムゾーン',
      tzAutoTooltip: (ianaTz, sourceLabel, location) =>
        `自動タイムゾーン: ${ianaTz}${location ? `（${location}）` : ''}（${sourceLabel}）— クリックで UTC へ切替`,
      tzUtcTooltip: (detectedIanaTz) =>
        `UTC 標準時表示中 — クリックで自動タイムゾーン（${detectedIanaTz}）へ戻す`,
      tleSources: {
        loading: '読込中',
        bundled: '同梱',
        cache: 'キャッシュ',
        fallback: 'オフライン',
        live: 'ライブ',
      },
      linkStatuses: {
        live: 'ライブ',
        replay: 'リプレイ',
        connecting: '接続中',
        offline: 'オフライン',
      },
      qualityTiers: {
        high: '高',
        medium: '中',
        low: '低',
      },
      tooltips: {
        simMode: 'シミュレーション時計状態（ライブ UTC 同期 / 倍速模擬 / 一時停止）',
        utcClock: '現在のシミュレーション UTC 時刻（昼夜境界線と SGP4 軌道を駆動）',
        sat: 'SGP4 で追跡中の人工衛星数（フィルター適用時は 表示/全体）',
        flt: 'ADS-B で追跡中の航空機数（フィルター適用時は 表示/全体）',
        shp: 'AIS で追跡中の船舶数（フィルター適用時は 表示/全体）',
        fps: '現在の WebGL フレームレート（1 秒あたりの描画回数）',
        gfx: '現在の描画品質レベル（ブルーム効果と画素比上限）',
        gfxAutoDegraded: '40 FPS 未満が続いたため、滑らかさを保つため自動で画質を下げました',
        tle: '衛星軌道要素（TLE）の取得元（ライブ CelesTrak / キャッシュ / オフライン）',
        link: 'バックエンド WebSocket 接続およびストリームモード',
        language: '表示言語を切替',
      },
    },
    layers: {
      ariaLabel: 'レイヤーとフィルター',
      title: 'レイヤー・フィルター',
      reset: 'リセット',
      on: '表示',
      off: '非表示',
      names: {
        satellites: '人工衛星',
        flights: '航空機',
        ships: '船舶',
        cables: '海底ケーブル',
        earthquakes: '地震',
        clouds: '雲レイヤー',
      },
      layerTooltips: {
        satellites: 'SGP4 リアルタイム人工衛星レイヤーの表示切替',
        flights: 'グローバル ADS-B 航空機レイヤーの表示切替',
        ships: 'グローバル AIS 船舶レイヤーの表示切替',
        cables: 'TeleGeography 海底光ファイバーケーブルレイヤーの表示切替',
        earthquakes: 'USGS 世界の地震波紋レイヤーの表示切替',
        clouds: 'グローバル雲レイヤーの表示切替',
      },
      searchLabel: '検索 (対象 / ケーブル / 地震)',
      searchPlaceholder: '例: ISS, EVA, FASTER, Taiwan, M7',
      clearSearchAria: '検索をクリア',
      noMatches: '一致するターゲットがありません。',
      filteredZeroHint: (n) => `現在のフィルター/レイヤー条件では 0 件（全体には ${n} 件あります）。`,
      clearFiltersAndShowAll: 'フィルター解除して全件表示',
      showingOf: (shown, total) => `${shown} / 全 ${total} 件を表示`,
      showMore: (remaining) => `さらに表示 (+${remaining})`,
      satGroupTitle: '衛星グループ',
      satGroupAria: '衛星グループフィルター',
      satGroups: {
        ALL: 'すべて',
        STARLINK: 'STARLINK',
        STATIONS: '宇宙ステーション',
        'EARTH-OBS': '地球観測',
        GPS: 'GPS',
        GALILEO: 'ガリレオ',
        GEO: '静止軌道',
      },
      flightMinAltTitle: '航空機 最低高度',
      flightMinAltAria: '航空機最低高度プリセット',
      allPreset: 'すべて',
      customAltLabel: 'カスタム (m)',
      customAltAria: '航空機のカスタム最低高度（メートル、0〜20000）',
      renderQualityTitle: '描画品質',
      autoDegraded: (tier) => `自動低下 (${tier})`,
      qualityModes: {
        auto: '自動',
        high: '高',
        medium: '中',
        low: '低',
      },
      bloomOn: 'ブルーム 有効',
      bloomOff: 'ブルーム 無効',
      dprCap: (dpr) => `画素比 <= ${dpr}x`,
      lightingTitle: '地球ライティング',
      lightingDayNight: '昼夜リアル',
      lightingDaylight: '全面日中',
      surfaceMapTitle: '高精細ベースマップ',
      mapStyles: {
        satellite: '衛星 HD',
        hybrid: '衛星+地名',
        osm: '道路地図',
        topo: '地形図',
        dark: 'ダーク戦術',
        globe: 'オフライン',
      },
      mapStyleTooltips: {
        satellite: 'ESRI 高精細衛星画像（ズームインで最大 Z16 を自動読込）',
        hybrid: 'ESRI 高精細衛星画像＋国境・都市名ラベル表示',
        osm: 'OpenStreetMap 高精細道路・地名マップ（最大 Z16）',
        topo: 'ESRI 高精細地形図・陰影起伏・道路網（最大 Z16）',
        dark: 'ESRI ダーク戦術マップ＋地名ラベル（昼夜高コントラスト）',
        globe: 'オフライン 3D 地球儀のみ（外部タイル通信なし）',
      },
      mapZoomBadge: (z) => `HD Z${z}`,
      mapZoomIdleHint: '拡大で最大 Z16 タイルを自動読込／道路・地形・ダーク地図に切替可能',
      mapOfflineHint: 'ローカル 3D 地球儀のみ（外部マップ通信なし）',
      dataFeedTitle: 'データソース',
      dataFeedReplay: 'オフライン',
      dataFeedLive: 'ライブ接続',
      dataFeedSwitching: '切替中…',
      dataFeedReplayHint: 'オフライン用デモデータ（通信不要）',
      dataFeedLiveHint: 'ライブ取得（衛星・航空・Open Waters 船舶・地震）＋履歴記録',
      tooltips: {
        bloom: '夜景ライト・軌道・レーダーを強調する GPU ブルーム効果',
        dpr: 'デバイスピクセル比上限（内部描画解像度を制御）',
        lighting: 'UTC 太陽位置に基づく昼夜リアル表示と全面日中表示を切替',
        feed: 'オフラインデモデータとライブ公開テレメトリを切替',
      },
    },
    inspector: {
      ariaLabel: 'ターゲット詳細',
      titleStandby: 'インスペクター',
      standbyBadge: '待機中',
      standbyHelp:
        '地球上の衛星・航空機・船舶・地震波紋・海底ケーブルをクリックすると、詳細テレメトリ・航跡・高度/深度スケールや追尾ロックを表示します。',
      quickAcquire: 'クイック選択',
      quickTargets: {
        25544: { label: '国際宇宙ステーション ISS', tooltip: '国際宇宙ステーション ISS (NORAD 25544)' },
        48274: { label: '中国宇宙ステーション CSS', tooltip: '中国宇宙ステーション 天宮 CSS (NORAD 48274)' },
        20580: { label: 'ハッブル望遠鏡 HST', tooltip: 'ハッブル宇宙望遠鏡 HST (NORAD 20580)' },
      },
      lock: 'ロック',
      unlock: '解除',
      focus: '注目',
      copy: 'コピー',
      copied: '済',
      radarHere: 'レーダー',
      camLocked: '追尾ロック中',
      clearAria: '選択を解除',
      hiddenByLayerBanner: '対象レイヤーが非表示のため、追尾ロックを解除しました。',
      hiddenByFilterBanner: 'フィルター条件により対象が非表示のため、追尾ロックを解除しました。',
      restoreVisibility: '対象を再表示',
      flightTitle: '航空機テレメトリ',
      vesselTitle: '船舶テレメトリ',
      satelliteTitle: '衛星テレメトリ',
      earthquakeTitle: '地震イベント情報',
      cableTitle: '海底光ケーブル',
      callsign: 'コールサイン',
      vessel: '船名',
      name: '名称',
      icao24Id: 'ICAO24 / ID',
      mmsi: 'MMSI',
      noradId: 'NORAD ID',
      category: '種別',
      regimeGroup: '軌道 / グループ',
      altitude: '高度',
      surfaceZero: '海面 (0 m)',
      speed: '速度',
      velocity: '軌道速度',
      inclination: '軌道傾斜角',
      period: '公転周期',
      heading: '方位',
      origin: '登録国',
      coordinates: '座標',
      quakeCoordsLabel: '震央座標',
      cableCoordsLabel: 'ケーブル基準座標',
      subSatCoords: '衛星直下点',
      orbitTrack: '軌道予測',
      orbitSamples: (count) => `+90分 (${count}点)`,
      computing: '計算中...',
      updatedSecondsAgo: (s) => `${s}秒前更新`,
      updatedMinutesAgo: (m) => `${m}分前更新`,
      updatedHoursAgo: (h) => `${h}時間前更新`,
      updatedJustNow: '直前更新',
      defaultAircraft: '航空機',
      defaultVessel: '船舶',
      notAvailable: '不明',
      altitudeScaleTitle: '高度比較スケール',
      machGroundSpeedTooltip: 'ADS-B 対地速度 (GS) からの推定値（ジェット気流の追い風・向かい風の影響を受けます）',
      altitudeProfileLabel: '航跡高度・速度プロファイル',
      profileMinMaxLabel: '最小 / 最大',
      profileDeltaLabel: '高度差',
      profileAvgSpeedLabel: '平均対地速',
      profileSpanLabel: '経過',
      profileSpeedOverlay: '対地速',
      profileSpeedOverlayTooltip: '対地速度（ノット kt）破線オーバーレイの表示を切替',
      profileCollectingHint: 'ライブ記録中 — 昇降率から予測トレンドを表示（航点追加で曲線更新）',
      profileHoverHint: 'グラフにカーソルを合わせて各航点を確認',
      profilePeakBadge: '最高',
      profileNowLabel: '現在',
      orbitScaleTitle: '軌道高度スケール',
      altRefTaipei101: '台北101',
      altRefYushan: '玉山',
      altRefEverest: 'エベレスト',
      altRefCruiseBand: '民間機巡航帯 (10–12 km)',
      altRefStratosphere: '成層圏境界',
      climbLabel: '上昇',
      descentLabel: '降下',
      levelFlightLabel: '水平巡航',
      trackSummary: (pts, km) => `航跡：${pts} 点 · ${km.toLocaleString('en-US')} km`,
      projectedFlightCourse: '+15分 予測航路',
      projectedShipCourse: '+45分 予測進路',
      vesselMooredLabel: '停泊 / 錨泊中',
      squawkLabel: 'スコーク',
      aircraftTypeLabel: '機種',
      airlineLabel: '航空会社 / 運航者',
      registrationLabel: '機体登録番号',
      routeLabel: '運航路線',
      scheduleEstimatedBadge: '航速推定',
      scheduleLiveBadge: '運航時刻',
      scheduleEstimatedTooltip:
        '空港間大圏距離と対地速度から推定（AIRLABS_API_KEY 設定で公式時刻・ゲート情報を取得）',
      scheduleLiveTooltip: 'AirLabs 公式フライトスケジュールによる発着・遅延情報',
      departureLabel: '出発時刻',
      arrivalLabel: '到着予定',
      timeEstimatedPrefix: '推定',
      timeActualPrefix: '実績',
      timeScheduledPrefix: '定刻',
      remainingEtaLabel: '到着まで',
      routeProgressSummary: (flown, rem, pct) =>
        `飛行済 ${flown.toLocaleString('en-US')} km · 残り ${rem.toLocaleString('en-US')} km (${pct}%)`,
      delayMinutesLabel: (m) => `${m}分遅延`,
      earlyMinutesLabel: (m) => `${m}分早着`,
      onTimeLabel: '定刻',
      flightStatuses: {
        scheduled: '出発予定',
        'en-route': '飛行中',
        landed: '到着済',
        cancelled: '欠航',
        diverted: 'ダイバート',
      },
      destinationLabel: '目的地',
      dimensionsLabel: '全長 × 全幅',
      draughtLabel: '喫水',
      navStatusLabel: '航行状態',
      quakeLocationLabel: '震源域',
      quakeMagnitudeLabel: 'マグニチュード',
      quakeDepthLabel: '震源の深さ',
      quakeTimeLabel: '発生時刻 (UTC)',
      quakeTimeWithTzLabel: (tz) => `発生時刻 (${tz})`,
      quakeDepthScaleTitle: '震源深度スケール',
      depthShallow: '浅発地震',
      depthIntermediate: 'やや深発',
      depthDeep: '深発地震',
      crustLabel: 'モホ面',
      quakeSeverity: {
        minor: '微小',
        light: '軽微',
        moderate: '中規模',
        strong: '強震',
        major: '大地震',
        great: '巨大地震',
      },
      cableNameLabel: 'ケーブル名',
      cableLengthLabel: '総延長',
      cableRfsLabel: '運用開始 (RFS)',
      cableStatusActive: '運用中',
      cableStatusPlanned: '計画中',
      cableOwnersLabel: '所有者',
      cableSuppliersLabel: '敷設業者',
      cableLandingPointsLabel: (n) => `陸揚局 (${n} 箇所)`,
      cableSegmentsLabel: 'ルート区間数',
      cableOfflineHint: '「ライブ接続」にすると TeleGeography から所有者や陸揚局情報を自動取得します。',
      tooltips: {
        norad: 'NORAD 衛星カタログ番号（5 桁の識別子）',
        mmsi: '海上移動業務識別番号（9 桁の AIS 船舶 ID）',
        icao24: '24 ビット ICAO 航空機トランスポンダーアドレス',
        speed: '対地速度（ノット kts / 秒速 m/s）',
        regime: '軌道高度区分（LEO/MEO/GEO/HEO）とグループ',
        lock: '三人称カメラ追尾を切替（ショートカット: L、解除: Esc）',
        lockDisabledHidden: 'レイヤー表示またはフィルター解除後にロックできます',
        focus: 'ロックせずカメラをこの対象へ移動',
        copy: '対象 ID と小数 4 桁の座標をクリップボードへコピー',
        radarHere: 'この対象の座標を中心に空間レーダーを実行',
      },
    },
    radar: {
      ariaLabel: '空間レーダー検索',
      title: '空間レーダー',
      scan: 'スキャン',
      armed: '待機中',
      clear: 'クリア',
      scopeFiltered: 'フィルター適用',
      scopeAll: '全レイヤー',
      scopeTooltip: '現在のレイヤー/フィルター条件をレーダーに反映するか全レイヤー対象かを切替',
      radiusAria: '空間レーダースキャン半径（km）',
      armedHelp: '地球表面の任意の場所をクリックしてスキャンします（Esc でキャンセル）。',
      idleHelp:
        'Shift+クリック / Alt+クリック、R キー、または「スキャン」で半径内の目標を一覧表示します。',
      missedEarthHint: '地球の範囲外がクリックされました — 地球表面をクリックするか Esc でキャンセルしてください。',
      invalidCoordsError: '有効な座標を入力してください（緯度 -90..90、経度 -180..180）。',
      presets: {
        taipei: '台北',
        tokyo: '東京',
        london: 'ロンドン',
      },
      latAria: 'レーダー中心緯度',
      lonAria: 'レーダー中心経度',
      latPlaceholder: '緯度',
      lonPlaceholder: '経度',
      radiusButton: (radiusKm) => `スキャン ${radiusKm} km`,
      submitTooltip: '入力した緯度・経度を中心に空間レーダースキャンを実行',
      tabAll: '全件',
      tabFlt: '航空',
      tabShp: '船舶',
      tabSat: '衛星',
      showingOf: (shown, total) => `近い順 ${shown} / 全 ${total} 件`,
      loadMore: (remaining) => `さらに表示 (+${remaining})`,
      noContacts: (radiusKm) => `半径 ${radiusKm} km 以内にターゲットはありません。`,
      noContactsByKind: (kind, radiusKm) => {
        if (kind === 'flights') return `半径 ${radiusKm} km 以内に航空機はありません。`;
        if (kind === 'ships') return `半径 ${radiusKm} km 以内に船舶はありません。`;
        if (kind === 'satellite') return `半径 ${radiusKm} km 以内に衛星はありません。`;
        return `半径 ${radiusKm} km 以内にターゲットはありません。`;
      },
    },
    time: {
      toolbarAria: 'シミュレーション時間制御',
      speedGroupAria: '時間倍率',
      pause: '一時停止',
      resume: '再開',
      live: 'ライブ',
      history: '履歴時刻',
      historyTitle: '過去タイムスタンプ再現',
      historyUtcLabel: '対象 UTC 時刻',
      historyTimeWithTzLabel: (tz) => `対象時刻 (${tz})`,
      historyGo: '移動',
      historyLoading: 'スナップショット読込中…',
      historyQuickLabel: 'クイック移動',
      historyHualienPreset: '2024/04/03 花蓮地震 M7.4',
      historyRecordedTitle: '記録済み航跡アーカイブ',
      historyNoArchiveHint:
        '航空・船舶の記録アーカイブはまだありません。「ライブ接続」にすると実データを連続記録します。地球の昼夜・SGP4 軌道・USGS 過去地震は任意の過去時刻で再現できます。',
      historyFramesSummary: (f, s) => `記録フレーム：航空 ${f} · 船舶 ${s}`,
      historyCoveragePhysics: '昼夜・衛星：物理再現',
      historyCoverageQuakes: (n) => `USGS 地震 (24H)：${n} 件`,
      historyCoverageFlights: (avail, count, drift) =>
        avail
          ? `航空機：${count.toLocaleString('en-US')}${drift !== null && Math.abs(drift) >= 1 ? ` (差 ${drift > 0 ? '+' : ''}${drift}秒)` : ''}`
          : '航空機：この時刻の記録なし',
      historyCoverageShips: (avail, count, drift) =>
        avail
          ? `船舶：${count.toLocaleString('en-US')}${drift !== null && Math.abs(drift) >= 1 ? ` (差 ${drift > 0 ? '+' : ''}${drift}秒)` : ''}`
          : '船舶：この時刻の記録なし',
      historyInvalidTime: '有効な UTC 日時を入力してください。',
      historyRangeError: '対象 UTC 時刻は 1970-01-01 から現在 UTC 時刻の範囲内で指定してください。',
      synced: '同期中',
      hourUnit: '時間',
      minuteUnit: '分',
      secondUnit: '秒',
    },
  },
};

export function getMessages(locale: Locale): TranslationDictionary {
  return TRANSLATIONS[locale] ?? TRANSLATIONS.en;
}
