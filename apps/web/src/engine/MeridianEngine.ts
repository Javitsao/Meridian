import {
  BINARY_PROTOCOL_VERSION,
  DEFAULT_RADAR_RADIUS_KM,
  EARTH_RADIUS_CABLES,
  EARTH_RADIUS_EARTHQUAKES,
  EARTH_RADIUS_SCENE,
  MIN_CAMERA_DISTANCE,
  latLonRadiusToCartesian,
  lookupAirlineByCallsign,
  type BinaryEntityRecord,
  type BloomConfig,
  type EarthquakeEvent,
  type EntityIndexEntry,
  type EntityMetadata,
  type EntityTrackPoint,
  type HistoryStatusResponse,
  type QualityOverride,
  type QualityTier,
  type SubmarineCableSummary,
  type TelemetryFrame,
  type TelemetryLayer,
  type WsStatusMessage,
} from '@meridian/shared';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  FALLBACK_SUBMARINE_CABLES_GEOJSON,
  type SubmarineCableFeatureCollection,
} from '../data/fallbackCables';
import { createFallbackEarthquakes } from '../data/fallbackEarthquakes';
import { FALLBACK_TLE_TEXT } from '../data/fallbackTle';
import { TelemetryClient, type TelemetryClientOptions } from '../network/TelemetryClient';
import { useMeridianStore, type LayerVisibility } from '../store/useMeridianStore';
import {
  DEFAULT_ENTITY_FILTERS,
  matchesCableSearch,
  matchesEarthquakeSearch,
  matchesFlightFilter,
  matchesSatelliteFilter,
  matchesShipFilter,
  type EntityFilters,
  type SearchMatchItem,
  type SearchMatchKind,
} from '../utils/entityFilters';
import {
  executeSpatialRadarQuery,
  intersectScreenPointWithEarth,
  type RadarHitKind,
  type SpatialRadarOutput,
} from '../utils/spatialRadar';
import {
  createPropagatorWorkerHandler,
  type PropagatorWorkerRequest,
  type PropagatorWorkerResponse,
} from '../workers/propagator.worker';
import { CameraController, type ControlsLike, type LockedTarget } from './CameraController';
import { Earth, type EarthOptions } from './Earth';
import { EntityTrackOverlay } from './EntityTrackOverlay';
import { FlightLayer } from './FlightLayer';
import {
  PerformanceMonitor,
  detectRecommendedQualityTier,
  type PerformanceSnapshot,
} from './PerformanceMonitor';
import { PostProcessing, type PostProcessingOptions } from './PostProcessing';
import { RadarLayer } from './RadarLayer';
import { SatelliteLayer } from './SatelliteLayer';
import { ShipLayer } from './ShipLayer';
import { StaticLayers } from './StaticLayers';
import { SurfaceTileLayer, type SurfaceTileLayerOptions } from './SurfaceTileLayer';

export type { ControlsLike, LockedTarget };

export interface RendererLike {
  domElement: HTMLCanvasElement;
  setPixelRatio(ratio: number): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  render(scene: THREE.Scene, camera: THREE.Camera): void;
  dispose(): void;
}

export interface SatelliteWorkerLike {
  onmessage: ((event: { data: PropagatorWorkerResponse }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  postMessage(message: PropagatorWorkerRequest): void;
  terminate(): void;
}

export interface MeridianEngineOptions {
  container: HTMLElement;
  onFpsSample?: (fps: number) => void;
  onFrameDelta?: (deltaMs: number) => void;
  createRenderer?: () => RendererLike;
  createControls?: (camera: THREE.PerspectiveCamera, domElement: HTMLElement) => ControlsLike;
  createWorker?: () => SatelliteWorkerLike;
  /** Optional custom TelemetryClient factory for deterministic tests. */
  createTelemetryClient?: (handlers: Pick<
    TelemetryClientOptions,
    'onFrame' | 'onStatus' | 'onConnectionChange'
  >) => TelemetryClient;
  /** Enable WebSocket + REST backend telemetry sync (default true in browser). */
  enableTelemetry?: boolean;
  /** Optional inline TLE text (skips network fetch when provided, useful in tests). */
  tleText?: string;
  /** URL for bundled TLE catalog (defaults to '/data/satellites.tle'). */
  tleUrl?: string;
  /** Optional inline submarine cables GeoJSON (skips fetch when provided). */
  cablesGeoJson?: SubmarineCableFeatureCollection;
  /** URL for bundled submarine cables GeoJSON (defaults to '/data/submarine_cables.geojson'). */
  cablesUrl?: string;
  /** Optional inline earthquake events (skips fetch when provided). */
  earthquakes?: readonly EarthquakeEvent[];
  /** Optional Earth configuration overrides. */
  earthOptions?: EarthOptions;
  /** Optional adaptive high-res satellite detail tile overrides. */
  detailTileOptions?: SurfaceTileLayerOptions;
  /** Optional initial auto-mode quality tier (defaults to device capability detection). */
  initialQualityTier?: QualityTier;
  /** Optional initial user quality override (defaults to current store value). */
  initialQualityOverride?: QualityOverride;
  /** Optional selective Bloom configuration overrides. */
  bloomOptions?: Partial<BloomConfig>;
  /** Optional post-processing pipeline factory for deterministic testing. */
  createPostProcessingPipeline?: PostProcessingOptions['createPipeline'];
  /** Optional raw devicePixelRatio override for deterministic DPR cap testing. */
  devicePixelRatio?: number;
}

export const DEFAULT_CAMERA_NEAR = 0.5;
export const DEFAULT_CAMERA_FAR = 5000;
export const DEFAULT_CAMERA_DISTANCE = EARTH_RADIUS_SCENE * 3;
const CLICK_DRAG_TOLERANCE_PX = 5;
const ORBIT_REFRESH_SIM_DELTA_MS = 10 * 60_000;
const HUD_CLOCK_SYNC_INTERVAL_MS = 250;
const RADAR_REFRESH_INTERVAL_MS = 500;
const MAX_SEARCH_MATCHES = 120;

function scoreSearchMatch(queryLower: string, fields: readonly (string | undefined)[]): number {
  let best = 3;
  for (const raw of fields) {
    if (!raw) continue;
    const val = raw.toLowerCase();
    if (val === queryLower) return 0;
    if (val.startsWith(queryLower)) {
      best = Math.min(best, 1);
    } else if (val.includes(queryLower)) {
      best = Math.min(best, 2);
    }
  }
  return best;
}

/**
 * Fallback in-process worker adapter used when Web Workers are unavailable
 * (e.g., headless test environments without a custom worker mock).
 */
export function createInlineSatelliteWorker(): SatelliteWorkerLike {
  const adapter: SatelliteWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: () => {},
    terminate: () => {
      adapter.onmessage = null;
      adapter.onerror = null;
    },
  };

  const handler = createPropagatorWorkerHandler((msg) => {
    adapter.onmessage?.({ data: msg });
  });

  adapter.postMessage = (request: PropagatorWorkerRequest) => {
    handler(request);
  };

  return adapter;
}

function createStarfieldBackground(): THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> {
  const starCount = 1200;
  const positions = new Float32Array(starCount * 3);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < starCount; i++) {
    const u = rand() * 2 - 1;
    const theta = rand() * Math.PI * 2;
    const sqrtOneMinusU2 = Math.sqrt(Math.max(0, 1 - u * u));
    const radius = 1900 + rand() * 700;
    positions[i * 3] = radius * sqrtOneMinusU2 * Math.cos(theta);
    positions[i * 3 + 1] = radius * u;
    positions[i * 3 + 2] = radius * sqrtOneMinusU2 * Math.sin(theta);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: 0xcbd5e1,
    size: 1.5,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });

  const stars = new THREE.Points(geometry, material);
  stars.name = 'meridian-starfield';
  stars.frustumCulled = false;
  return stars;
}

function buildFallbackEntityMetadata(
  layer: TelemetryLayer,
  record: BinaryEntityRecord,
  timestampMs: number,
  label?: { callsign?: string; name?: string },
): EntityMetadata {
  const callsign =
    label?.callsign ??
    (layer === 'flights'
      ? `ICAO-${record.entityId.toString(16).toUpperCase().padStart(6, '0')}`
      : `MMSI-${record.entityId}`);
  const airlineMatch = layer === 'flights' ? lookupAirlineByCallsign(callsign) : null;
  return {
    id: record.entityId,
    entityId: record.entityId,
    layer,
    callsign,
    name: label?.name,
    category: layer === 'flights' ? 'Aircraft' : 'Vessel',
    airline: airlineMatch?.ref.en,
    airlineIcao: airlineMatch?.ref.icao,
    airlineIata: airlineMatch?.ref.iata,
    flightNumber: airlineMatch?.flightNumber,
    lat: record.lat,
    lon: record.lon,
    alt: record.alt,
    heading: record.heading,
    speed: record.speed,
    lastSeenMs: timestampMs,
  };
}

export class MeridianEngine {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: RendererLike;
  public readonly controls: ControlsLike;
  public readonly cameraController: CameraController;
  public readonly earth: Earth;
  public readonly surfaceTiles: SurfaceTileLayer;
  public readonly satellites: SatelliteLayer;
  public readonly flights: FlightLayer;
  public readonly ships: ShipLayer;
  public readonly entityTrack: EntityTrackOverlay;
  public readonly staticLayers: StaticLayers;
  public readonly radarLayer: RadarLayer;
  public readonly performanceMonitor: PerformanceMonitor;
  public readonly postProcessing: PostProcessing;
  public readonly telemetryClient: TelemetryClient | null;

  private readonly container: HTMLElement;
  private readonly detailTilesExplicitEnabled?: boolean;
  private readonly starfield: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly worker: SatelliteWorkerLike;
  private readonly abortController: AbortController | null;
  private readonly devicePixelRatioOverride?: number;
  private readonly onFpsSample?: (fps: number) => void;
  private readonly onFrameDelta?: (deltaMs: number) => void;

  private rafId: number | null = null;
  private lastFrameTimeMs = 0;
  private fpsFrames = 0;
  private fpsWindowStartMs = 0;
  private disposed = false;

  private catalogLoaded = false;
  private propagationInFlight = false;
  private internalSimTimeMs: number;
  private lastFlushedSimTimeMs: number;
  private renderClockMs = 0;
  private hudSyncAccumRealMs = 0;
  private radarRefreshAccumMs = 0;
  private lastPropagatedSimTimeMs = Number.NaN;
  private lastOrbitPredictedSimTimeMs = Number.NaN;
  private syncedSelectedNoradId: number | null = null;
  private appliedFiltersRef: EntityFilters | null = null;
  private appliedQualityOverride: QualityOverride;
  private appliedQualityRevision: number;
  private appliedEffectiveDpr = 1;
  private entityIndexSyncInFlight: Promise<void> | null = null;
  private lastEntityIndexSyncRenderMs = -Infinity;
  private earthquakesSyncInFlight: Promise<void> | null = null;
  private historyStatusSyncInFlight: Promise<HistoryStatusResponse | null> | null = null;
  private tleSyncInFlight = false;
  private tleSyncPending = false;
  private geoTimezoneSynced = false;
  private geoTimezoneInFlight = false;
  private lastStatusSatelliteCount = 0;
  private hasSyncedEarthquakesOnce = false;
  private lastLiveFlightFrame: TelemetryFrame | null = null;
  private lastLiveShipFrame: TelemetryFrame | null = null;
  private lastLiveEarthquakes: EarthquakeEvent[] = [];
  private historyRequestSeq = 0;
  private lastHistoricalFetchSimTimeMs = Number.NaN;
  private lastHistoricalFetchRenderMs = -10_000;
  private storeUnsubscribe: (() => void) | null = null;

  private pointerDownPos: { x: number; y: number; button: number } | null = null;
  private readonly tmpTargetPos = new THREE.Vector3();
  private readonly tmpTargetForward = new THREE.Vector3();

  private readonly handleResize = (): void => {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.postProcessing.setSize(width, height);
    const maxDpr = this.performanceMonitor.getActiveProfile().maxDpr;
    const dpr = this.computeEffectiveDpr(maxDpr);
    this.appliedEffectiveDpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.postProcessing.setPixelRatio(dpr);
    this.satellites.setPixelRatio(dpr);
  };

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.stop();
  };

  private readonly handleContextRestored = (): void => {
    if (!this.disposed) {
      this.start();
    }
  };

  private readonly handlePointerDown = (event: Event): void => {
    if (this.disposed) return;
    const pointer = event as PointerEvent;
    this.pointerDownPos = {
      x: pointer.clientX,
      y: pointer.clientY,
      button: pointer.button ?? 0,
    };
  };

  /**
   * Click-only picking & Spatial Radar handler: verifies pointer movement <= 5px so
   * dragging OrbitControls never triggers spurious selections, and never runs on pointermove.
   */
  private readonly handlePointerUp = (event: Event): void => {
    if (this.disposed || !this.pointerDownPos) return;
    const pointer = event as PointerEvent;
    const down = this.pointerDownPos;
    this.pointerDownPos = null;

    if (down.button !== 0 || (pointer.button ?? 0) !== 0) return;

    const dragDist = Math.hypot(pointer.clientX - down.x, pointer.clientY - down.y);
    if (dragDist > CLICK_DRAG_TOLERANCE_PX) return;

    const rect =
      typeof this.renderer.domElement.getBoundingClientRect === 'function'
        ? this.renderer.domElement.getBoundingClientRect()
        : {
            left: 0,
            top: 0,
            width: Math.max(1, this.container.clientWidth),
            height: Math.max(1, this.container.clientHeight),
          };

    const localX = pointer.clientX - rect.left;
    const localY = pointer.clientY - rect.top;
    const width = Math.max(1, rect.width || this.container.clientWidth);
    const height = Math.max(1, rect.height || this.container.clientHeight);

    // Spatial Radar trigger: Shift+Click, Alt+Click, or Armed Radar Scan mode
    const store = useMeridianStore.getState();
    if (pointer.shiftKey || pointer.altKey || store.radarArmed) {
      const surfaceHit = intersectScreenPointWithEarth(localX, localY, width, height, this.camera);
      if (surfaceHit) {
        this.triggerRadarQuery(
          surfaceHit.lat,
          surfaceHit.lon,
          store.radarRadiusKm || DEFAULT_RADAR_RADIUS_KM,
        );
      } else if (store.radarArmed) {
        // Keep SCAN armed and give explicit feedback when user clicks off-globe
        store.setRadarFeedback('missed_earth');
      }
      return;
    }

    const satHit = this.satellites.pickAtScreenPoint(localX, localY, width, height, this.camera, 16);
    const flightHit = this.flights.pickAtScreenPoint(localX, localY, width, height, this.camera, 14);
    const shipHit = this.ships.pickAtScreenPoint(localX, localY, width, height, this.camera, 14);
    const quakeHit = this.staticLayers.pickEarthquakeAtScreenPoint(
      localX,
      localY,
      width,
      height,
      this.camera,
    );

    type Candidate =
      | { kind: 'satellite'; dist: number; noradId: number }
      | { kind: 'dynamic'; dist: number; layer: TelemetryLayer; entityId: number }
      | { kind: 'earthquake'; dist: number; event: EarthquakeEvent };

    const candidates: Candidate[] = [];
    if (satHit) {
      candidates.push({ kind: 'satellite', dist: satHit.distancePx, noradId: satHit.meta.noradId });
    }
    if (flightHit) {
      candidates.push({
        kind: 'dynamic',
        dist: flightHit.distancePx,
        layer: 'flights',
        entityId: flightHit.entityId,
      });
    }
    if (shipHit) {
      candidates.push({
        kind: 'dynamic',
        dist: shipHit.distancePx,
        layer: 'ships',
        entityId: shipHit.entityId,
      });
    }
    if (quakeHit) {
      candidates.push({
        kind: 'earthquake',
        dist: quakeHit.distancePx,
        event: quakeHit.event,
      });
    }

    if (candidates.length === 0) {
      const cableHit = this.staticLayers.pickCableAtScreenPoint(
        localX,
        localY,
        width,
        height,
        this.camera,
        10,
      );
      if (cableHit) {
        this.selectCable(cableHit.cable, false);
        return;
      }
      this.clearSelection();
      return;
    }

    candidates.sort((a, b) => a.dist - b.dist);
    const best = candidates[0]!;
    if (best.kind === 'satellite') {
      this.selectSatelliteByNoradId(best.noradId, false);
    } else if (best.kind === 'earthquake') {
      this.selectEarthquake(best.event, false);
    } else {
      this.selectDynamicEntity(best.layer, best.entityId, false);
    }
  };

  private readonly handleWorkerMessage = (event: { data: PropagatorWorkerResponse }): void => {
    if (this.disposed) return;
    const msg = event.data;

    switch (msg.type) {
      case 'CATALOG_LOADED': {
        this.catalogLoaded = true;
        this.satellites.setCatalog(msg.summaries);
        const state = useMeridianStore.getState();
        state.setSatelliteCount(msg.count);
        this.applyFiltersToLayers(state.filters);
        this.reconcileSelectedTargetVisibility();

        if (state.selectedNoradId !== null) {
          this.syncSelectionFromStore(state.selectedNoradId, state.simTimeMs);
        }
        this.requestPropagation(state.simTimeMs);

        if (
          this.lastStatusSatelliteCount > 0 &&
          this.lastStatusSatelliteCount !== msg.count &&
          !this.tleSyncInFlight
        ) {
          this.refreshTleFromBackend();
        }
        return;
      }

      case 'POSITIONS': {
        this.propagationInFlight = false;
        this.satellites.updatePositions(msg.positions, msg.count);
        if (
          msg.selectedTelemetry &&
          this.syncedSelectedNoradId !== null &&
          msg.selectedTelemetry.noradId === this.syncedSelectedNoradId
        ) {
          useMeridianStore.getState().setSelectedSatellite(msg.selectedTelemetry);
        }
        return;
      }

      case 'ORBIT_TRAJECTORY': {
        if (this.syncedSelectedNoradId !== msg.noradId) return;
        this.satellites.setOrbitTrajectory(msg.points, msg.sampleCount);
        const store = useMeridianStore.getState();
        store.setOrbitSampleCount(msg.sampleCount);
        if (msg.telemetry) {
          store.setSelectedSatellite(msg.telemetry);
        }
        return;
      }

      case 'ERROR': {
        this.propagationInFlight = false;
        return;
      }
    }
  };

  private readonly handleTelemetryStatus = (status: WsStatusMessage): void => {
    if (this.disposed) return;
    const store = useMeridianStore.getState();
    store.setServerMode(status.mode);
    store.setConnectionStatus(status.mode === 'replay' ? 'replay' : 'live');
    if (status.upstreamEnabled && !this.geoTimezoneSynced) {
      this.syncGeoTimezone();
    }
    this.lastStatusSatelliteCount = status.counts.satellites;
    void this.refreshHistoryStatus();
    if (!store.historicalMode) {
      void this.syncEntityIndex();
    }
    if (
      status.counts.satellites > 0 &&
      store.satelliteCount > 0 &&
      status.counts.satellites !== store.satelliteCount
    ) {
      if (this.tleSyncInFlight) {
        this.tleSyncPending = true;
      } else {
        this.refreshTleFromBackend();
      }
    }
    if (
      !store.historicalMode &&
      status.counts.earthquakes > 0 &&
      status.counts.earthquakes !== store.earthquakeCount
    ) {
      void this.syncEarthquakes();
    }
  };

  private readonly handleTelemetryConnectionChange = (
    connState: 'connecting' | 'connected' | 'offline',
  ): void => {
    if (this.disposed) return;
    const store = useMeridianStore.getState();
    if (connState === 'offline') {
      store.setConnectionStatus('offline');
    } else if (connState === 'connecting') {
      store.setConnectionStatus('connecting');
    } else {
      store.setConnectionStatus(store.serverMode === 'replay' ? 'replay' : 'live');
      void this.refreshHistoryStatus();
      if (!store.historicalMode) {
        void this.syncEntityIndex();
        if (!this.hasSyncedEarthquakesOnce) {
          void this.syncEarthquakes();
        }
      }
    }
  };

  constructor(options: MeridianEngineOptions) {
    this.container = options.container;
    this.detailTilesExplicitEnabled =
      options.detailTileOptions?.enabled !== undefined
        ? options.detailTileOptions.enabled
        : options.earthOptions?.loadExternalTextures === false
          ? false
          : undefined;
    this.devicePixelRatioOverride = options.devicePixelRatio;
    this.onFpsSample = options.onFpsSample;
    this.onFrameDelta = options.onFrameDelta;

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const initialStore = useMeridianStore.getState();
    const initialSimTimeMs = initialStore.simTimeMs;
    this.internalSimTimeMs = initialSimTimeMs;
    this.lastFlushedSimTimeMs = initialSimTimeMs;
    this.renderClockMs = typeof performance !== 'undefined' ? performance.now() : 0;

    const initialTier = options.initialQualityTier ?? detectRecommendedQualityTier();
    const initialOverride = options.initialQualityOverride ?? initialStore.qualityOverride;
    this.performanceMonitor = new PerformanceMonitor({
      initialTier,
      initialOverride,
    });
    this.appliedQualityOverride = initialOverride;
    this.appliedQualityRevision = initialStore.qualityRevision;
    const initialProfile = this.performanceMonitor.getActiveProfile();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#020617');

    this.camera = new THREE.PerspectiveCamera(
      45,
      width / height,
      DEFAULT_CAMERA_NEAR,
      DEFAULT_CAMERA_FAR,
    );
    // Initial vantage overlooking Asia-Pacific & Eurasia at distance = 3 * R (300)
    this.camera.position.set(125, 105, 252).setLength(DEFAULT_CAMERA_DISTANCE);
    this.camera.lookAt(0, 0, 0);

    this.renderer =
      options.createRenderer?.() ??
      new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
      });

    const dpr = this.computeEffectiveDpr(initialProfile.maxDpr);
    this.appliedEffectiveDpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.container.appendChild(this.renderer.domElement);

    this.postProcessing = new PostProcessing({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      width,
      height,
      pixelRatio: dpr,
      bloom: {
        ...options.bloomOptions,
        enabled:
          options.bloomOptions?.enabled !== undefined
            ? options.bloomOptions.enabled && initialProfile.bloomEnabled
            : initialProfile.bloomEnabled,
      },
      createPipeline: options.createPostProcessingPipeline,
    });

    initialStore.setQualityStatus({
      tier: initialProfile.tier,
      bloomEnabled: this.postProcessing.isBloomEnabled(),
      maxDpr: initialProfile.maxDpr,
      autoDegraded: this.performanceMonitor.isAutoDegraded(),
    });

    this.controls =
      options.createControls?.(this.camera, this.renderer.domElement) ??
      new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.2;
    this.controls.enablePan = false;
    this.controls.zoomSpeed = 0.85;
    this.controls.minDistance = MIN_CAMERA_DISTANCE;
    this.controls.maxDistance = EARTH_RADIUS_SCENE * 8;

    this.cameraController = new CameraController(this.camera, this.controls);

    this.starfield = createStarfieldBackground();
    this.scene.add(this.starfield);

    this.earth = new Earth({
      initialSimTimeMs,
      ...options.earthOptions,
    });
    this.scene.add(this.earth.group);

    this.surfaceTiles = new SurfaceTileLayer({
      mapStyle: initialStore.mapStyle,
      ...options.detailTileOptions,
      enabled:
        this.detailTilesExplicitEnabled ??
        (initialStore.mapStyle !== 'globe' &&
          (typeof navigator === 'undefined' || navigator.onLine !== false)),
    });
    this.scene.add(this.surfaceTiles.group);

    this.staticLayers = new StaticLayers({
      cablesGeoJson: options.cablesGeoJson ?? FALLBACK_SUBMARINE_CABLES_GEOJSON,
      earthquakes: options.earthquakes ?? createFallbackEarthquakes(initialSimTimeMs),
    });
    this.lastLiveEarthquakes = [...this.staticLayers.getEarthquakeEvents()];
    this.scene.add(this.staticLayers.group);
    initialStore.setCableCount(this.staticLayers.getCableCount());
    initialStore.setEarthquakeCount(this.staticLayers.getEarthquakeCount());

    this.radarLayer = new RadarLayer();
    this.scene.add(this.radarLayer.group);

    this.satellites = new SatelliteLayer(dpr);
    this.scene.add(this.satellites.group);

    this.flights = new FlightLayer();
    this.scene.add(this.flights.group);

    this.ships = new ShipLayer();
    this.scene.add(this.ships.group);

    this.entityTrack = new EntityTrackOverlay();
    this.scene.add(this.entityTrack.group);

    const telemetryHandlers = {
      onFrame: (frame: TelemetryFrame) => this.pushTelemetryFrame(frame),
      onStatus: this.handleTelemetryStatus,
      onConnectionChange: this.handleTelemetryConnectionChange,
    };

    const shouldInitTelemetry =
      options.createTelemetryClient !== undefined ||
      (options.enableTelemetry ?? (typeof window !== 'undefined' && options.tleText === undefined));

    if (shouldInitTelemetry) {
      this.telemetryClient =
        options.createTelemetryClient?.(telemetryHandlers) ??
        new TelemetryClient({
          bundledTleUrl: options.tleUrl ?? '/data/satellites.tle',
          ...telemetryHandlers,
        });
      this.telemetryClient.connect();
    } else {
      this.telemetryClient = null;
    }

    this.worker = this.initWorker(options.createWorker);
    this.worker.onmessage = this.handleWorkerMessage;
    this.worker.onerror = () => {
      this.propagationInFlight = false;
    };

    this.abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.loadTleCatalog(options.tleText, options.tleUrl ?? '/data/satellites.tle');
    if (!options.cablesGeoJson) {
      this.loadSubmarineCables(options.cablesUrl ?? '/data/submarine_cables.geojson');
    }
    if (!options.earthquakes && this.telemetryClient) {
      void this.syncEarthquakes();
    }

    this.applyFiltersToLayers(initialStore.filters);

    this.storeUnsubscribe = useMeridianStore.subscribe((next, prev) => {
      if (this.disposed) return;
      const filtersChanged = next.filters !== prev.filters;
      const layersChanged = next.layers !== prev.layers;
      const radarScopeChanged = next.radarRespectFilters !== prev.radarRespectFilters;
      const radarRadiusChanged = next.radarRadiusKm !== prev.radarRadiusKm;

      if (layersChanged) {
        this.satellites.setVisible(next.layers.satellites);
        this.flights.setVisible(next.layers.flights);
        this.ships.setVisible(next.layers.ships);
        this.staticLayers.setCablesVisible(next.layers.cables);
        this.staticLayers.setEarthquakesVisible(next.layers.earthquakes);
      }

      if (filtersChanged || layersChanged) {
        this.applyFiltersToLayers(next.filters);
        this.reconcileSelectedTargetVisibility();
      }

      const activeScan = this.radarLayer.getScanConfig();
      if (
        activeScan &&
        next.radarQuery &&
        (filtersChanged || layersChanged || radarScopeChanged || radarRadiusChanged)
      ) {
        const radiusKm = radarRadiusChanged ? next.radarRadiusKm : activeScan.radiusKm;
        if (radarRadiusChanged) {
          this.radarLayer.setScan(activeScan.centerLat, activeScan.centerLon, radiusKm);
        }
        const refreshed = this.computeRadarSnapshot(
          activeScan.centerLat,
          activeScan.centerLon,
          radiusKm,
        );
        useMeridianStore.getState().setRadarQueryOutput(refreshed, false);
      }
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.handleResize);
    }
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
  }

  private computeEffectiveDpr(maxDpr: number): number {
    const rawDpr =
      this.devicePixelRatioOverride ??
      (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? window.devicePixelRatio || 1
        : 1);
    return Math.max(0.5, Math.min(rawDpr, maxDpr));
  }

  private applyQualitySnapshot(snapshot: PerformanceSnapshot): void {
    const { profile, autoDegraded } = snapshot;
    this.postProcessing.setBloomEnabled(profile.bloomEnabled);

    const nextDpr = this.computeEffectiveDpr(profile.maxDpr);
    if (Math.abs(nextDpr - this.appliedEffectiveDpr) > 1e-4) {
      this.appliedEffectiveDpr = nextDpr;
      this.renderer.setPixelRatio(nextDpr);
      this.postProcessing.setPixelRatio(nextDpr);
      this.satellites.setPixelRatio(nextDpr);
    }

    useMeridianStore.getState().setQualityStatus({
      tier: profile.tier,
      bloomEnabled: this.postProcessing.isBloomEnabled(),
      maxDpr: profile.maxDpr,
      autoDegraded,
    });
  }

  public getEffectivePixelRatio(): number {
    return this.appliedEffectiveDpr;
  }

  public setQualityOverride(override: QualityOverride): void {
    if (this.disposed) return;
    useMeridianStore.getState().setQualityOverride(override);
    const updatedStore = useMeridianStore.getState();
    this.appliedQualityOverride = updatedStore.qualityOverride;
    this.appliedQualityRevision = updatedStore.qualityRevision;
    const snap = this.performanceMonitor.setOverride(override);
    this.applyQualitySnapshot(snap);
  }

  private initWorker(customFactory?: () => SatelliteWorkerLike): SatelliteWorkerLike {
    if (customFactory) return customFactory();
    if (typeof Worker !== 'undefined') {
      try {
        return new Worker(new URL('../workers/propagator.worker.ts', import.meta.url), {
          type: 'module',
        }) as unknown as SatelliteWorkerLike;
      } catch {
        return createInlineSatelliteWorker();
      }
    }
    return createInlineSatelliteWorker();
  }

  public async setTelemetryFeedMode(mode: 'replay' | 'hybrid'): Promise<void> {
    if (!this.telemetryClient || this.disposed) return;
    const store = useMeridianStore.getState();
    store.setFeedSwitching(true);
    try {
      const updated = await this.telemetryClient.setReplayMode(mode, {
        enableUpstream: mode !== 'replay',
      });
      if (this.disposed || !updated) return;
      const effectiveMode = updated.serverMode ?? updated.mode;
      const latestStore = useMeridianStore.getState();
      latestStore.setServerMode(effectiveMode);
      latestStore.setConnectionStatus(effectiveMode === 'replay' ? 'replay' : 'live');
      this.refreshTleFromBackend();
      if (mode !== 'replay' && !this.geoTimezoneSynced) {
        this.syncGeoTimezone();
      }
      void this.refreshHistoryStatus();
      if (!latestStore.historicalMode) {
        void this.syncEarthquakes();
        void this.syncEntityIndex();
      }
    } finally {
      if (!this.disposed) {
        useMeridianStore.getState().setFeedSwitching(false);
      }
    }
  }

  private syncGeoTimezone(): void {
    if (!this.telemetryClient || this.disposed || this.geoTimezoneInFlight) return;
    this.geoTimezoneInFlight = true;
    void this.telemetryClient
      .fetchGeoTimezone()
      .then((res) => {
        if (this.disposed || !res?.timeZone) return;
        const location =
          res.city && res.country
            ? `${res.city}, ${res.country}`
            : (res.city ?? res.country ?? null);
        useMeridianStore.getState().setDetectedTimeZone(res.timeZone, 'ip', location);
        this.geoTimezoneSynced = true;
      })
      .finally(() => {
        this.geoTimezoneInFlight = false;
      });
  }

  private refreshTleFromBackend(): void {
    if (!this.telemetryClient || this.disposed) return;
    if (this.tleSyncInFlight) {
      this.tleSyncPending = true;
      return;
    }
    this.tleSyncInFlight = true;
    this.tleSyncPending = false;
    void this.telemetryClient
      .fetchTle()
      .then(({ tleText, source }) => {
        if (this.disposed) return;
        useMeridianStore.getState().setTleSource(source);
        this.worker.postMessage({ type: 'LOAD_TLE', tleText });
      })
      .finally(() => {
        this.tleSyncInFlight = false;
        if (this.tleSyncPending && !this.disposed) {
          this.tleSyncPending = false;
          this.refreshTleFromBackend();
        }
      });
  }

  private loadTleCatalog(inlineTleText: string | undefined, tleUrl: string): void {
    if (typeof inlineTleText === 'string') {
      useMeridianStore.getState().setTleSource('bundled');
      this.worker.postMessage({ type: 'LOAD_TLE', tleText: inlineTleText });
      return;
    }

    if (this.telemetryClient) {
      this.refreshTleFromBackend();
      return;
    }

    if (typeof fetch !== 'function' || typeof window === 'undefined') {
      useMeridianStore.getState().setTleSource('fallback');
      this.worker.postMessage({ type: 'LOAD_TLE', tleText: FALLBACK_TLE_TEXT });
      return;
    }

    const signal = this.abortController?.signal;
    fetch(tleUrl, { signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        if (this.disposed) return;
        const payload = text.trim().length > 0 ? text : FALLBACK_TLE_TEXT;
        useMeridianStore.getState().setTleSource(payload === text ? 'bundled' : 'fallback');
        this.worker.postMessage({ type: 'LOAD_TLE', tleText: payload });
      })
      .catch(() => {
        if (this.disposed) return;
        useMeridianStore.getState().setTleSource('fallback');
        this.worker.postMessage({ type: 'LOAD_TLE', tleText: FALLBACK_TLE_TEXT });
      });
  }

  private loadSubmarineCables(cablesUrl: string): void {
    if (typeof fetch !== 'function' || typeof window === 'undefined') return;
    const signal = this.abortController?.signal;
    fetch(cablesUrl, { signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<SubmarineCableFeatureCollection>;
      })
      .then((geojson) => {
        if (this.disposed || !geojson || !Array.isArray(geojson.features)) return;
        this.staticLayers.setCables(geojson);
        const store = useMeridianStore.getState();
        store.setCableCount(this.staticLayers.getCableCount());
        if (store.filters.searchQuery.trim().length > 0) {
          this.applyFiltersToLayers(store.filters);
        }
      })
      .catch(() => {
        // Gracefully retain bundled FALLBACK_SUBMARINE_CABLES_GEOJSON
      });
  }

  private async syncEarthquakes(): Promise<void> {
    if (!this.telemetryClient || this.disposed) return;
    if (this.earthquakesSyncInFlight) return this.earthquakesSyncInFlight;
    const task = (async () => {
      if (!this.telemetryClient || this.disposed) return;
      const res = await this.telemetryClient.fetchEarthquakes();
      if (this.disposed || !res || res.events.length === 0) return;
      if (useMeridianStore.getState().historicalMode) return;
      this.hasSyncedEarthquakesOnce = true;
      this.lastLiveEarthquakes = [...res.events];
      this.staticLayers.setEarthquakes(res.events);
      const store = useMeridianStore.getState();
      store.setEarthquakeCount(this.staticLayers.getEarthquakeCount());
      if (store.filters.searchQuery.trim().length > 0) {
        this.applyFiltersToLayers(store.filters);
      }
    })();
    this.earthquakesSyncInFlight = task;
    try {
      await task;
    } finally {
      if (this.earthquakesSyncInFlight === task) {
        this.earthquakesSyncInFlight = null;
      }
    }
  }

  public async refreshHistoryStatus(): Promise<HistoryStatusResponse | null> {
    if (!this.telemetryClient || this.disposed) return null;
    if (this.historyStatusSyncInFlight) return this.historyStatusSyncInFlight;
    const task = (async () => {
      if (!this.telemetryClient || this.disposed) return null;
      const status = await this.telemetryClient.fetchHistoryStatus();
      if (this.disposed || !status) return null;
      useMeridianStore.getState().setHistoryStatus(status);
      return status;
    })();
    this.historyStatusSyncInFlight = task;
    try {
      return await task;
    } finally {
      if (this.historyStatusSyncInFlight === task) {
        this.historyStatusSyncInFlight = null;
      }
    }
  }

  private applyHistoricalLayerEntities(
    layer: TelemetryLayer,
    timestampMs: number,
    entities: BinaryEntityRecord[],
    index: readonly EntityIndexEntry[],
    snapInstant: boolean,
  ): void {
    const targetLayer = layer === 'flights' ? this.flights : this.ships;
    targetLayer.setEntityLabels(index);
    const frame: TelemetryFrame = {
      version: BINARY_PROTOCOL_VERSION,
      layer,
      timestampMs,
      entities,
    };
    this.applyFrameToLayer(frame, this.renderClockMs, snapInstant);
  }

  private async fetchHistoricalSnapshotAt(
    targetMs: number,
    snapInstant: boolean,
    showLoading: boolean,
  ): Promise<void> {
    if (this.disposed) return;
    const seq = ++this.historyRequestSeq;
    this.lastHistoricalFetchSimTimeMs = targetMs;
    this.lastHistoricalFetchRenderMs = this.renderClockMs;
    const store = useMeridianStore.getState();
    if (showLoading) {
      store.setHistoricalLoading(true);
    }

    try {
      if (this.telemetryClient) {
        const snapshot = await this.telemetryClient.fetchHistorySnapshot(targetMs);
        if (this.disposed || seq !== this.historyRequestSeq || !useMeridianStore.getState().historicalMode) {
          return;
        }
        if (snapshot) {
          this.applyHistoricalLayerEntities(
            'flights',
            snapshot.flights.snapshotMs ?? targetMs,
            snapshot.flights.available ? snapshot.flights.entities : [],
            snapshot.flights.index,
            snapInstant,
          );
          this.applyHistoricalLayerEntities(
            'ships',
            snapshot.ships.snapshotMs ?? targetMs,
            snapshot.ships.available ? snapshot.ships.entities : [],
            snapshot.ships.index,
            snapInstant,
          );
          this.staticLayers.setEarthquakes(snapshot.earthquakes.events);
          const latestStore = useMeridianStore.getState();
          latestStore.setEarthquakeCount(this.staticLayers.getEarthquakeCount());
          if (latestStore.filters.searchQuery.trim().length > 0) {
            this.applyFiltersToLayers(latestStore.filters);
          }
          latestStore.setHistoryCoverage({
            requestedMs: snapshot.requestedMs,
            flightsAvailable: snapshot.flights.available,
            flightsSnapshotMs: snapshot.flights.snapshotMs,
            flightCount: snapshot.flights.entities.length,
            shipsAvailable: snapshot.ships.available,
            shipsSnapshotMs: snapshot.ships.snapshotMs,
            shipCount: snapshot.ships.entities.length,
            earthquakeSource: snapshot.earthquakes.source,
            earthquakeCount: snapshot.earthquakes.events.length,
          });
          return;
        }
      }

      // Honest offline fallback: clear live flights/ships rather than showing present-day or synthetic traffic
      this.applyHistoricalLayerEntities('flights', targetMs, [], [], snapInstant);
      this.applyHistoricalLayerEntities('ships', targetMs, [], [], snapInstant);
      const localQuakes = this.lastLiveEarthquakes.filter(
        (ev) => ev.timeMs >= targetMs - 86_400_000 && ev.timeMs <= targetMs,
      );
      this.staticLayers.setEarthquakes(localQuakes);
      const latestStore = useMeridianStore.getState();
      latestStore.setEarthquakeCount(localQuakes.length);
      latestStore.setHistoryCoverage({
        requestedMs: targetMs,
        flightsAvailable: false,
        flightsSnapshotMs: null,
        flightCount: 0,
        shipsAvailable: false,
        shipsSnapshotMs: null,
        shipCount: 0,
        earthquakeSource: 'fallback',
        earthquakeCount: localQuakes.length,
      });
    } finally {
      if (!this.disposed && seq === this.historyRequestSeq) {
        useMeridianStore.getState().setHistoricalLoading(false);
      }
    }
  }

  /**
   * Jump the entire globe to a specific historical UTC timestamp:
   * real astronomical Day/Night Earth, real SGP4 orbits, real USGS historical earthquakes,
   * and real recorded flights/ships when archived (never synthetic demo placeholders).
   */
  public async seekHistoricalTime(
    targetMs: number,
    options?: {
      pause?: boolean;
      focusLat?: number;
      focusLon?: number;
      focusDistance?: number;
      ensureLayer?: keyof LayerVisibility;
    },
  ): Promise<void> {
    if (this.disposed || !Number.isFinite(targetMs)) return;
    const safeTargetMs = Math.round(targetMs);
    const store = useMeridianStore.getState();
    store.enterHistoricalTime(safeTargetMs, options);
    if (options?.ensureLayer && !store.layers[options.ensureLayer]) {
      store.setLayerVisible(options.ensureLayer, true);
    }
    if (
      typeof options?.focusLat === 'number' &&
      Number.isFinite(options.focusLat) &&
      typeof options?.focusLon === 'number' &&
      Number.isFinite(options.focusLon)
    ) {
      if (this.cameraController.isLocked()) {
        this.unlockCamera();
      }
      const pt = latLonRadiusToCartesian(options.focusLat, options.focusLon, EARTH_RADIUS_SCENE);
      this.cameraController.focusOnPosition(
        new THREE.Vector3(pt.x, pt.y, pt.z),
        options.focusDistance ?? 138,
      );
    }
    this.internalSimTimeMs = safeTargetMs;
    this.lastFlushedSimTimeMs = safeTargetMs;
    this.hudSyncAccumRealMs = 0;

    if (this.catalogLoaded) {
      this.propagationInFlight = false;
      this.requestPropagation(safeTargetMs);
      const selectedIdx = this.satellites.getSelectedIndex();
      if (selectedIdx !== null) {
        this.requestOrbitPrediction(selectedIdx, safeTargetMs);
      }
    }

    void this.refreshHistoryStatus();
    await this.fetchHistoricalSnapshotAt(safeTargetMs, true, true);
  }

  /**
   * Exit historical point-in-time mode and snap immediately back to real-time LIVE telemetry.
   */
  public returnToLive(nowMs = Date.now()): void {
    if (this.disposed) return;
    const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
    this.historyRequestSeq += 1;
    this.lastHistoricalFetchSimTimeMs = Number.NaN;

    const wasHistorical = useMeridianStore.getState().historicalMode;
    useMeridianStore.getState().resetToLiveTime(safeNow);
    this.internalSimTimeMs = safeNow;
    this.lastFlushedSimTimeMs = safeNow;
    this.hudSyncAccumRealMs = 0;

    if (wasHistorical) {
      if (this.lastLiveFlightFrame) {
        this.applyFrameToLayer(this.lastLiveFlightFrame, this.renderClockMs, true);
      }
      if (this.lastLiveShipFrame) {
        this.applyFrameToLayer(this.lastLiveShipFrame, this.renderClockMs, true);
      }
      if (this.lastLiveEarthquakes.length > 0) {
        this.staticLayers.setEarthquakes(this.lastLiveEarthquakes);
        const latestStore = useMeridianStore.getState();
        latestStore.setEarthquakeCount(this.staticLayers.getEarthquakeCount());
        if (latestStore.filters.searchQuery.trim().length > 0) {
          this.applyFiltersToLayers(latestStore.filters);
        }
      }
      void this.syncEntityIndex();
      void this.syncEarthquakes();
    }
  }

  private async syncEntityIndex(): Promise<void> {
    if (!this.telemetryClient || this.disposed) return;
    if (this.entityIndexSyncInFlight) return this.entityIndexSyncInFlight;
    this.lastEntityIndexSyncRenderMs = this.renderClockMs;
    const task = (async () => {
      if (!this.telemetryClient || this.disposed) return;
      const index = await this.telemetryClient.fetchEntityIndex();
      if (this.disposed || !index || useMeridianStore.getState().historicalMode) return;
      this.flights.setEntityLabels(index.flights);
      this.ships.setEntityLabels(index.ships);
      this.applyFiltersToLayers(useMeridianStore.getState().filters);
    })();
    this.entityIndexSyncInFlight = task;
    try {
      await task;
    } finally {
      if (this.entityIndexSyncInFlight === task) {
        this.entityIndexSyncInFlight = null;
      }
    }
  }

  private applyFiltersToLayers(filters: EntityFilters): void {
    this.appliedFiltersRef = filters;

    const visibleSatellites = this.satellites.applyFilters(filters);
    const visibleFlights = this.flights.setFilterPredicate((rec, label) =>
      matchesFlightFilter(rec, label, filters),
    );
    const visibleShips = this.ships.setFilterPredicate((rec, label) =>
      matchesShipFilter(rec, label, filters),
    );

    const store = useMeridianStore.getState();
    store.setVisibleCounts({
      satellites: visibleSatellites,
      flights: visibleFlights,
      ships: visibleShips,
    });

    const query = filters.searchQuery.trim();
    if (query.length === 0) {
      if (
        store.searchMatches.length > 0 ||
        store.searchTotalCount > 0 ||
        store.unfilteredSearchCount > 0
      ) {
        store.setSearchMatches([], 0, 0);
      }
      return;
    }

    const queryLower = query.toLowerCase();
    const layers = store.layers;

    interface ScoredMatch {
      item: SearchMatchItem;
      score: number;
    }

    const scoredSats: ScoredMatch[] = [];
    if (layers.satellites) {
      for (const noradId of this.satellites.getVisibleNoradIds()) {
        const idx = this.satellites.getIndexByNoradId(noradId);
        const meta = idx !== undefined ? this.satellites.getSatelliteMeta(idx) : undefined;
        if (!meta) continue;
        scoredSats.push({
          item: {
            kind: 'satellite',
            id: meta.noradId,
            label: meta.name,
            detail: `${meta.noradId}`,
          },
          score: scoreSearchMatch(queryLower, [meta.name, String(meta.noradId), meta.group]),
        });
      }
    }

    const scoredFlights: ScoredMatch[] = [];
    if (layers.flights) {
      for (const entityId of this.flights.getVisibleEntityIds()) {
        const rec = this.flights.getEntityRecord(entityId);
        const label = this.flights.getEntityLabel(entityId);
        const hex = entityId.toString(16).toUpperCase().padStart(6, '0');
        const displayLabel = label?.callsign || label?.name || `ICAO-${hex}`;
        scoredFlights.push({
          item: {
            kind: 'flights',
            id: entityId,
            label: displayLabel,
            detail: rec ? `${Math.round(rec.alt).toLocaleString('en-US')} m` : hex,
          },
          score: scoreSearchMatch(queryLower, [
            label?.callsign,
            label?.name,
            hex,
            `icao-${hex}`,
            String(entityId),
          ]),
        });
      }
    }

    const scoredShips: ScoredMatch[] = [];
    if (layers.ships) {
      for (const entityId of this.ships.getVisibleEntityIds()) {
        const label = this.ships.getEntityLabel(entityId);
        const displayLabel = label?.name || label?.callsign || `MMSI-${entityId}`;
        scoredShips.push({
          item: {
            kind: 'ships',
            id: entityId,
            label: displayLabel,
            detail: String(entityId),
          },
          score: scoreSearchMatch(queryLower, [
            label?.name,
            label?.callsign,
            String(entityId),
            `mmsi-${entityId}`,
          ]),
        });
      }
    }

    const scoredCables: ScoredMatch[] = [];
    if (layers.cables) {
      for (const cable of this.staticLayers.getCableSummaries()) {
        if (!matchesCableSearch(cable, query)) continue;
        scoredCables.push({
          item: {
            kind: 'cables',
            id: cable.id,
            label: cable.name,
            detail: cable.lengthLabel || `~${cable.estimatedLengthKm.toLocaleString('en-US')} km`,
          },
          score: scoreSearchMatch(queryLower, [cable.name, cable.id]),
        });
      }
    }

    const scoredEarthquakes: ScoredMatch[] = [];
    if (layers.earthquakes) {
      for (const eq of this.staticLayers.getEarthquakeEvents()) {
        if (!matchesEarthquakeSearch(eq, query)) continue;
        scoredEarthquakes.push({
          item: {
            kind: 'earthquakes',
            id: eq.id,
            label: eq.place,
            detail: `M ${eq.magnitude.toFixed(1)}`,
          },
          score: scoreSearchMatch(queryLower, [eq.place, `m${eq.magnitude.toFixed(1)}`, eq.id]),
        });
      }
    }

    const totalMatched =
      scoredSats.length +
      scoredFlights.length +
      scoredShips.length +
      scoredCables.length +
      scoredEarthquakes.length;

    // Sort globally by match quality (exact > prefix > substring) while preserving balanced layer representation
    const cmp = (a: ScoredMatch, b: ScoredMatch) =>
      a.score - b.score ||
      a.item.label.localeCompare(b.item.label) ||
      String(a.item.id).localeCompare(String(b.item.id));
    scoredSats.sort(cmp);
    scoredFlights.sort(cmp);
    scoredShips.sort(cmp);
    scoredCables.sort(cmp);
    scoredEarthquakes.sort(cmp);

    const exactOrPrefix = [
      ...scoredEarthquakes,
      ...scoredCables,
      ...scoredFlights,
      ...scoredShips,
      ...scoredSats,
    ]
      .filter((m) => m.score <= 1)
      .sort(cmp);
    const substringBuckets = [
      scoredEarthquakes.filter((m) => m.score > 1),
      scoredCables.filter((m) => m.score > 1),
      scoredFlights.filter((m) => m.score > 1),
      scoredShips.filter((m) => m.score > 1),
      scoredSats.filter((m) => m.score > 1),
    ];

    const matches: SearchMatchItem[] = [];
    const seen = new Set<string>();
    const pushItem = (item: SearchMatchItem) => {
      if (matches.length >= MAX_SEARCH_MATCHES) return;
      const key = `${item.kind}-${item.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      matches.push(item);
    };

    for (const m of exactOrPrefix) {
      if (matches.length >= MAX_SEARCH_MATCHES) break;
      pushItem(m.item);
    }

    const remaining = MAX_SEARCH_MATCHES - matches.length;
    if (remaining > 0) {
      const nonEmptyBuckets = substringBuckets.filter((b) => b.length > 0);
      const perLayerQuota = Math.max(1, Math.floor(remaining / Math.max(1, nonEmptyBuckets.length)));
      for (const bucket of nonEmptyBuckets) {
        for (const m of bucket.slice(0, perLayerQuota)) pushItem(m.item);
      }
      for (const bucket of nonEmptyBuckets) {
        for (const m of bucket.slice(perLayerQuota)) {
          if (matches.length >= MAX_SEARCH_MATCHES) break;
          pushItem(m.item);
        }
      }
    }

    let unfilteredCount = totalMatched;
    if (totalMatched === 0) {
      const searchOnlyFilters: EntityFilters = {
        ...DEFAULT_ENTITY_FILTERS,
        searchQuery: query,
      };
      let countAll = 0;
      for (const sat of this.satellites.getCatalog()) {
        if (matchesSatelliteFilter(sat, searchOnlyFilters)) countAll += 1;
      }
      for (const rec of this.flights.getCurrentRecords()) {
        if (matchesFlightFilter(rec, this.flights.getEntityLabel(rec.entityId), searchOnlyFilters)) {
          countAll += 1;
        }
      }
      for (const rec of this.ships.getCurrentRecords()) {
        if (matchesShipFilter(rec, this.ships.getEntityLabel(rec.entityId), searchOnlyFilters)) {
          countAll += 1;
        }
      }
      for (const cable of this.staticLayers.getCableSummaries()) {
        if (matchesCableSearch(cable, query)) countAll += 1;
      }
      for (const eq of this.staticLayers.getEarthquakeEvents()) {
        if (matchesEarthquakeSearch(eq, query)) countAll += 1;
      }
      unfilteredCount = countAll;
    }

    store.setSearchMatches(matches, totalMatched, unfilteredCount);
  }

  private reconcileSelectedTargetVisibility(): void {
    const store = useMeridianStore.getState();

    if (store.selectedNoradId !== null) {
      if (!store.layers.satellites) {
        if (this.cameraController.isLocked() || store.lockedTarget !== null) {
          this.unlockCamera();
        }
        store.setSelectedTargetHiddenReason('layer');
        return;
      }
      if (this.catalogLoaded && !this.satellites.isNoradVisible(store.selectedNoradId)) {
        if (this.cameraController.isLocked() || store.lockedTarget !== null) {
          this.unlockCamera();
        }
        store.setSelectedTargetHiddenReason('filter');
        return;
      }
      if (store.selectedTargetHiddenReason !== null) {
        store.setSelectedTargetHiddenReason(null);
      }
      return;
    }

    if (store.selectedEntityKey !== null) {
      const { layer, entityId } = store.selectedEntityKey;
      const layerEnabled = layer === 'flights' ? store.layers.flights : store.layers.ships;
      if (!layerEnabled) {
        if (this.cameraController.isLocked() || store.lockedTarget !== null) {
          this.unlockCamera();
        }
        store.setSelectedTargetHiddenReason('layer');
        return;
      }
      const targetLayer = layer === 'flights' ? this.flights : this.ships;
      if (targetLayer.getEntityRecord(entityId) && !targetLayer.isEntityVisible(entityId)) {
        if (this.cameraController.isLocked() || store.lockedTarget !== null) {
          this.unlockCamera();
        }
        store.setSelectedTargetHiddenReason('filter');
        return;
      }
      if (store.selectedTargetHiddenReason !== null) {
        store.setSelectedTargetHiddenReason(null);
      }
    }
  }

  public restoreSelectedTargetVisibility(): void {
    if (this.disposed) return;
    const store = useMeridianStore.getState();
    if (store.selectedNoradId !== null) {
      if (!store.layers.satellites) store.setLayerVisible('satellites', true);
      if (this.catalogLoaded && !this.satellites.isNoradVisible(store.selectedNoradId)) {
        store.setSatelliteGroupFilter('ALL');
        if (store.filters.searchQuery.trim().length > 0) {
          store.setSearchQuery('');
        }
      }
    } else if (store.selectedEntityKey !== null) {
      const { layer, entityId } = store.selectedEntityKey;
      if (!store.layers[layer]) store.setLayerVisible(layer, true);
      const targetLayer = layer === 'flights' ? this.flights : this.ships;
      if (!targetLayer.isEntityVisible(entityId)) {
        if (layer === 'flights' && store.filters.minFlightAltitudeM > 0) {
          store.setMinFlightAltitudeM(0);
        }
        if (store.filters.searchQuery.trim().length > 0) {
          store.setSearchQuery('');
        }
      }
    }
    this.reconcileSelectedTargetVisibility();
  }

  public focusSelectedTarget(): boolean {
    if (this.disposed) return false;
    const store = useMeridianStore.getState();
    if (store.selectedNoradId !== null) {
      const idx = this.satellites.getIndexByNoradId(store.selectedNoradId);
      if (idx === undefined) return false;
      const pos = this.satellites.getSatellitePosition(idx);
      if (!pos) return false;
      this.cameraController.focusOnPosition(pos);
      return true;
    }
    if (store.selectedEntityKey !== null) {
      const targetLayer =
        store.selectedEntityKey.layer === 'flights' ? this.flights : this.ships;
      const pos = targetLayer.getEntityPosition(store.selectedEntityKey.entityId);
      if (!pos) return false;
      const curDist = this.camera.position.length();
      const targetDist = curDist > 135 ? 128 : curDist;
      this.cameraController.focusOnPosition(pos, targetDist);
      return true;
    }
    if (store.selectedEarthquake !== null) {
      const eq = store.selectedEarthquake;
      const p = latLonRadiusToCartesian(eq.lat, eq.lon, EARTH_RADIUS_EARTHQUAKES);
      const curDist = this.camera.position.length();
      const targetDist = curDist > 135 ? 122 : curDist;
      this.cameraController.focusOnPosition(new THREE.Vector3(p.x, p.y, p.z), targetDist);
      return true;
    }
    if (store.selectedCable !== null) {
      const c = store.selectedCable;
      const p = latLonRadiusToCartesian(c.midpointLat, c.midpointLon, EARTH_RADIUS_CABLES);
      const curDist = this.camera.position.length();
      const targetDist = curDist > 180 ? 165 : curDist;
      this.cameraController.focusOnPosition(new THREE.Vector3(p.x, p.y, p.z), targetDist);
      return true;
    }
    return false;
  }

  public nudgeCameraOrbit(deltaAzimuthRad: number, deltaPolarRad: number): void {
    if (this.disposed) return;
    this.cameraController.nudgeOrbit(deltaAzimuthRad, deltaPolarRad);
  }

  public nudgeCameraZoom(scaleFactor: number): void {
    if (this.disposed) return;
    this.cameraController.nudgeZoom(scaleFactor);
  }

  /**
   * Push a decoded binary TelemetryFrame into FlightLayer or ShipLayer and sync counts.
   * While viewing a historical point in time, incoming live frames are cached for instant
   * LIVE restoration without overwriting the historical scene.
   */
  public pushTelemetryFrame(
    frame: TelemetryFrame,
    receiveTimeMs: number = this.renderClockMs,
  ): void {
    if (this.disposed) return;

    if (frame.layer === 'flights') {
      this.lastLiveFlightFrame = frame;
    } else if (frame.layer === 'ships') {
      this.lastLiveShipFrame = frame;
    }

    if (useMeridianStore.getState().historicalMode) {
      return;
    }

    this.applyFrameToLayer(frame, receiveTimeMs, false);

    // Refresh entity callsign/vessel-name index automatically when newly ingested live entities lack labels
    if (
      this.telemetryClient &&
      frame.entities.length > 0 &&
      this.renderClockMs - this.lastEntityIndexSyncRenderMs >= 5_000
    ) {
      const targetLayer = frame.layer === 'flights' ? this.flights : this.ships;
      const sampleStep = Math.max(1, Math.floor(frame.entities.length / 8));
      let hasUnlabeled = false;
      for (let i = 0; i < frame.entities.length; i += sampleStep) {
        if (!targetLayer.getEntityLabel(frame.entities[i]!.entityId)) {
          hasUnlabeled = true;
          break;
        }
      }
      if (hasUnlabeled) {
        void this.syncEntityIndex();
      }
    }
  }

  private applyFrameToLayer(
    frame: TelemetryFrame,
    receiveTimeMs: number,
    snapInstant: boolean,
  ): void {
    const store = useMeridianStore.getState();
    if (frame.layer === 'flights') {
      if (snapInstant) {
        this.flights.pushFrame(frame, receiveTimeMs);
      }
      this.flights.pushFrame(frame, receiveTimeMs);
      store.setFlightCount(frame.entities.length);
      store.setVisibleCounts({ flights: this.flights.getActiveCount() });
    } else if (frame.layer === 'ships') {
      if (snapInstant) {
        this.ships.pushFrame(frame, receiveTimeMs);
      }
      this.ships.pushFrame(frame, receiveTimeMs);
      store.setShipCount(frame.entities.length);
      store.setVisibleCounts({ ships: this.ships.getActiveCount() });
    }

    if (store.filters.searchQuery.trim().length > 0) {
      this.applyFiltersToLayers(store.filters);
    }

    // Refresh coordinates & 3D trajectory of currently selected dynamic entity if included in this snapshot
    const key = store.selectedEntityKey;
    if (key && key.layer === frame.layer) {
      const layer = frame.layer === 'flights' ? this.flights : this.ships;
      const updated = layer.getEntityRecord(key.entityId);
      if (updated && store.selectedEntity) {
        store.setSelectedEntity({
          ...store.selectedEntity,
          lat: updated.lat,
          lon: updated.lon,
          alt: updated.alt,
          heading: updated.heading,
          speed: updated.speed,
          lastSeenMs: frame.timestampMs,
        });
        store.appendSelectedEntityTrackPoint({
          timestampMs: frame.timestampMs,
          lat: updated.lat,
          lon: updated.lon,
          alt: updated.alt,
          heading: updated.heading,
          speed: updated.speed,
        });
        this.entityTrack.updateTrack(
          frame.layer,
          useMeridianStore.getState().selectedEntityTrack,
          updated,
        );
      }
    }
  }

  /**
   * Execute a 500 km (or custom radius) Spatial Radar Query centered at `(lat, lon)`,
   * draw the geodesic surface scan ring, and publish results to `useMeridianStore`.
   */
  public triggerRadarQuery(
    centerLat: number,
    centerLon: number,
    radiusKm: number = useMeridianStore.getState().radarRadiusKm || DEFAULT_RADAR_RADIUS_KM,
  ): SpatialRadarOutput {
    useMeridianStore.getState().setRadarRadiusKm(radiusKm);
    this.radarLayer.setScan(centerLat, centerLon, radiusKm);
    this.radarRefreshAccumMs = 0;
    const output = this.computeRadarSnapshot(centerLat, centerLon, radiusKm);
    useMeridianStore.getState().setRadarQueryOutput(output);
    return output;
  }

  private computeRadarSnapshot(
    centerLat: number,
    centerLon: number,
    radiusKm: number,
  ): SpatialRadarOutput {
    const state = useMeridianStore.getState();
    const respectFilters = state.radarRespectFilters;
    const satInputs =
      !respectFilters || state.layers.satellites
        ? this.satellites.getRadarInputs(respectFilters)
        : [];
    const flightInputs =
      !respectFilters || state.layers.flights
        ? this.flights.getRadarInputs(respectFilters)
        : [];
    const shipInputs =
      !respectFilters || state.layers.ships
        ? this.ships.getRadarInputs(respectFilters)
        : [];

    return executeSpatialRadarQuery({
      centerLat,
      centerLon,
      radiusKm,
      satellites: satInputs,
      flights: flightInputs,
      ships: shipInputs,
    });
  }

  public clearRadarQuery(): void {
    if (this.disposed) return;
    this.radarLayer.clearScan();
    useMeridianStore.getState().clearRadarQuery();
  }

  /**
   * Lock the camera onto the currently selected satellite, flight, or ship.
   */
  public lockSelectedTarget(): boolean {
    if (this.disposed) return false;
    const store = useMeridianStore.getState();
    if (store.selectedTargetHiddenReason !== null) {
      return false;
    }
    let target: LockedTarget | null = null;
    if (store.selectedNoradId !== null) {
      target = { kind: 'satellite', noradId: store.selectedNoradId };
    } else if (store.selectedEntityKey !== null) {
      target = {
        kind: store.selectedEntityKey.layer,
        entityId: store.selectedEntityKey.entityId,
      };
    }
    if (!target) return false;

    store.lockTarget(target);
    this.cameraController.lock(target);
    return true;
  }

  public unlockCamera(): void {
    if (this.disposed) return;
    this.cameraController.unlock();
    useMeridianStore.getState().unlockCamera();
  }

  public toggleLockSelected(): boolean {
    if (this.disposed) return false;
    if (useMeridianStore.getState().lockedTarget !== null || this.cameraController.isLocked()) {
      this.unlockCamera();
      return false;
    }
    return this.lockSelectedTarget();
  }

  private resolveLockedTargetPose(
    target: LockedTarget,
  ): { position: THREE.Vector3; forward: THREE.Vector3 | null } | null {
    if (target.kind === 'satellite') {
      const idx = this.satellites.getIndexByNoradId(target.noradId);
      if (idx === undefined) return null;
      const pos = this.satellites.getSatellitePosition(idx, this.tmpTargetPos);
      if (!pos) return null;
      return { position: pos, forward: null };
    }

    const layer = target.kind === 'flights' ? this.flights : this.ships;
    const pos = layer.getEntityPosition(target.entityId, this.tmpTargetPos);
    if (!pos) return null;
    const forward = layer.getEntityForward(target.entityId, this.tmpTargetForward);
    return { position: pos, forward };
  }

  private requestPropagation(simTimeMs: number): void {
    if (this.disposed || !this.catalogLoaded || this.propagationInFlight) return;
    this.propagationInFlight = true;
    this.lastPropagatedSimTimeMs = simTimeMs;
    this.worker.postMessage({
      type: 'PROPAGATE',
      timestampMs: simTimeMs,
      selectedIndex: this.satellites.getSelectedIndex(),
    });
  }

  private requestOrbitPrediction(index: number, simTimeMs: number): void {
    if (this.disposed || !this.catalogLoaded) return;
    this.lastOrbitPredictedSimTimeMs = simTimeMs;
    this.worker.postMessage({
      type: 'PREDICT_ORBIT',
      index,
      timestampMs: simTimeMs,
      durationMin: 90,
      steps: 180,
    });
  }

  private syncSelectionFromStore(noradId: number | null, simTimeMs: number): void {
    if (noradId === this.syncedSelectedNoradId) return;
    this.syncedSelectedNoradId = noradId;

    if (noradId === null) {
      this.satellites.selectByIndex(null);
      this.lastOrbitPredictedSimTimeMs = Number.NaN;
      return;
    }

    const meta = this.satellites.selectByNoradId(noradId);
    if (!meta) return;
    this.flights.setSelectedEntityId(null);
    this.ships.setSelectedEntityId(null);
    this.requestOrbitPrediction(meta.index, simTimeMs);
    this.propagationInFlight = false;
    this.requestPropagation(simTimeMs);
  }

  /**
   * Programmatically select a satellite by NORAD ID (e.g. ISS 25544),
   * trigger its 90-minute predicted orbit, and optionally orient the camera
   * toward the satellite's hemisphere while preserving free OrbitControls.
   */
  public selectSatelliteByNoradId(noradId: number, focusCamera = false): boolean {
    if (this.disposed || !this.catalogLoaded) return false;
    const preStore = useMeridianStore.getState();
    if (focusCamera) {
      if (!preStore.layers.satellites) {
        preStore.setLayerVisible('satellites', true);
      }
      if (!this.satellites.isNoradVisible(noradId)) {
        if (preStore.filters.satelliteGroup !== 'ALL') {
          preStore.setSatelliteGroupFilter('ALL');
        }
        if (useMeridianStore.getState().filters.searchQuery.trim().length > 0 && !this.satellites.isNoradVisible(noradId)) {
          useMeridianStore.getState().setSearchQuery('');
        }
      }
    }
    const meta = this.satellites.selectByNoradId(noradId);
    if (!meta) return false;

    if (this.cameraController.isLocked()) {
      this.cameraController.unlock();
    }
    this.flights.setSelectedEntityId(null);
    this.ships.setSelectedEntityId(null);
    this.entityTrack.clear();
    this.staticLayers.setSelectedCableId(null);
    this.staticLayers.setSelectedEarthquakeId(null);

    const store = useMeridianStore.getState();
    const activeSimTimeMs = this.syncInternalClockFromStore(store.simTimeMs);
    this.syncedSelectedNoradId = noradId;
    store.selectNoradId(noradId);
    this.reconcileSelectedTargetVisibility();

    this.requestOrbitPrediction(meta.index, activeSimTimeMs);
    this.propagationInFlight = false;
    this.requestPropagation(activeSimTimeMs);

    if (focusCamera) {
      const satPos = this.satellites.getSatellitePosition(meta.index);
      if (satPos) {
        this.cameraController.focusOnPosition(satPos);
      }
    }

    return true;
  }

  /**
   * Select an active flight or ship entity, highlight its InstancedMesh marker,
   * populate immediate Inspector telemetry, and asynchronously hydrate metadata from REST.
   */
  public selectDynamicEntity(
    layer: TelemetryLayer,
    entityId: number,
    focusCamera = false,
  ): boolean {
    if (this.disposed) return false;
    const targetLayer = layer === 'flights' ? this.flights : this.ships;
    const record = targetLayer.getEntityRecord(entityId);
    if (!record) return false;

    if (focusCamera) {
      const preStore = useMeridianStore.getState();
      if (!preStore.layers[layer]) {
        preStore.setLayerVisible(layer, true);
      }
      if (
        layer === 'flights' &&
        preStore.filters.minFlightAltitudeM > 0 &&
        record.alt < preStore.filters.minFlightAltitudeM
      ) {
        preStore.setMinFlightAltitudeM(0);
      }
      if (
        useMeridianStore.getState().filters.searchQuery.trim().length > 0 &&
        !targetLayer.isEntityVisible(entityId)
      ) {
        useMeridianStore.getState().setSearchQuery('');
      }
    }

    if (this.cameraController.isLocked()) {
      this.cameraController.unlock();
    }

    this.syncedSelectedNoradId = null;
    this.satellites.selectByIndex(null);
    this.lastOrbitPredictedSimTimeMs = Number.NaN;
    this.staticLayers.setSelectedCableId(null);
    this.staticLayers.setSelectedEarthquakeId(null);

    this.flights.setSelectedEntityId(layer === 'flights' ? entityId : null);
    this.ships.setSelectedEntityId(layer === 'ships' ? entityId : null);

    const label = targetLayer.getEntityLabel(entityId);
    const initialMeta = buildFallbackEntityMetadata(layer, record, this.internalSimTimeMs, label);
    useMeridianStore.getState().selectDynamicEntity(layer, entityId, initialMeta);
    this.reconcileSelectedTargetVisibility();

    // Immediately show projected 3D course + vertical altitude drop-line while backend track hydrates
    this.entityTrack.updateTrack(layer, useMeridianStore.getState().selectedEntityTrack, record);

    if (focusCamera) {
      const pos = targetLayer.getEntityPosition(entityId);
      if (pos) {
        const curDist = this.camera.position.length();
        this.cameraController.focusOnPosition(pos, curDist > 135 ? 128 : curDist);
      }
    }

    if (this.telemetryClient) {
      const includeHistory = useMeridianStore.getState().historicalMode;
      void this.telemetryClient
        .fetchEntityMetadata(layer, entityId, { includeHistory })
        .then((meta) => {
          if (this.disposed || !meta) return;
          useMeridianStore.getState().setSelectedEntity(meta);
        });
      void this.telemetryClient.fetchEntityTrack(layer, entityId).then((trackRes) => {
        if (this.disposed || !trackRes) return;
        const activeKey = useMeridianStore.getState().selectedEntityKey;
        if (!activeKey || activeKey.layer !== layer || activeKey.entityId !== entityId) return;
        const latestRec = targetLayer.getEntityRecord(entityId) ?? record;
        const points: EntityTrackPoint[] =
          trackRes.points.length > 0
            ? trackRes.points
            : [
                {
                  timestampMs: this.internalSimTimeMs,
                  lat: latestRec.lat,
                  lon: latestRec.lon,
                  alt: latestRec.alt,
                  heading: latestRec.heading,
                  speed: latestRec.speed,
                },
              ];
        useMeridianStore.getState().setSelectedEntityTrack(points);
        this.entityTrack.updateTrack(layer, points, latestRec);
      });
    }

    return true;
  }

  public selectEarthquake(event: EarthquakeEvent, focusCamera = false): boolean {
    if (this.disposed) return false;
    if (this.cameraController.isLocked()) {
      this.cameraController.unlock();
    }
    this.syncedSelectedNoradId = null;
    this.satellites.selectByIndex(null);
    this.flights.setSelectedEntityId(null);
    this.ships.setSelectedEntityId(null);
    this.entityTrack.clear();
    this.staticLayers.setSelectedCableId(null);
    this.staticLayers.setSelectedEarthquakeId(event.id);
    useMeridianStore.getState().selectEarthquake(event);

    if (focusCamera) {
      const p = latLonRadiusToCartesian(event.lat, event.lon, EARTH_RADIUS_EARTHQUAKES);
      const curDist = this.camera.position.length();
      this.cameraController.focusOnPosition(new THREE.Vector3(p.x, p.y, p.z), curDist > 135 ? 122 : curDist);
    }
    return true;
  }

  public selectCable(cable: SubmarineCableSummary, focusCamera = false): boolean {
    if (this.disposed) return false;
    if (this.cameraController.isLocked()) {
      this.cameraController.unlock();
    }
    this.syncedSelectedNoradId = null;
    this.satellites.selectByIndex(null);
    this.flights.setSelectedEntityId(null);
    this.ships.setSelectedEntityId(null);
    this.entityTrack.clear();
    this.staticLayers.setSelectedEarthquakeId(null);
    this.staticLayers.setSelectedCableId(cable.id);
    useMeridianStore.getState().selectCable(cable);

    if (focusCamera) {
      const p = latLonRadiusToCartesian(cable.midpointLat, cable.midpointLon, EARTH_RADIUS_CABLES);
      const curDist = this.camera.position.length();
      this.cameraController.focusOnPosition(new THREE.Vector3(p.x, p.y, p.z), curDist > 180 ? 165 : curDist);
    }

    if (this.telemetryClient) {
      void this.telemetryClient.fetchCableDetail(cable.id).then((detail) => {
        if (this.disposed || !detail) return;
        useMeridianStore.getState().updateSelectedCableDetail(detail);
      });
    }
    return true;
  }

  public selectByKindAndId(
    kind: RadarHitKind | SearchMatchKind,
    id: number | string,
    focusCamera = true,
  ): boolean {
    if (kind === 'cables') {
      const cableId = String(id);
      const cable = this.staticLayers.getCableSummaryById(cableId);
      if (!cable) return false;
      if (focusCamera) {
        const store = useMeridianStore.getState();
        if (!store.layers.cables) store.setLayerVisible('cables', true);
      }
      return this.selectCable(cable, focusCamera);
    }
    if (kind === 'earthquakes') {
      const eqId = String(id);
      const eq = this.staticLayers.getEarthquakeEvents().find((ev) => ev.id === eqId);
      if (!eq) return false;
      if (focusCamera) {
        const store = useMeridianStore.getState();
        if (!store.layers.earthquakes) store.setLayerVisible('earthquakes', true);
      }
      return this.selectEarthquake(eq, focusCamera);
    }
    const numId = typeof id === 'number' ? id : Number(id);
    if (!Number.isFinite(numId)) return false;
    if (kind === 'satellite') {
      return this.selectSatelliteByNoradId(numId, focusCamera);
    }
    return this.selectDynamicEntity(kind, numId, focusCamera);
  }

  public clearSelection(): void {
    if (this.disposed) return;
    if (this.cameraController.isLocked()) {
      this.cameraController.unlock();
    }
    this.syncedSelectedNoradId = null;
    this.satellites.selectByIndex(null);
    this.flights.setSelectedEntityId(null);
    this.ships.setSelectedEntityId(null);
    this.entityTrack.clear();
    this.staticLayers.setSelectedCableId(null);
    this.staticLayers.setSelectedEarthquakeId(null);
    this.lastOrbitPredictedSimTimeMs = Number.NaN;
    useMeridianStore.getState().clearSelection();
  }

  private syncInternalClockFromStore(storeSimTimeMs: number): number {
    if (storeSimTimeMs !== this.lastFlushedSimTimeMs) {
      this.internalSimTimeMs = storeSimTimeMs;
      this.lastFlushedSimTimeMs = storeSimTimeMs;
      this.hudSyncAccumRealMs = 0;
    }
    return this.internalSimTimeMs;
  }

  /**
   * Execute one deterministic simulation and render step. Invoked automatically
   * by the RAF loop and directly callable in unit tests.
   */
  public stepFrame(deltaRealMs: number, wallClockNowMs?: number): void {
    if (this.disposed) return;

    const safeDeltaMs = Number.isFinite(deltaRealMs) && deltaRealMs > 0 ? deltaRealMs : 0;
    this.renderClockMs += safeDeltaMs;

    const preState = useMeridianStore.getState();
    let simTimeMs = this.syncInternalClockFromStore(preState.simTimeMs);
    const deltaSimMs = preState.paused ? 0 : safeDeltaMs * preState.timeScale;

    if (this.onFrameDelta) {
      this.onFrameDelta(safeDeltaMs);
      simTimeMs = this.syncInternalClockFromStore(useMeridianStore.getState().simTimeMs);
    } else if (
      wallClockNowMs !== undefined &&
      preState.liveClock &&
      !preState.paused &&
      preState.timeScale === 1
    ) {
      simTimeMs = wallClockNowMs;
      this.internalSimTimeMs = simTimeMs;
      this.hudSyncAccumRealMs += safeDeltaMs;

      const displayedSecondChanged =
        Math.floor(simTimeMs / 1000) !== Math.floor(this.lastFlushedSimTimeMs / 1000);
      if (this.hudSyncAccumRealMs >= HUD_CLOCK_SYNC_INTERVAL_MS || displayedSecondChanged) {
        this.lastFlushedSimTimeMs = simTimeMs;
        this.hudSyncAccumRealMs = 0;
        useMeridianStore.getState().setSimTimeMs(simTimeMs);
      }
    } else if (deltaSimMs > 0) {
      simTimeMs += deltaSimMs;
      this.internalSimTimeMs = simTimeMs;
      this.hudSyncAccumRealMs += safeDeltaMs;

      const displayedSecondChanged =
        Math.floor(simTimeMs / 1000) !== Math.floor(this.lastFlushedSimTimeMs / 1000);
      if (this.hudSyncAccumRealMs >= HUD_CLOCK_SYNC_INTERVAL_MS || displayedSecondChanged) {
        this.lastFlushedSimTimeMs = simTimeMs;
        this.hudSyncAccumRealMs = 0;
        useMeridianStore.getState().setSimTimeMs(simTimeMs);
      }
    }

    const state = useMeridianStore.getState();

    // Advance recorded historical frames smoothly when playing forward in historicalMode
    if (state.historicalMode && !state.paused) {
      const realNowMs = wallClockNowMs ?? Date.now();
      if (simTimeMs >= realNowMs - 1_000) {
        this.returnToLive(realNowMs);
      } else if (
        this.telemetryClient &&
        state.historyStatus?.hasRecordedHistory &&
        state.historyStatus.earliestMs !== null &&
        state.historyStatus.latestMs !== null &&
        simTimeMs >= state.historyStatus.earliestMs - 300_000 &&
        simTimeMs <= state.historyStatus.latestMs + 300_000 &&
        this.renderClockMs - this.lastHistoricalFetchRenderMs >= 500 &&
        (!Number.isFinite(this.lastHistoricalFetchSimTimeMs) ||
          Math.abs(simTimeMs - this.lastHistoricalFetchSimTimeMs) >= 5_000)
      ) {
        void this.fetchHistoricalSnapshotAt(simTimeMs, false, false);
      }
    }

    // Sync all 6 independent layer visibility toggles + day/night lighting mode + HD multi-basemap tiles
    const camDistance = this.camera.position.length();
    this.earth.update(simTimeMs, deltaSimMs, state.layers.clouds, state.dayNightEnabled, camDistance);
    this.surfaceTiles.setMapStyle(state.mapStyle);
    const allowDetailTiles =
      state.mapStyle !== 'globe' &&
      (this.detailTilesExplicitEnabled ??
        (typeof navigator === 'undefined' || navigator.onLine !== false));
    this.surfaceTiles.setEnabled(allowDetailTiles);
    const viewportHeightPx = Math.max(
      720,
      Math.round((this.container.clientHeight || 900) * Math.min(1.5, this.appliedEffectiveDpr || 1)),
    );
    this.surfaceTiles.update(
      this.camera.position,
      this.earth.getSunDirection(),
      state.dayNightEnabled,
      viewportHeightPx,
      this.camera.fov,
    );
    const activeZoom = this.surfaceTiles.getActiveZoom();
    if (activeZoom !== state.activeTileZoom) {
      state.setActiveTileZoom(activeZoom);
    }
    this.satellites.setVisible(state.layers.satellites);
    this.flights.setVisible(state.layers.flights);
    this.ships.setVisible(state.layers.ships);
    this.staticLayers.setCablesVisible(state.layers.cables);
    this.staticLayers.setEarthquakesVisible(state.layers.earthquakes);

    if (state.selectedEntityKey === null) {
      this.entityTrack.clear();
    }
    if (state.selectedCable === null) {
      this.staticLayers.setSelectedCableId(null);
    }
    if (state.selectedEarthquake === null) {
      this.staticLayers.setSelectedEarthquakeId(null);
    }

    // Sync live filters whenever store filters change
    if (state.filters !== this.appliedFiltersRef) {
      this.applyFiltersToLayers(state.filters);
    }

    if (state.selectedEntityKey === null) {
      this.flights.setSelectedEntityId(null);
      this.ships.setSelectedEntityId(null);
    }

    this.flights.update(this.renderClockMs, this.camera.position);
    this.ships.update(this.renderClockMs, this.camera.position);
    this.staticLayers.update(safeDeltaMs);
    this.radarLayer.update(safeDeltaMs);

    if (this.catalogLoaded) {
      this.syncSelectionFromStore(state.selectedNoradId, simTimeMs);

      const timeChanged = simTimeMs !== this.lastPropagatedSimTimeMs;
      if (timeChanged) {
        this.requestPropagation(simTimeMs);
      }

      const selectedIdx = this.satellites.getSelectedIndex();
      if (
        selectedIdx !== null &&
        (!Number.isFinite(this.lastOrbitPredictedSimTimeMs) ||
          Math.abs(simTimeMs - this.lastOrbitPredictedSimTimeMs) >= ORBIT_REFRESH_SIM_DELTA_MS)
      ) {
        this.requestOrbitPrediction(selectedIdx, simTimeMs);
      }
    }

    // Sync Lock-On CameraController with store state
    const locked = state.lockedTarget;
    if (locked !== null) {
      if (!this.cameraController.isLocked() || this.cameraController.getLockedTarget() !== locked) {
        this.cameraController.lock(locked);
      }
      const pose = this.resolveLockedTargetPose(locked);
      this.cameraController.update(safeDeltaMs, pose?.position ?? null, pose?.forward ?? null);
    } else {
      if (this.cameraController.isLocked()) {
        this.cameraController.unlock();
      }
      this.cameraController.update(safeDeltaMs);
    }

    // Periodically refresh active Spatial Radar hits while scan is open
    const activeScan = this.radarLayer.getScanConfig();
    if (activeScan && state.radarQuery) {
      this.radarRefreshAccumMs += safeDeltaMs;
      if (this.radarRefreshAccumMs >= RADAR_REFRESH_INTERVAL_MS) {
        this.radarRefreshAccumMs = 0;
        const refreshed = this.computeRadarSnapshot(
          activeScan.centerLat,
          activeScan.centerLon,
          activeScan.radiusKm,
        );
        // Preserve radarArmed during background refreshes so users can re-target cleanly
        useMeridianStore.getState().setRadarQueryOutput(refreshed, false);
      }
    } else if (activeScan && !state.radarQuery) {
      this.radarLayer.clearScan();
    }

    // Sync explicit user quality override & evaluate sustained-FPS auto-degradation (AC-17)
    if (
      state.qualityOverride !== this.appliedQualityOverride ||
      state.qualityRevision !== this.appliedQualityRevision
    ) {
      this.appliedQualityOverride = state.qualityOverride;
      this.appliedQualityRevision = state.qualityRevision;
      const overrideSnap = this.performanceMonitor.setOverride(state.qualityOverride);
      this.applyQualitySnapshot(overrideSnap);
    }
    if (safeDeltaMs > 0) {
      const perfSnap = this.performanceMonitor.recordFrame(safeDeltaMs);
      if (perfSnap.changed) {
        this.applyQualitySnapshot(perfSnap);
      }
    }

    this.postProcessing.render(safeDeltaMs / 1000);
  }

  public start(): void {
    if (this.disposed || this.rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') return;

    this.lastFrameTimeMs = performance.now();
    this.fpsWindowStartMs = this.lastFrameTimeMs;
    this.fpsFrames = 0;

    // Immediately align initial LIVE clock to real wall-clock UTC so startup load never lags
    const bootStore = useMeridianStore.getState();
    if (bootStore.liveClock && !bootStore.paused && bootStore.timeScale === 1) {
      const nowEpochMs = Date.now();
      this.internalSimTimeMs = nowEpochMs;
      this.lastFlushedSimTimeMs = nowEpochMs;
      bootStore.setSimTimeMs(nowEpochMs);
    }

    const tick = (nowMs: number): void => {
      if (this.disposed) return;

      const deltaMs = Math.max(0, Math.min(250, nowMs - this.lastFrameTimeMs));
      this.lastFrameTimeMs = nowMs;

      this.stepFrame(deltaMs, Date.now());

      this.fpsFrames += 1;
      const elapsedMs = nowMs - this.fpsWindowStartMs;
      if (elapsedMs >= 500) {
        const fps = Math.round((this.fpsFrames * 1000) / elapsedMs);
        this.onFpsSample?.(fps);
        this.fpsFrames = 0;
        this.fpsWindowStartMs = nowMs;
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public stop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();

    this.storeUnsubscribe?.();
    this.storeUnsubscribe = null;
    this.telemetryClient?.dispose();
    this.abortController?.abort();
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();

    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleResize);
    }
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener(
      'webglcontextrestored',
      this.handleContextRestored,
    );
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);

    this.cameraController.dispose();
    this.scene.remove(this.earth.group);
    this.earth.dispose();
    this.scene.remove(this.surfaceTiles.group);
    this.surfaceTiles.dispose();
    this.scene.remove(this.staticLayers.group);
    this.staticLayers.dispose();
    this.scene.remove(this.radarLayer.group);
    this.radarLayer.dispose();
    this.scene.remove(this.satellites.group);
    this.satellites.dispose();
    this.scene.remove(this.flights.group);
    this.flights.dispose();
    this.scene.remove(this.ships.group);
    this.ships.dispose();
    this.scene.remove(this.entityTrack.group);
    this.entityTrack.dispose();
    this.scene.remove(this.starfield);
    this.starfield.geometry.dispose();
    this.starfield.material.dispose();
    this.postProcessing.dispose();
    this.renderer.dispose();

    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
