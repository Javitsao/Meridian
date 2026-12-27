export type TelemetryLayer = 'flights' | 'ships';

export type SurfaceMapStyle = 'satellite' | 'hybrid' | 'osm' | 'topo' | 'dark' | 'globe';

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

export interface FlightAirportInfo {
  iata?: string;
  icao?: string;
  city?: string;
  name?: string;
  country?: string;
  /** Airport latitude in degrees [-90, 90] (for great-circle route progress & ETA). */
  lat?: number;
  /** Airport longitude in degrees [-180, 180]. */
  lon?: number;
  /** Optional departure/arrival terminal (from live schedule API, e.g. "2"). */
  terminal?: string;
  /** Optional departure/arrival gate (from live schedule API, e.g. "C8"). */
  gate?: string;
}

export type FlightScheduleSource = 'airlabs' | 'estimated';

export type FlightOperationalStatus =
  | 'scheduled'
  | 'en-route'
  | 'landed'
  | 'cancelled'
  | 'diverted';

export interface FlightScheduleInfo {
  /** Official schedule API ('airlabs') or zero-key great-circle kinematics ('estimated'). */
  source: FlightScheduleSource;
  status?: FlightOperationalStatus;
  /** Scheduled departure timestamp (UTC epoch ms, official schedule API only). */
  departureScheduledMs?: number;
  /** Estimated departure timestamp (UTC epoch ms, official or kinematics-estimated). */
  departureEstimatedMs?: number;
  /** Actual departure timestamp (UTC epoch ms, official schedule API only). */
  departureActualMs?: number;
  /** Scheduled arrival timestamp (UTC epoch ms, official schedule API only). */
  arrivalScheduledMs?: number;
  /** Estimated arrival timestamp (UTC epoch ms, official or kinematics-estimated). */
  arrivalEstimatedMs?: number;
  /** Actual arrival timestamp (UTC epoch ms, official schedule API only). */
  arrivalActualMs?: number;
  /** Departure delay in minutes (> 0 delayed, < 0 early). */
  departureDelayMin?: number;
  /** Arrival delay in minutes (> 0 delayed, < 0 early). */
  arrivalDelayMin?: number;
  /** Great-circle total route distance (km) between origin & destination airports. */
  totalDistanceKm?: number;
  /** Great-circle distance already flown from origin (km). */
  flownDistanceKm?: number;
  /** Great-circle remaining distance to destination (km). */
  remainingDistanceKm?: number;
  /** Route completion ratio [0, 1]. */
  progressRatio?: number;
  /** Estimated time remaining to arrival in minutes (ETE). */
  remainingMinutes?: number;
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
  /** Optional rich flight ADS-B fields. */
  verticalRateMs?: number;
  baroAltitudeM?: number;
  geoAltitudeM?: number;
  squawk?: string;
  onGround?: boolean;
  aircraftType?: string;
  /** Full aircraft manufacturer + model (e.g. "Boeing 777-300ER"). */
  aircraftModel?: string;
  /** Aircraft tail number / registration (e.g. "B-16725"). */
  registration?: string;
  /** Airline or registered operator name (e.g. "EVA Air"). */
  airline?: string;
  /** 3-letter ICAO airline code (e.g. "EVA"). */
  airlineIcao?: string;
  /** 2-letter IATA airline code (e.g. "BR"). */
  airlineIata?: string;
  /** Commercial IATA flight number (e.g. "BR198"). */
  flightNumber?: string;
  /** Origin airport metadata when route is known. */
  routeOrigin?: FlightAirportInfo;
  /** Destination airport metadata when route is known. */
  routeDestination?: FlightAirportInfo;
  /** Departure/arrival schedule & route progress (official AirLabs or zero-key great-circle estimate). */
  flightSchedule?: FlightScheduleInfo;
  /** Optional rich maritime AIS fields. */
  destination?: string;
  draughtM?: number;
  lengthM?: number;
  beamM?: number;
  navStatus?: string;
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

export interface EntityTrackPoint {
  timestampMs: number;
  lat: number;
  lon: number;
  alt: number;
  heading: number;
  speed: number;
}

export interface EntityTrackResponse {
  layer: TelemetryLayer;
  entityId: number;
  source: 'recorded' | 'replay' | 'live';
  points: EntityTrackPoint[];
}

export interface SubmarineCableLandingPoint {
  id: string;
  name: string;
  country: string;
}

export interface SubmarineCableSummary {
  id: string;
  name: string;
  color: string;
  segmentCount: number;
  estimatedLengthKm: number;
  midpointLat: number;
  midpointLon: number;
  lengthLabel?: string;
  owners?: string;
  suppliers?: string;
  rfs?: string;
  isPlanned?: boolean;
  landingPoints?: SubmarineCableLandingPoint[];
  url?: string;
  notes?: string;
}

export interface SubmarineCableDetailResponse {
  id: string;
  available: boolean;
  source: DataSourceOrigin;
  name?: string;
  lengthLabel?: string;
  owners?: string;
  suppliers?: string;
  rfs?: string;
  isPlanned?: boolean;
  landingPoints?: SubmarineCableLandingPoint[];
  url?: string;
  notes?: string;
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

export interface HistoricalEarthquakesResponse extends EarthquakesResponse {
  windowStartMs: number;
  windowEndMs: number;
}

export interface HistoryLayerSnapshot {
  available: boolean;
  snapshotMs: number | null;
  driftMs: number | null;
  entities: BinaryEntityRecord[];
  index: EntityIndexEntry[];
}

export interface HistoryStatusResponse {
  hasRecordedHistory: boolean;
  recording: boolean;
  earliestMs: number | null;
  latestMs: number | null;
  flightFrameCount: number;
  shipFrameCount: number;
  maxRetentionSec: number;
  recordedTimestamps: number[];
}

export interface HistorySnapshotResponse {
  requestedMs: number;
  maxDriftMs: number;
  flights: HistoryLayerSnapshot;
  ships: HistoryLayerSnapshot;
  earthquakes: HistoricalEarthquakesResponse;
  historyRange: {
    earliestMs: number | null;
    latestMs: number | null;
  };
}

export interface ReplayStatusResponse {
  mode: ReplayMode;
  /** Effective backend telemetry mode (`live` | `replay` | `hybrid`), matching `/api/health`. */
  serverMode?: ServerMode;
  /** Active stream source currently being served (`live` or `replay`). */
  streamSource?: ReplayMode;
  /** Whether upstream public telemetry collectors are currently active. */
  upstreamEnabled?: boolean;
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
  inclinationDeg?: number;
  periodMin?: number;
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
  upstreamEnabled?: boolean;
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
  upstreamEnabled?: boolean;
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

export interface GeoTimezoneResponse {
  source: 'ip' | 'cache' | 'fallback';
  /** IANA time zone identifier detected from IP (e.g. "Asia/Taipei"), or null when offline/unavailable. */
  timeZone: string | null;
  city?: string;
  country?: string;
  countryCode?: string;
}
