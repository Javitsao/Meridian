import {
  DEFAULT_RADAR_RADIUS_KM,
  EARTH_RADIUS_SCENE,
  type BinaryEntityRecord,
  type BloomConfig,
  type EarthquakeEvent,
  type EntityMetadata,
  type QualityOverride,
  type QualityTier,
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
import { useMeridianStore } from '../store/useMeridianStore';
import {
  matchesFlightFilter,
  matchesShipFilter,
  type EntityFilters,
  type SearchMatchItem,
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
const MAX_SEARCH_MATCHES = 18;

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
  return {
    id: record.entityId,
    entityId: record.entityId,
    layer,
    callsign:
      label?.callsign ??
      (layer === 'flights'
        ? `ICAO-${record.entityId.toString(16).toUpperCase().padStart(6, '0')}`
        : `MMSI-${record.entityId}`),
    name: label?.name,
    category: layer === 'flights' ? 'Aircraft' : 'Vessel',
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
  public readonly satellites: SatelliteLayer;
  public readonly flights: FlightLayer;
  public readonly ships: ShipLayer;
  public readonly staticLayers: StaticLayers;
  public readonly radarLayer: RadarLayer;
  public readonly performanceMonitor: PerformanceMonitor;
  public readonly postProcessing: PostProcessing;
  public readonly telemetryClient: TelemetryClient | null;

  private readonly container: HTMLElement;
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
        this.triggerRadarQuery(surfaceHit.lat, surfaceHit.lon, DEFAULT_RADAR_RADIUS_KM);
      } else if (store.radarArmed) {
        store.setRadarArmed(false);
      }
      return;
    }

    const satHit = this.satellites.pickAtScreenPoint(localX, localY, width, height, this.camera, 16);
    const flightHit = this.flights.pickAtScreenPoint(localX, localY, width, height, this.camera, 14);
    const shipHit = this.ships.pickAtScreenPoint(localX, localY, width, height, this.camera, 14);

    type Candidate =
      | { kind: 'satellite'; dist: number; noradId: number }
      | { kind: 'dynamic'; dist: number; layer: TelemetryLayer; entityId: number };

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

    if (candidates.length === 0) {
      this.clearSelection();
      return;
    }

    candidates.sort((a, b) => a.dist - b.dist);
    const best = candidates[0]!;
    if (best.kind === 'satellite') {
      this.selectSatelliteByNoradId(best.noradId, false);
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

        if (state.selectedNoradId !== null) {
          this.syncSelectionFromStore(state.selectedNoradId, state.simTimeMs);
        }
        this.requestPropagation(state.simTimeMs);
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
    void this.syncEntityIndex();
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
      void this.syncEntityIndex();
      void this.syncEarthquakes();
    }
  };

  constructor(options: MeridianEngineOptions) {
    this.container = options.container;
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
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = EARTH_RADIUS_SCENE * 1.15;
    this.controls.maxDistance = EARTH_RADIUS_SCENE * 8;

    this.cameraController = new CameraController(this.camera, this.controls);

    this.starfield = createStarfieldBackground();
    this.scene.add(this.starfield);

    this.earth = new Earth({
      initialSimTimeMs,
      ...options.earthOptions,
    });
    this.scene.add(this.earth.group);

    this.staticLayers = new StaticLayers({
      cablesGeoJson: options.cablesGeoJson ?? FALLBACK_SUBMARINE_CABLES_GEOJSON,
      earthquakes: options.earthquakes ?? createFallbackEarthquakes(initialSimTimeMs),
    });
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

  private loadTleCatalog(inlineTleText: string | undefined, tleUrl: string): void {
    if (typeof inlineTleText === 'string') {
      useMeridianStore.getState().setTleSource('bundled');
      this.worker.postMessage({ type: 'LOAD_TLE', tleText: inlineTleText });
      return;
    }

    if (this.telemetryClient) {
      void this.telemetryClient.fetchTle().then(({ tleText, source }) => {
        if (this.disposed) return;
        useMeridianStore.getState().setTleSource(source);
        this.worker.postMessage({ type: 'LOAD_TLE', tleText });
      });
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
        useMeridianStore.getState().setCableCount(this.staticLayers.getCableCount());
      })
      .catch(() => {
        // Gracefully retain bundled FALLBACK_SUBMARINE_CABLES_GEOJSON
      });
  }

  private async syncEarthquakes(): Promise<void> {
    if (!this.telemetryClient || this.disposed) return;
    const res = await this.telemetryClient.fetchEarthquakes();
    if (this.disposed || !res || res.events.length === 0) return;
    this.staticLayers.setEarthquakes(res.events);
    useMeridianStore.getState().setEarthquakeCount(this.staticLayers.getEarthquakeCount());
  }

  private async syncEntityIndex(): Promise<void> {
    if (!this.telemetryClient || this.disposed) return;
    const index = await this.telemetryClient.fetchEntityIndex();
    if (this.disposed || !index) return;
    this.flights.setEntityLabels(index.flights);
    this.ships.setEntityLabels(index.ships);
    this.applyFiltersToLayers(useMeridianStore.getState().filters);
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
      if (store.searchMatches.length > 0) {
        store.setSearchMatches([]);
      }
      return;
    }

    const satMatches: SearchMatchItem[] = [];
    for (const noradId of this.satellites.getVisibleNoradIds()) {
      if (satMatches.length >= MAX_SEARCH_MATCHES) break;
      const idx = this.satellites.getIndexByNoradId(noradId);
      const meta = idx !== undefined ? this.satellites.getSatelliteMeta(idx) : undefined;
      if (meta) {
        satMatches.push({
          kind: 'satellite',
          id: meta.noradId,
          label: meta.name,
          detail: `${meta.noradId}`,
        });
      }
    }

    const flightMatches: SearchMatchItem[] = [];
    for (const entityId of this.flights.getVisibleEntityIds()) {
      if (flightMatches.length >= MAX_SEARCH_MATCHES) break;
      const rec = this.flights.getEntityRecord(entityId);
      const label = this.flights.getEntityLabel(entityId);
      const hex = entityId.toString(16).toUpperCase().padStart(6, '0');
      flightMatches.push({
        kind: 'flights',
        id: entityId,
        label: label?.callsign || label?.name || `ICAO-${hex}`,
        detail: rec ? `${Math.round(rec.alt)} m` : hex,
      });
    }

    const shipMatches: SearchMatchItem[] = [];
    for (const entityId of this.ships.getVisibleEntityIds()) {
      if (shipMatches.length >= MAX_SEARCH_MATCHES) break;
      const label = this.ships.getEntityLabel(entityId);
      shipMatches.push({
        kind: 'ships',
        id: entityId,
        label: label?.name || label?.callsign || `MMSI-${entityId}`,
        detail: String(entityId),
      });
    }

    // Interleave balanced quotas across satellites, flights, and ships so broad queries
    // surface matches from every layer instead of satellites crowding out flights/ships.
    const perLayerQuota = Math.floor(MAX_SEARCH_MATCHES / 3);
    const matches: SearchMatchItem[] = [
      ...satMatches.slice(0, perLayerQuota),
      ...flightMatches.slice(0, perLayerQuota),
      ...shipMatches.slice(0, perLayerQuota),
    ];
    const overflow = [
      ...satMatches.slice(perLayerQuota),
      ...flightMatches.slice(perLayerQuota),
      ...shipMatches.slice(perLayerQuota),
    ];
    for (const item of overflow) {
      if (matches.length >= MAX_SEARCH_MATCHES) break;
      matches.push(item);
    }

    store.setSearchMatches(matches);
  }

  /**
   * Push a decoded binary TelemetryFrame into FlightLayer or ShipLayer and sync counts.
   */
  public pushTelemetryFrame(
    frame: TelemetryFrame,
    receiveTimeMs: number = this.renderClockMs,
  ): void {
    if (this.disposed) return;

    const store = useMeridianStore.getState();
    if (frame.layer === 'flights') {
      this.flights.pushFrame(frame, receiveTimeMs);
      store.setFlightCount(frame.entities.length);
      store.setVisibleCounts({ flights: this.flights.getActiveCount() });
    } else if (frame.layer === 'ships') {
      this.ships.pushFrame(frame, receiveTimeMs);
      store.setShipCount(frame.entities.length);
      store.setVisibleCounts({ ships: this.ships.getActiveCount() });
    }

    if (store.filters.searchQuery.trim().length > 0) {
      this.applyFiltersToLayers(store.filters);
    }

    // Refresh coordinates of currently selected dynamic entity if included in this snapshot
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
    radiusKm: number = DEFAULT_RADAR_RADIUS_KM,
  ): SpatialRadarOutput {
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
    return executeSpatialRadarQuery({
      centerLat,
      centerLon,
      radiusKm,
      satellites: this.satellites.getRadarInputs(),
      flights: this.flights.getRadarInputs(),
      ships: this.ships.getRadarInputs(),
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
    const meta = this.satellites.selectByNoradId(noradId);
    if (!meta) return false;

    if (this.cameraController.isLocked()) {
      this.cameraController.unlock();
    }
    this.flights.setSelectedEntityId(null);
    this.ships.setSelectedEntityId(null);

    const store = useMeridianStore.getState();
    const activeSimTimeMs = this.syncInternalClockFromStore(store.simTimeMs);
    this.syncedSelectedNoradId = noradId;
    store.selectNoradId(noradId);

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

    if (this.cameraController.isLocked()) {
      this.cameraController.unlock();
    }

    this.syncedSelectedNoradId = null;
    this.satellites.selectByIndex(null);
    this.lastOrbitPredictedSimTimeMs = Number.NaN;

    this.flights.setSelectedEntityId(layer === 'flights' ? entityId : null);
    this.ships.setSelectedEntityId(layer === 'ships' ? entityId : null);

    const label = targetLayer.getEntityLabel(entityId);
    const initialMeta = buildFallbackEntityMetadata(layer, record, this.internalSimTimeMs, label);
    useMeridianStore.getState().selectDynamicEntity(layer, entityId, initialMeta);

    if (focusCamera) {
      const pos = targetLayer.getEntityPosition(entityId);
      if (pos) {
        this.cameraController.focusOnPosition(pos);
      }
    }

    if (this.telemetryClient) {
      void this.telemetryClient.fetchEntityMetadata(layer, entityId).then((meta) => {
        if (this.disposed || !meta) return;
        useMeridianStore.getState().setSelectedEntity(meta);
      });
    }

    return true;
  }

  public selectByKindAndId(kind: RadarHitKind, id: number, focusCamera = true): boolean {
    if (kind === 'satellite') {
      return this.selectSatelliteByNoradId(id, focusCamera);
    }
    return this.selectDynamicEntity(kind, id, focusCamera);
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
  public stepFrame(deltaRealMs: number): void {
    if (this.disposed) return;

    const safeDeltaMs = Number.isFinite(deltaRealMs) && deltaRealMs > 0 ? deltaRealMs : 0;
    this.renderClockMs += safeDeltaMs;

    const preState = useMeridianStore.getState();
    let simTimeMs = this.syncInternalClockFromStore(preState.simTimeMs);
    const deltaSimMs = preState.paused ? 0 : safeDeltaMs * preState.timeScale;

    if (this.onFrameDelta) {
      this.onFrameDelta(safeDeltaMs);
      simTimeMs = this.syncInternalClockFromStore(useMeridianStore.getState().simTimeMs);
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

    // Sync all 6 independent layer visibility toggles -> mesh.visible
    this.earth.update(simTimeMs, deltaSimMs, state.layers.clouds);
    this.satellites.setVisible(state.layers.satellites);
    this.flights.setVisible(state.layers.flights);
    this.ships.setVisible(state.layers.ships);
    this.staticLayers.setCablesVisible(state.layers.cables);
    this.staticLayers.setEarthquakesVisible(state.layers.earthquakes);

    // Sync live filters whenever store filters change
    if (state.filters !== this.appliedFiltersRef) {
      this.applyFiltersToLayers(state.filters);
    }

    if (state.selectedEntityKey === null) {
      this.flights.setSelectedEntityId(null);
      this.ships.setSelectedEntityId(null);
    }

    this.flights.update(this.renderClockMs);
    this.ships.update(this.renderClockMs);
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

    const tick = (nowMs: number): void => {
      if (this.disposed) return;

      const deltaMs = Math.max(0, Math.min(250, nowMs - this.lastFrameTimeMs));
      this.lastFrameTimeMs = nowMs;

      this.stepFrame(deltaMs);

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
