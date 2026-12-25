export type TelemetryLayer = 'flights' | 'ships';

export type ServerMode = 'live' | 'replay' | 'hybrid';

export type ReplayMode = 'live' | 'replay';

export type DataSourceOrigin = 'live' | 'cache' | 'fallback';

export interface BinaryEntityRecord {
  /** Unsigned 32-bit integer: 24-bit ICAO24 for flights, 9-digit MMSI for ships. */
  entityId: number;
  /** Latitude in degrees [-90, 90]. */
  lat: number;
  /** Longitude in degrees [-180, 180]. */
  lon: number;
  /** Altitude in meters above MSL (0 for ships). */
  alt: number;
  /** Heading in degrees clockwise from true North [0, 360). */
  heading: number;
  /** Ground speed in meters per second (>= 0). */
  speed: number;
}

export interface TelemetryFrame {
  version: number;
  layer: TelemetryLayer;
  timestampMs: number;
  entities: BinaryEntityRecord[];
}

export interface EntityMetadata {
  /** Alias matching REST schema (`id` === `entityId`). */
  id?: number;
  entityId: number;
  layer: TelemetryLayer;
  callsign: string;
  name?: string;
  originCountry?: string;
  category?: string;
  lat: number;
  lon: number;
  alt: number;
  heading: number;
  speed: number;
  lastSeenMs: number;
}

export interface EntityMetadataResponse extends EntityMetadata {
  id: number;
}

export interface EntityIndexEntry {
  entityId: number;
  callsign: string;
  name?: string;
}

export interface EntityIndexResponse {
  flights: EntityIndexEntry[];
  ships: EntityIndexEntry[];
}

export interface EarthquakesResponse {
  source: DataSourceOrigin;
  updatedAt: string;
  events: EarthquakeEvent[];
}

export interface ReplayStatusResponse {
  mode: ReplayMode;
  /** Effective backend telemetry mode (`live` | `replay` | `hybrid`), matching `/api/health`. */
  serverMode?: ServerMode;
  recording: boolean;
  frameCount: number;
  durationSec: number;
}

export interface SatelliteSummary {
  noradId: number;
  name: string;
  line1: string;
  line2: string;
  group?: string;
}

export interface CartesianPoint {
  x: number;
  y: number;
  z: number;
}

export interface GeodeticPoint {
  /** Latitude in degrees [-90, 90]. */
  lat: number;
  /** Longitude in degrees [-180, 180]. */
  lon: number;
  /** Altitude in kilometers above mean Earth radius. */
  altKm: number;
}

export interface SubsolarPoint {
  /** Subsolar latitude (solar declination) in degrees [-23.5, 23.5]. */
  lat: number;
  /** Subsolar longitude in degrees [-180, 180]. */
  lon: number;
  /** Unit direction vector in Three.js right-handed Y-up space pointing toward the Sun. */
  direction: CartesianPoint;
}

export type OrbitalRegime = 'LEO' | 'MEO' | 'GEO' | 'HEO';

export interface SatelliteTelemetry {
  noradId: number;
  name: string;
  group: string;
  regime: OrbitalRegime;
  lat: number;
  lon: number;
  altKm: number;
  velocityKmS: number;
  timestampMs: number;
}

export interface EarthquakeEvent {
  id: string;
  lat: number;
  lon: number;
  depthKm: number;
  magnitude: number;
  place: string;
  timeMs: number;
}

export interface RadarQueryResult {
  centerLat: number;
  centerLon: number;
  radiusKm: number;
  satellites: number[];
  flights: number[];
  ships: number[];
}

export type LockedTarget =
  | { kind: 'satellite'; noradId: number }
  | { kind: TelemetryLayer; entityId: number };

export interface LayerCounts {
  satellites: number;
  flights: number;
  ships: number;
  earthquakes: number;
}

export interface HealthResponse {
  status: 'ok';
  mode: ServerMode;
  uptimeSec: number;
  counts: LayerCounts;
  lastUpdated: {
    satellites: string | null;
    flights: string | null;
    ships: string | null;
    earthquakes: string | null;
  };
}

export interface WsStatusMessage {
  type: 'status';
  mode: ServerMode;
  counts: LayerCounts;
  serverTimeMs: number;
}

export type QualityTier = 'high' | 'medium' | 'low';

export type QualityOverride = 'auto' | QualityTier;

export interface QualityProfile {
  tier: QualityTier;
  bloomEnabled: boolean;
  maxDpr: number;
  textureScale: number;
}

export interface BloomConfig {
  enabled: boolean;
  strength: number;
  radius: number;
  threshold: number;
}
