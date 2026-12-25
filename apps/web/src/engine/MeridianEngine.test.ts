import { BINARY_PROTOCOL_VERSION, EARTH_RADIUS_SCENE } from '@meridian/shared';
import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FALLBACK_TLE_TEXT } from '../data/fallbackTle';
import { TelemetryClient, type BrowserFetchLike } from '../network/TelemetryClient';
import { useMeridianStore } from '../store/useMeridianStore';
import {
  createPropagatorWorkerHandler,
  type PropagatorWorkerRequest,
  type PropagatorWorkerResponse,
} from '../workers/propagator.worker';
import {
  DEFAULT_CAMERA_FAR,
  DEFAULT_CAMERA_NEAR,
  MeridianEngine,
  createInlineSatelliteWorker,
  type ControlsLike,
  type RendererLike,
  type SatelliteWorkerLike,
} from './MeridianEngine';

function createMockDomElement() {
  const listeners = new Map<string, Set<EventListener>>();
  const canvas = {
    parentNode: null as unknown,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 1280,
      height: 720,
      right: 1280,
      bottom: 720,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
    dispatch: (type: string, event: Record<string, unknown>) => {
      for (const fn of listeners.get(type) ?? []) {
        fn(event as unknown as Event);
      }
    },
  };

  const container = {
    clientWidth: 1280,
    clientHeight: 720,
    appendChild: vi.fn((child: { parentNode: unknown }) => {
      child.parentNode = container;
      return child;
    }),
    removeChild: vi.fn((child: { parentNode: unknown }) => {
      child.parentNode = null;
      return child;
    }),
  } as unknown as HTMLElement;

  return { container, canvas, listeners };
}

function createMockEngineHarness(initialSimTimeMs = Date.UTC(2026, 11, 26, 0, 30, 0)) {
  useMeridianStore.setState({
    fps: 0,
    connectionStatus: 'offline',
    tleSource: 'loading',
    satelliteCount: 0,
    simTimeMs: initialSimTimeMs,
    timeScale: 1,
    paused: false,
    selectedNoradId: null,
    selectedSatellite: null,
    orbitSampleCount: 0,
    layers: {
      satellites: true,
      flights: true,
      ships: true,
      cables: true,
      earthquakes: true,
      clouds: true,
    },
  });

  const { container, canvas, listeners } = createMockDomElement();
  const renderer: RendererLike = {
    domElement: canvas as unknown as HTMLCanvasElement,
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    render: vi.fn(),
    dispose: vi.fn(),
  };
  const controls: ControlsLike = {
    enableDamping: false,
    dampingFactor: 0,
    minDistance: 0,
    maxDistance: 0,
    update: vi.fn(),
    dispose: vi.fn(),
  };

  const worker = createInlineSatelliteWorker();
  const postSpy = vi.spyOn(worker, 'postMessage');
  const terminateSpy = vi.spyOn(worker, 'terminate');

  const engine = new MeridianEngine({
    container,
    createRenderer: () => renderer,
    createControls: () => controls,
    createWorker: () => worker,
    tleText: FALLBACK_TLE_TEXT,
    earthOptions: { loadExternalTextures: false },
  });

  return { engine, renderer, controls, canvas, listeners, postSpy, terminateSpy };
}

describe('MeridianEngine Phase 1 integration (AC-03, AC-05, AC-06, AC-07, AC-08)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('mounts Earth + SatelliteLayer with depth-safe camera, zero pointermove raycasts, and idempotent dispose', () => {
    const { engine, renderer, controls, listeners, terminateSpy } = createMockEngineHarness();

    expect(engine.camera.near).toBe(DEFAULT_CAMERA_NEAR);
    expect(engine.camera.near).toBeGreaterThanOrEqual(0.1);
    expect(engine.camera.far).toBe(DEFAULT_CAMERA_FAR);
    expect(controls.enableDamping).toBe(true);
    expect(controls.minDistance).toBeGreaterThan(EARTH_RADIUS_SCENE);

    expect(engine.scene.getObjectByName('meridian-earth-group')).toBeDefined();
    expect(engine.scene.getObjectByName('meridian-satellites-group')).toBeDefined();
    expect(engine.scene.getObjectByName('meridian-flights-group')).toBeDefined();
    expect(engine.scene.getObjectByName('meridian-ships-group')).toBeDefined();
    expect(renderer.setSize).toHaveBeenCalledWith(1280, 720);
    expect(useMeridianStore.getState().satelliteCount).toBeGreaterThanOrEqual(10);

    // Must NEVER attach pointermove listener for 10k raycasting (AC-07)
    expect(listeners.get('pointermove')?.size ?? 0).toBe(0);
    expect(listeners.get('pointerdown')?.size).toBe(1);
    expect(listeners.get('pointerup')?.size).toBe(1);
    expect(listeners.get('webglcontextlost')?.size).toBe(1);

    engine.dispose();
    engine.dispose(); // idempotent

    expect(engine.isDisposed()).toBe(true);
    expect(engine.earth.isDisposed()).toBe(true);
    expect(engine.satellites.isDisposed()).toBe(true);
    expect(engine.flights.isDisposed()).toBe(true);
    expect(engine.ships.isDisposed()).toBe(true);
    expect(terminateSpy).toHaveBeenCalledTimes(1);
    expect(controls.dispose).toHaveBeenCalledTimes(1);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(listeners.get('webglcontextlost')?.size).toBe(0);
    expect(listeners.get('pointerdown')?.size).toBe(0);
    expect(listeners.get('pointerup')?.size).toBe(0);
  });

  it('selects ISS (25544) on click without drag, attaches 90-min 180-point orbit, and updates Inspector store state', () => {
    const { engine, canvas } = createMockEngineHarness();

    const issIndex = engine.satellites.getIndexByNoradId(25544);
    expect(issIndex).toBeDefined();
    const issPos = engine.satellites.getSatellitePosition(issIndex!);
    expect(issPos).not.toBeNull();

    // Point camera directly toward ISS from radius 300 so ISS projects to viewport center (640, 360)
    engine.camera.position.copy(issPos!).normalize().multiplyScalar(300);
    engine.camera.lookAt(0, 0, 0);
    engine.camera.updateMatrixWorld();
    engine.camera.updateProjectionMatrix();

    // Drag gesture (> 5px) must NOT select
    canvas.dispatch('pointerdown', { clientX: 640, clientY: 360, button: 0 });
    canvas.dispatch('pointerup', { clientX: 660, clientY: 360, button: 0 });
    expect(useMeridianStore.getState().selectedSatellite).toBeNull();

    // Clean click on ISS selects it and computes 90-min 180-sample orbit
    canvas.dispatch('pointerdown', { clientX: 640, clientY: 360, button: 0 });
    canvas.dispatch('pointerup', { clientX: 641, clientY: 360, button: 0 });

    const state = useMeridianStore.getState();
    expect(state.selectedNoradId).toBe(25544);
    expect(state.selectedSatellite?.name).toContain('ISS');
    expect(state.selectedSatellite?.noradId).toBe(25544);
    expect(state.selectedSatellite!.altKm).toBeGreaterThan(350);
    expect(state.selectedSatellite!.velocityKmS).toBeGreaterThan(7.4);
    expect(state.orbitSampleCount).toBe(180);
    expect(engine.satellites.orbitLine.visible).toBe(true);
    expect(engine.satellites.orbitLine.geometry.drawRange.count).toBe(180);

    // Click empty corner deselects and hides orbit line
    canvas.dispatch('pointerdown', { clientX: 10, clientY: 10, button: 0 });
    canvas.dispatch('pointerup', { clientX: 10, clientY: 10, button: 0 });
    expect(useMeridianStore.getState().selectedSatellite).toBeNull();
    expect(engine.satellites.orbitLine.visible).toBe(false);

    engine.dispose();
  });

  it('propagates TimeScrubber speed changes and pause to Earth uSunDirection and SGP4 worker (AC-08)', () => {
    const startUtc = Date.UTC(2026, 2, 20, 12, 0, 0);
    const { engine, postSpy } = createMockEngineHarness(startUtc);

    const sunBefore = engine.earth.globeUniforms.uSunDirection.value.clone();
    postSpy.mockClear();

    // Pause: stepping 10 seconds real time does not advance simTimeMs or sun direction
    useMeridianStore.getState().setPaused(true);
    engine.stepFrame(10_000);
    expect(useMeridianStore.getState().simTimeMs).toBe(startUtc);
    expect(engine.earth.globeUniforms.uSunDirection.value.distanceTo(sunBefore)).toBeLessThan(1e-6);
    expect(postSpy).not.toHaveBeenCalled();

    // Unpause at 1000x: stepping 21.6 real seconds advances simTimeMs by 6 simulated hours!
    useMeridianStore.getState().setPaused(false);
    useMeridianStore.getState().setTimeScale(1000);
    engine.stepFrame(21_600);

    expect(useMeridianStore.getState().simTimeMs).toBe(startUtc + 21_600_000);
    const sunAfter = engine.earth.globeUniforms.uSunDirection.value.clone();
    const sunShiftDeg = THREE.MathUtils.radToDeg(sunBefore.angleTo(sunAfter));
    expect(sunShiftDeg).toBeGreaterThan(85);
    expect(sunShiftDeg).toBeLessThan(95);

    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'PROPAGATE',
        timestampMs: startUtc + 21_600_000,
      }),
    );

    // LIVE reset snaps simTimeMs back and triggers propagation + sun update
    useMeridianStore.getState().resetToLiveTime(startUtc);
    engine.stepFrame(0);
    expect(useMeridianStore.getState().simTimeMs).toBe(startUtc);
    expect(engine.earth.globeUniforms.uSunDirection.value.distanceTo(sunBefore)).toBeLessThan(1e-5);

    engine.dispose();
  });

  it('does not resurrect cleared satellite selection when an in-flight async worker POSITIONS reply arrives (AC-07)', () => {
    const startUtc = Date.UTC(2026, 11, 26, 0, 30, 0);
    useMeridianStore.setState({
      fps: 0,
      connectionStatus: 'offline',
      tleSource: 'loading',
      satelliteCount: 0,
      simTimeMs: startUtc,
      timeScale: 1,
      paused: false,
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
    });

    const { container, canvas } = createMockDomElement();
    const renderer: RendererLike = {
      domElement: canvas as unknown as HTMLCanvasElement,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      render: vi.fn(),
      dispose: vi.fn(),
    };
    const controls: ControlsLike = {
      enableDamping: false,
      dampingFactor: 0,
      minDistance: 0,
      maxDistance: 0,
      update: vi.fn(),
      dispose: vi.fn(),
    };

    // Queued async worker simulating real browser Web Worker reply latency
    const pendingReplies: PropagatorWorkerResponse[] = [];
    const asyncWorker: SatelliteWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: () => {},
      terminate: vi.fn(),
    };
    const handler = createPropagatorWorkerHandler((msg) => {
      pendingReplies.push(msg);
    });
    asyncWorker.postMessage = (req: PropagatorWorkerRequest) => {
      handler(req);
    };
    const flushWorkerReplies = () => {
      while (pendingReplies.length > 0) {
        const next = pendingReplies.shift()!;
        asyncWorker.onmessage?.({ data: next });
      }
    };

    const engine = new MeridianEngine({
      container,
      createRenderer: () => renderer,
      createControls: () => controls,
      createWorker: () => asyncWorker,
      tleText: FALLBACK_TLE_TEXT,
      earthOptions: { loadExternalTextures: false },
    });

    // 1. Flush initial CATALOG_LOADED & POSITIONS
    flushWorkerReplies();
    expect(useMeridianStore.getState().satelliteCount).toBeGreaterThanOrEqual(10);

    // 2. Select ISS and flush ORBIT_TRAJECTORY + POSITIONS
    expect(engine.selectSatelliteByNoradId(25544, false)).toBe(true);
    flushWorkerReplies();
    expect(useMeridianStore.getState().selectedNoradId).toBe(25544);
    expect(useMeridianStore.getState().selectedSatellite?.noradId).toBe(25544);
    expect(engine.satellites.orbitLine.visible).toBe(true);

    // 3. Step frame -> queues an in-flight PROPAGATE containing selectedIndex = ISS
    engine.stepFrame(1000);
    expect(pendingReplies.some((r) => r.type === 'POSITIONS')).toBe(true);

    // 4. User clears selection BEFORE the in-flight worker reply arrives
    engine.clearSelection();
    expect(useMeridianStore.getState().selectedNoradId).toBeNull();
    expect(useMeridianStore.getState().selectedSatellite).toBeNull();
    expect(engine.satellites.orbitLine.visible).toBe(false);

    // 5. In-flight POSITIONS reply arrives — must NOT resurrect ISS selection or orbit line
    flushWorkerReplies();
    expect(useMeridianStore.getState().selectedNoradId).toBeNull();
    expect(useMeridianStore.getState().selectedSatellite).toBeNull();
    expect(useMeridianStore.getState().orbitSampleCount).toBe(0);
    expect(engine.satellites.orbitLine.visible).toBe(false);

    // 6. Subsequent frame keeps selection cleared
    engine.stepFrame(1000);
    flushWorkerReplies();
    expect(useMeridianStore.getState().selectedNoradId).toBeNull();
    expect(useMeridianStore.getState().selectedSatellite).toBeNull();
    expect(engine.satellites.orbitLine.visible).toBe(false);

    engine.dispose();
  });

  it('ingests flight & ship binary telemetry frames, interpolates across frames, and selects clicked ships with REST metadata hydration (AC-12)', async () => {
    const startUtc = Date.UTC(2026, 11, 26, 0, 30, 0);
    useMeridianStore.setState({
      fps: 0,
      connectionStatus: 'offline',
      tleSource: 'loading',
      satelliteCount: 0,
      flightCount: 0,
      shipCount: 0,
      simTimeMs: startUtc,
      timeScale: 1,
      paused: false,
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
      selectedEntityKey: null,
      selectedEntity: null,
      layers: {
        satellites: false, // hide satellites so click unambiguously hits ship
        flights: true,
        ships: true,
        cables: true,
        earthquakes: true,
        clouds: true,
      },
    });

    const { container, canvas } = createMockDomElement();
    const renderer: RendererLike = {
      domElement: canvas as unknown as HTMLCanvasElement,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      render: vi.fn(),
      dispose: vi.fn(),
    };
    const controls: ControlsLike = {
      enableDamping: false,
      dampingFactor: 0,
      minDistance: 0,
      maxDistance: 0,
      update: vi.fn(),
      dispose: vi.fn(),
    };

    const fetchMock = vi.fn<BrowserFetchLike>(async (url: string) => {
      if (url.includes('/api/entities/ships/987654321')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            id: 987_654_321,
            entityId: 987_654_321,
            layer: 'ships',
            callsign: 'EVER99',
            name: 'EVER GIVEN',
            originCountry: 'Taiwan',
            category: 'Container Ship',
            lat: 0,
            lon: 0,
            alt: 0,
            heading: 45,
            speed: 9.2,
            lastSeenMs: startUtc,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'fallback' },
        text: async () => FALLBACK_TLE_TEXT,
        json: async () => ({}),
      };
    });

    const engine = new MeridianEngine({
      container,
      createRenderer: () => renderer,
      createControls: () => controls,
      createWorker: () => createInlineSatelliteWorker(),
      createTelemetryClient: (handlers) =>
        new TelemetryClient({
          wsUrl: 'ws://127.0.0.1:3001/ws/telemetry',
          webSocketFactory: () => ({
            binaryType: 'arraybuffer',
            readyState: 1,
            onopen: null,
            onmessage: null,
            onerror: null,
            onclose: null,
            close: vi.fn(),
          }),
          fetchFn: fetchMock,
          ...handlers,
        }),
      tleText: FALLBACK_TLE_TEXT,
      earthOptions: { loadExternalTextures: false },
    });

    engine.stepFrame(0); // sync layers.satellites = false
    engine.pushTelemetryFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: startUtc,
      entities: [
        { entityId: 0x899001, lat: 25.033, lon: 121.5654, alt: 10_500, heading: 60, speed: 245 },
      ],
    });
    engine.pushTelemetryFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'ships',
      timestampMs: startUtc,
      entities: [
        { entityId: 987_654_321, lat: 0, lon: 0, alt: 0, heading: 45, speed: 9.2 },
      ],
    });

    expect(useMeridianStore.getState().flightCount).toBe(1);
    expect(useMeridianStore.getState().shipCount).toBe(1);

    // Point camera directly at ship (lat=0, lon=0 -> (-100.12, 0, 0))
    engine.camera.position.set(-300, 0, 0);
    engine.camera.lookAt(0, 0, 0);
    engine.camera.updateMatrixWorld();
    engine.camera.updateProjectionMatrix();

    // Click viewport center -> selects ship 987654321 and hydrates REST metadata
    canvas.dispatch('pointerdown', { clientX: 640, clientY: 360, button: 0 });
    canvas.dispatch('pointerup', { clientX: 640, clientY: 360, button: 0 });

    expect(useMeridianStore.getState().selectedEntityKey).toEqual({
      layer: 'ships',
      entityId: 987_654_321,
    });

    await vi.waitFor(() => {
      expect(useMeridianStore.getState().selectedEntity?.name).toBe('EVER GIVEN');
    });

    engine.dispose();
  });

  it('integrates Phase 3 StaticLayers, Lock-On tracking, 500 km Spatial Radar (Shift+Click), and 6-layer toggles + filters (AC-13..AC-16)', () => {
    const startUtc = Date.UTC(2026, 11, 26, 0, 30, 0);
    const customTle = `${FALLBACK_TLE_TEXT}STARLINK-31001
1 59001U 24001A   26360.00000000  .00001200  00000-0  10000-4 0  9995
2 59001  53.2000 120.0000 0001500  85.0000 275.0000 15.06000000000018
`;

    useMeridianStore.setState({
      fps: 0,
      connectionStatus: 'offline',
      tleSource: 'loading',
      satelliteCount: 0,
      flightCount: 0,
      shipCount: 0,
      visibleSatelliteCount: 0,
      visibleFlightCount: 0,
      visibleShipCount: 0,
      cableCount: 0,
      earthquakeCount: 0,
      simTimeMs: startUtc,
      timeScale: 1,
      paused: false,
      selectedNoradId: null,
      selectedSatellite: null,
      orbitSampleCount: 0,
      selectedEntityKey: null,
      selectedEntity: null,
      lockedTarget: null,
      radarArmed: false,
      radarQuery: null,
      radarSatelliteHits: [],
      radarFlightHits: [],
      radarShipHits: [],
      filters: { satelliteGroup: 'ALL', minFlightAltitudeM: 0, searchQuery: '' },
      searchMatches: [],
      layers: {
        satellites: true,
        flights: true,
        ships: true,
        cables: true,
        earthquakes: true,
        clouds: true,
      },
    });

    const { container, canvas } = createMockDomElement();
    const renderer: RendererLike = {
      domElement: canvas as unknown as HTMLCanvasElement,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      render: vi.fn(),
      dispose: vi.fn(),
    };
    const controls: ControlsLike = {
      enabled: true,
      target: new THREE.Vector3(0, 0, 0),
      enableDamping: true,
      dampingFactor: 0.06,
      minDistance: EARTH_RADIUS_SCENE * 1.15,
      maxDistance: EARTH_RADIUS_SCENE * 8,
      update: vi.fn(),
      dispose: vi.fn(),
    };

    const engine = new MeridianEngine({
      container,
      createRenderer: () => renderer,
      createControls: () => controls,
      createWorker: () => createInlineSatelliteWorker(),
      tleText: customTle,
      earthOptions: { loadExternalTextures: false },
    });

    // AC-13: StaticLayers mounted with submarine cables & USGS earthquake ripples
    expect(engine.scene.getObjectByName('meridian-static-layers-group')).toBeDefined();
    expect(engine.staticLayers.getCableCount()).toBeGreaterThanOrEqual(10);
    expect(engine.staticLayers.getEarthquakeCount()).toBeGreaterThanOrEqual(5);
    const phaseBefore = engine.staticLayers.getRippleStates()[0]!.phase;
    engine.stepFrame(600);
    expect(engine.staticLayers.getRippleStates()[0]!.phase).not.toBeCloseTo(phaseBefore, 4);

    // Push flights & ships with labels for filtering + radar
    engine.flights.setEntityLabels([
      { entityId: 0x899001, callsign: 'EVA101', name: 'EVA101 Commercial' },
      { entityId: 0x899002, callsign: 'ANA202', name: 'ANA202 Commercial' },
    ]);
    engine.ships.setEntityLabels([
      { entityId: 987_654_321, callsign: 'M654321', name: 'EVER VOYAGER 102' },
    ]);

    engine.pushTelemetryFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: startUtc,
      entities: [
        { entityId: 0x899001, lat: 0.5, lon: 0.5, alt: 11_200, heading: 45, speed: 240 },
        { entityId: 0x899002, lat: 25.0, lon: 121.5, alt: 8_200, heading: 90, speed: 230 },
      ],
    });
    engine.pushTelemetryFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'ships',
      timestampMs: startUtc,
      entities: [
        { entityId: 987_654_321, lat: -0.5, lon: -0.5, alt: 0, heading: 20, speed: 8.5 },
      ],
    });

    // AC-16: Toggle all 6 layers off -> every layer mesh.visible === false
    const store = useMeridianStore.getState();
    store.setLayerVisible('satellites', false);
    store.setLayerVisible('flights', false);
    store.setLayerVisible('ships', false);
    store.setLayerVisible('cables', false);
    store.setLayerVisible('earthquakes', false);
    store.setLayerVisible('clouds', false);
    engine.stepFrame(16);

    expect(engine.satellites.points.visible).toBe(false);
    expect(engine.flights.mesh.visible).toBe(false);
    expect(engine.ships.mesh.visible).toBe(false);
    expect(engine.staticLayers.cablesLine.visible).toBe(false);
    expect(engine.staticLayers.earthquakeMesh.visible).toBe(false);
    expect(engine.earth.cloudsMesh.visible).toBe(false);

    // Restore layers and test live filters (STARLINK, >= 10000 m, callsign/MMSI search)
    store.setLayerVisible('satellites', true);
    store.setLayerVisible('flights', true);
    store.setLayerVisible('ships', true);
    store.setSatelliteGroupFilter('STARLINK');
    store.setMinFlightAltitudeM(10_000);
    engine.stepFrame(16);

    expect(useMeridianStore.getState().visibleSatelliteCount).toBe(1);
    expect(engine.satellites.getVisibleNoradIds()).toEqual([59001]);
    expect(useMeridianStore.getState().visibleFlightCount).toBe(1);
    expect(engine.flights.mesh.count).toBe(1);
    expect(engine.flights.getVisibleEntityIds()).toEqual([0x899001]);

    // Callsign search narrows matches cleanly
    store.resetFilters();
    store.setSearchQuery('EVA101');
    engine.stepFrame(16);
    expect(useMeridianStore.getState().visibleFlightCount).toBe(1);
    expect(useMeridianStore.getState().searchMatches.some((m) => m.label === 'EVA101')).toBe(true);
    store.resetFilters();
    engine.stepFrame(16);

    // AC-15: Shift+Click on Earth center (lat=0, lon=0) triggers 500 km Spatial Radar Query
    engine.camera.position.set(-300, 0, 0);
    engine.camera.lookAt(0, 0, 0);
    engine.camera.updateMatrixWorld();
    engine.camera.updateProjectionMatrix();

    canvas.dispatch('pointerdown', { clientX: 640, clientY: 360, button: 0, shiftKey: true });
    canvas.dispatch('pointerup', { clientX: 640, clientY: 360, button: 0, shiftKey: true });

    expect(engine.radarLayer.isActive()).toBe(true);
    const radarResult = useMeridianStore.getState().radarQuery;
    expect(radarResult).not.toBeNull();
    expect(radarResult!.radiusKm).toBe(500);
    expect(radarResult!.flights).toEqual([0x899001]); // ~78 km from (0,0); 0x899002 is in Taipei (>10,000 km)
    expect(radarResult!.ships).toEqual([987_654_321]); // ~78 km from (0,0)

    // Regression: arming SCAN to re-target while a scan is active must survive 500 ms periodic refreshes
    useMeridianStore.getState().setRadarArmed(true);
    engine.stepFrame(600);
    expect(useMeridianStore.getState().radarArmed).toBe(true);
    expect(engine.radarLayer.isActive()).toBe(true);

    engine.clearRadarQuery();
    expect(engine.radarLayer.isActive()).toBe(false);

    // AC-14: Select ISS (25544), activate LOCK, step frames, then unlock restoring free OrbitControls
    expect(engine.selectSatelliteByNoradId(25544, false)).toBe(true);
    expect(engine.lockSelectedTarget()).toBe(true);
    expect(engine.cameraController.isLocked()).toBe(true);
    expect(controls.enabled).toBe(false);

    for (let i = 0; i < 40; i++) {
      engine.stepFrame(33);
    }
    const issPos = engine.satellites.getSatellitePosition(engine.satellites.getIndexByNoradId(25544)!)!;
    expect(engine.camera.position.distanceTo(issPos)).toBeLessThan(40);

    engine.unlockCamera();
    expect(engine.cameraController.isLocked()).toBe(false);
    expect(controls.enabled).toBe(true);
    expect(useMeridianStore.getState().lockedTarget).toBeNull();

    engine.dispose();
    expect(engine.staticLayers.isDisposed()).toBe(true);
    expect(engine.radarLayer.isDisposed()).toBe(true);
    expect(engine.cameraController.isDisposed()).toBe(true);
  });

  it('integrates Phase 4 PostProcessing Bloom, 5s FPS auto-degradation (DPR <= 1.25, Bloom OFF), and explicit quality overrides (AC-17)', () => {
    const startUtc = Date.UTC(2026, 11, 26, 0, 30, 0);
    useMeridianStore.setState({
      fps: 0,
      connectionStatus: 'offline',
      tleSource: 'loading',
      satelliteCount: 0,
      simTimeMs: startUtc,
      timeScale: 1,
      paused: false,
      qualityTier: 'high',
      qualityOverride: 'auto',
      qualityRevision: 0,
      bloomEnabled: true,
      effectiveDprCap: 2.0,
      autoDegraded: false,
    });

    const { container, canvas } = createMockDomElement();
    const renderer: RendererLike = {
      domElement: canvas as unknown as HTMLCanvasElement,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      render: vi.fn(),
      dispose: vi.fn(),
    };
    const controls: ControlsLike = {
      enableDamping: false,
      dampingFactor: 0,
      minDistance: 0,
      maxDistance: 0,
      update: vi.fn(),
      dispose: vi.fn(),
    };

    const composerRender = vi.fn();
    const composerSetPixelRatio = vi.fn();
    const composerSetSize = vi.fn();
    const composerDispose = vi.fn();
    const bloomPass = {
      enabled: true,
      strength: 0.42,
      radius: 0.38,
      threshold: 0.62,
      dispose: vi.fn(),
    };

    const engine = new MeridianEngine({
      container,
      createRenderer: () => renderer,
      createControls: () => controls,
      createWorker: () => createInlineSatelliteWorker(),
      tleText: FALLBACK_TLE_TEXT,
      earthOptions: { loadExternalTextures: false },
      initialQualityTier: 'high',
      initialQualityOverride: 'auto',
      devicePixelRatio: 2,
      bloomOptions: { strength: 0.5, radius: 0.4, threshold: 0.65 },
      createPostProcessingPipeline: () => ({
        bloomPass,
        render: composerRender,
        setSize: composerSetSize,
        setPixelRatio: composerSetPixelRatio,
        dispose: composerDispose,
      }),
    });

    // High quality starts with Bloom ON via EffectComposer and DPR = 2
    expect(engine.postProcessing.isBloomEnabled()).toBe(true);
    expect(engine.postProcessing.isUsingComposer()).toBe(true);
    expect(engine.getEffectivePixelRatio()).toBe(2);
    expect(bloomPass.strength).toBeCloseTo(0.5, 6);

    // Steady 16.6 ms frames keep quality at 'high' and render through composer
    for (let i = 0; i < 60; i++) {
      engine.stepFrame(16.6);
    }
    expect(composerRender).toHaveBeenCalledTimes(60);
    expect(renderer.render).not.toHaveBeenCalled();
    expect(useMeridianStore.getState().qualityTier).toBe('high');
    expect(useMeridianStore.getState().bloomEnabled).toBe(true);
    expect(useMeridianStore.getState().autoDegraded).toBe(false);

    // Sustained 33.3 ms (~30 FPS) over 5+ seconds triggers automatic step-down to 'medium'
    for (let i = 0; i < 155; i++) {
      engine.stepFrame(33.3);
    }

    const degradedState = useMeridianStore.getState();
    expect(degradedState.qualityTier).toBe('medium');
    expect(degradedState.bloomEnabled).toBe(false);
    expect(degradedState.autoDegraded).toBe(true);
    expect(degradedState.effectiveDprCap).toBeLessThanOrEqual(1.25);
    expect(engine.postProcessing.isBloomEnabled()).toBe(false);
    expect(engine.postProcessing.isUsingComposer()).toBe(false);
    expect(engine.getEffectivePixelRatio()).toBeLessThanOrEqual(1.25);
    expect(renderer.setPixelRatio).toHaveBeenCalledWith(1.25);
    expect(composerSetPixelRatio).toHaveBeenCalledWith(1.25);

    // Subsequent frames bypass composer and call direct renderer.render
    const directCallsBefore = (renderer.render as ReturnType<typeof vi.fn>).mock.calls.length;
    const composerCallsBefore = composerRender.mock.calls.length;
    engine.stepFrame(16.6);
    expect((renderer.render as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      directCallsBefore + 1,
    );
    expect(composerRender.mock.calls.length).toBe(composerCallsBefore);

    // Explicit user override ('high') re-enables Bloom + DPR 2 and resists sustained low FPS
    useMeridianStore.getState().setQualityOverride('high');
    for (let i = 0; i < 180; i++) {
      engine.stepFrame(33.3);
    }
    expect(useMeridianStore.getState().qualityTier).toBe('high');
    expect(useMeridianStore.getState().bloomEnabled).toBe(true);
    expect(useMeridianStore.getState().autoDegraded).toBe(false);
    expect(engine.postProcessing.isBloomEnabled()).toBe(true);
    expect(engine.getEffectivePixelRatio()).toBe(2);

    engine.dispose();
    expect(engine.postProcessing.isDisposed()).toBe(true);
    expect(composerDispose).toHaveBeenCalledTimes(1);
  });
});
