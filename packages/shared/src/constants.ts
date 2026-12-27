export const EARTH_RADIUS_KM = 6371.0;
export const EARTH_RADIUS_SCENE = 100.0;

/** Radial clearances above EARTH_RADIUS_SCENE (100.0) to prevent z-fighting. */
export const EARTH_RADIUS_SURFACE_TILES = 100.03;
export const EARTH_RADIUS_CABLES = 100.08;
export const EARTH_RADIUS_SHIPS = 100.12;
export const EARTH_RADIUS_EARTHQUAKES = 100.15;
export const EARTH_RADIUS_RADAR = 100.18;
export const EARTH_RADIUS_FLIGHTS_BASE = 100.35;
export const FLIGHT_ALT_KM_SCALE = 0.05;
export const EARTH_RADIUS_CLOUDS = 100.6;
export const EARTH_RADIUS_ATMOSPHERE = 102.5;
/** Minimum free-orbit camera distance (100.22 => ~14 km above surface for street-level HD zoom). */
export const MIN_CAMERA_DISTANCE = EARTH_RADIUS_SCENE * 1.0022;

/** Default spatial radar query radius on Earth surface (km). */
export const DEFAULT_RADAR_RADIUS_KM = 500;

/** Default entity cache TTLs and rolling replay/history buffer windows. */
export const DEFAULT_FLIGHT_TTL_MS = 60_000;
export const DEFAULT_SHIP_TTL_MS = 900_000;
export const DEFAULT_REPLAY_MAX_DURATION_MS = 300_000;
/** Default server rolling live-history archive retention (6 hours). */
export const DEFAULT_HISTORY_MAX_DURATION_MS = 6 * 60 * 60 * 1000;
/** Default max timestamp drift tolerance when matching a recorded telemetry frame (5 minutes). */
export const DEFAULT_HISTORY_MAX_DRIFT_MS = 300_000;

/** Default longitude UV offset in degrees aligned with equirectangular textures. */
export const UV_LON_OFFSET_DEG = 0;

/** Supported adaptive surface basemap styles (satellite, hybrid labels, OSM streets, topo, dark tactical, offline globe). */
export const SURFACE_MAP_STYLES = Object.freeze([
  'satellite',
  'hybrid',
  'osm',
  'topo',
  'dark',
  'globe',
] as const);

export function isSurfaceMapStyle(value: unknown): value is (typeof SURFACE_MAP_STYLES)[number] {
  return (
    typeof value === 'string' &&
    (SURFACE_MAP_STYLES as readonly string[]).includes(value)
  );
}

/** Simulation speed multipliers supported by TimeScrubber. */
export const TIME_SCALE_PRESETS = Object.freeze([1, 10, 100, 1000] as const);
export type TimeScalePreset = (typeof TIME_SCALE_PRESETS)[number];

/** Little-endian ASCII "MR" (Meridian) frame header magic. */
export const BINARY_MAGIC = 0x4d52;
export const BINARY_PROTOCOL_VERSION = 1;
export const BINARY_HEADER_BYTES = 16;
export const BINARY_RECORD_BYTES = 24;

export const LAYER_CODE_FLIGHTS = 1;
export const LAYER_CODE_SHIPS = 2;

export const MAX_UINT32 = 0xffffffff;

/** Phase 4 performance auto-degradation thresholds (AC-17). */
export const AUTO_DEGRADE_FPS_THRESHOLD = 40;
export const AUTO_DEGRADE_WINDOW_MS = 5_000;
export const DEGRADED_MAX_DPR = 1.25;

export const DEFAULT_BLOOM_CONFIG = Object.freeze({
  enabled: true,
  strength: 0.42,
  radius: 0.38,
  threshold: 0.62,
} as const);

export const QUALITY_PROFILES = Object.freeze({
  high: Object.freeze({
    tier: 'high' as const,
    bloomEnabled: true,
    maxDpr: 2.0,
    textureScale: 1.0,
  }),
  medium: Object.freeze({
    tier: 'medium' as const,
    bloomEnabled: false,
    maxDpr: DEGRADED_MAX_DPR,
    textureScale: 0.75,
  }),
  low: Object.freeze({
    tier: 'low' as const,
    bloomEnabled: false,
    maxDpr: 1.0,
    textureScale: 0.5,
  }),
} as const);
