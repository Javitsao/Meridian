# Meridian — Acceptance Criteria (`docs/ACCEPTANCE.md`)

> Every criterion below is independently verifiable with an unambiguous binary **`PASS` / `FAIL`** outcome.  
> Criteria are tagged by roadmap phase (`P0` – `P4`).

---

## Canonical Local Build & Verification Commands

| Purpose | Command | Expected Exit Code |
| :--- | :--- | :--- |
| Full local verification gate | `./.agents/verify.sh` | `0` |
| Install workspace dependencies | `pnpm install` | `0` |
| TypeScript typecheck (all packages) | `pnpm typecheck` | `0` |
| Lint (all packages) | `pnpm lint` | `0` |
| Automated unit & integration tests | `pnpm test` | `0` |
| Production build (shared, server, web) | `pnpm build` | `0` |
| Optional browser smoke test (Phase 1+) | `pnpm test:e2e` | `0` |

> **Offline Guarantee**: `./.agents/verify.sh` MUST pass with zero external network calls and zero API keys set.

---

## Phase 0 — Monorepo Skeleton, Toolchain & Verification Baseline

### AC-01 [P0]: Monorepo Workspace Build, Lint, Typecheck & Test Gate
- **Pass Condition**: `PASS` if `./.agents/verify.sh` completes `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` across `packages/shared`, `apps/server`, and `apps/web` with exit code `0` and zero TypeScript/ESLint errors; `FAIL` otherwise.
- **Verification Method**: Run `./.agents/verify.sh` from repository root.
- **Expected Observable Result**: All four stages succeed, producing compiled artifacts (`packages/shared/dist`, `apps/server/dist`, `apps/web/dist`) and at least one passing test suite per workspace package.

### AC-02 [P0]: Binary Telemetry Protocol Codec Accuracy & Speed
- **Pass Condition**: `PASS` if `encodeTelemetryFrame` / `decodeTelemetryFrame` in `packages/shared` round-trips 5,000 entities including 9-digit ship MMSIs (e.g., `987654321`) with exact `uint32` ID equality, `lat/lon/alt/heading/speed` within `float32` tolerance (`1e-4`), rejects invalid magic/version/truncated buffers with a typed error, and decodes 5,000 entities in `< 5 ms` (`< 1 ms` typical); `FAIL` otherwise.
- **Verification Method**: Automated Vitest suite in `packages/shared`.
- **Expected Observable Result**: All binary protocol unit & performance assertions pass (`0` failures).

### AC-03 [P0]: Minimal 3D Canvas Shell & Zero-Credential Server Health
- **Pass Condition**: `PASS` if:
  1. `apps/server` boots cleanly without API keys and `GET /api/health` returns HTTP `200` with `{ status: "ok", mode, counts }`.
  2. `apps/web` mounts a pure Three.js engine with `OrbitControls` inside the dark HUD shell and exposes deterministic `.dispose()` cleanup without uncaught errors.
- **Verification Method**: Automated Vitest tests (`apps/server` Fastify `inject('/api/health')` + `apps/web` engine/store lifecycle tests) and `pnpm build`.
- **Expected Observable Result**: Health endpoint returns `200` JSON contract; web build & tests pass with exit code `0`.

---

## Phase 1 — Pure Frontend Day/Night Earth & Real-Time Satellites

### AC-04 [P1]: Geodetic-to-3D Coordinate Calibration
- **Pass Condition**: `PASS` if `latLonAltToCartesian` maps Equator/Prime Meridian `(0, 0, 0)`, North Pole `(90, 0, 0)`, South Pole `(-90, 0, 0)`, Taipei `(25.0330, 121.5654, 0)`, and London `(51.5074, 0, 0)` to right-handed Y-up vectors at radius `100` within `< 1e-4` error, and inverse conversion round-trips within `< 1e-3` deg; `FAIL` otherwise.
- **Verification Method**: Automated Vitest unit suite in `packages/shared` / `apps/web/src/utils`.
- **Expected Observable Result**: All coordinate transform and subsolar point tests pass.

### AC-05 [P1]: Day/Night Earth Shader, Atmosphere Fresnel & Procedural Fallback
- **Pass Condition**: `PASS` if `Earth.ts` constructs:
  1. Globe mesh with custom GLSL vertex/fragment shaders driven by UTC `uSunDirection` uniform and day/night smoothstep blending.
  2. Fresnel atmosphere outer shell at radius `1.025 * R` with `THREE.BackSide` and `THREE.AdditiveBlending`.
  3. Rotating cloud layer mesh.
  4. Procedural fallback texture generation when 4K `.webp` textures are absent (zero unhandled rejections).
- **Verification Method**: Unit tests validating shader uniforms/materials/fallback creation + optional Playwright WebGL render check confirming non-blank canvas and zero console errors.
- **Expected Observable Result**: Tests pass; rendered frame displays lit hemisphere, dark hemisphere with night lights, and cyan rim glow.

### AC-06 [P1]: Web Worker SGP4 Satellite Propagation & Single Draw Call
- **Pass Condition**: `PASS` if `propagator.worker.ts` parses bundled TLE records via `satellite.js`, computes ECI -> GMST -> Geodetic -> XYZ coordinates into a Transferable `Float32Array`, propagates 10,000 TLEs in `< 50 ms` per tick (CI benchmark ceiling), and `SatelliteLayer` renders all satellites in `<= 1` draw call (`Points` or `InstancedMesh`); `FAIL` otherwise.
- **Verification Method**: Automated Vitest propagation/benchmark test + `SatelliteLayer` draw-call structure test.
- **Expected Observable Result**: Benchmark meets latency ceiling; zero NaN coordinates for valid TLEs; `SatelliteLayer` exposes exactly 1 satellite render primitive.

### AC-07 [P1]: Satellite Selection, 90-Minute Orbit Prediction & Inspector HUD
- **Pass Condition**: `PASS` if clicking a satellite (verified with ISS NORAD `25544`) selects it without running per-frame `pointermove` 10k raycasts, generates a 90-minute predicted 3D orbit curve (180 samples) with finite points above Earth surface, and displays Name, NORAD ID, Altitude (km), and Velocity (km/s) in `Inspector`; `FAIL` otherwise.
- **Verification Method**: Automated unit tests for click-picking, 90-minute orbit trajectory generator, and `Inspector` component rendering + optional Playwright click flow.
- **Expected Observable Result**: ISS selection populates HUD fields accurately and attaches a single orbit `THREE.Line` geometry.

### AC-08 [P1]: TimeScrubber Simulation Controls
- **Pass Condition**: `PASS` if `TimeScrubber` supports `Pause`, `1x`, `10x`, `100x`, `1000x`, and `LIVE` reset, advancing `simTimeMs` at the selected multiplier (0 when paused) and propagating updated time to `TopBar` UTC clock, Earth `uSunDirection`, and SGP4 worker; `FAIL` otherwise.
- **Verification Method**: Automated Vitest store + component tests with fake timers.
- **Expected Observable Result**: Simulation clock advances deterministically at `0x`, `1x`, `10x`, `100x`, and `1000x`, and `LIVE` snaps back to current UTC time.

---

## Phase 2 — Backend Telemetry Proxy, Binary WS & Dynamic Air/Sea Layers

### AC-09 [P2]: Backend REST Endpoints & Upstream Collector Guards
- **Pass Condition**: `PASS` if `apps/server` serves `/api/health`, `/api/satellites/tle`, `/api/entities/:layer/:id`, and `/api/earthquakes` matching `docs/SPEC.md` schemas, enforces minimum polling intervals per collector (preventing upstream burst requests), and serves cached/fallback payloads when upstream HTTP/WS fails; `FAIL` otherwise.
- **Verification Method**: Fastify `inject()` integration tests with mocked/unreachable upstream collectors.
- **Expected Observable Result**: All endpoints return expected status codes, headers (`X-Meridian-Source`), and JSON/TLE payloads offline.

### AC-10 [P2]: In-Memory EntityCache Deduplication & TTL Eviction
- **Pass Condition**: `PASS` if `EntityCache` updates existing entities in place by `uint32` ID (no duplicates) and evicts entries older than configured TTL (e.g., 15 min for ships, 60 s for flights) upon sweep; `FAIL` otherwise.
- **Verification Method**: Automated Vitest tests with controllable clock.
- **Expected Observable Result**: Deduplicated counts match unique IDs; expired entities are removed deterministically and return `404` on metadata lookup.

### AC-11 [P2]: Binary WebSocket Broadcast & Replay Mode Fallback
- **Pass Condition**: `PASS` if:
  1. Connecting to `WS /ws/telemetry` immediately delivers valid binary frames decodable by `decodeTelemetryFrame` for flights and ships plus a JSON `status` frame.
  2. `GET /api/replay/status` and `POST /api/replay/mode` toggle between `live` and `replay` modes.
  3. Recording + replaying a multi-frame sequence reproduces entity counts and coordinates deterministically offline.
- **Verification Method**: Fastify WebSocket integration test connecting a real `ws` client to an ephemeral local port.
- **Expected Observable Result**: Client receives valid binary `FLIGHTS` and `SHIPS` frames within `2000 ms` of connection with zero protocol errors.

### AC-12 [P2]: FlightLayer & ShipLayer InstancedMesh + Buffered Interpolation
- **Pass Condition**: `PASS` if `FlightLayer` and `ShipLayer` each render 5,000+ entities using `<= 1` `InstancedMesh` draw call, interpolate smoothly between `prev` and `curr` snapshots across $\alpha \in [0, 1]$ without radius dipping below minimum clearance or sudden teleportation, and orient instances along their movement tangent/heading; `FAIL` otherwise.
- **Verification Method**: Automated Vitest tests verifying `InstancedMesh` count/matrices, geodesic midpoint accuracy, and NaN-free quaternions across antimeridian (`±180°`) crossings.
- **Expected Observable Result**: Interpolated positions follow great-circle arc across antimeridian and maintain `<= 1` mesh per layer.

---

## Phase 3 — Advanced Layers & War-Room Interactions

### AC-13 [P3]: Submarine Cables & USGS Earthquake Ripples
- **Pass Condition**: `PASS` if `StaticLayers` loads bundled submarine cable GeoJSON into a single `LineSegments` draw call above Earth surface (`r > 100`) and renders USGS earthquake events with magnitude-proportional expanding/fading 3D ripple rings updated over time; `FAIL` otherwise.
- **Verification Method**: Automated Vitest unit tests for GeoJSON-to-`LineSegments` geometry builder and earthquake ripple animation state.
- **Expected Observable Result**: Non-empty finite vertex positions at expected radius; earthquake ripple scale/opacity progresses smoothly with elapsed time.

### AC-14 [P3]: Lock-On Camera Tracking (`CameraController`)
- **Pass Condition**: `PASS` if activating `LOCK` on any selected satellite, flight, or ship smoothly interpolates the camera toward a third-person follow offset, tracks target motion frame-over-frame without NaN/gimbal lock (including polar passes), and cleanly restores free `OrbitControls` upon unlock or `Escape`; `FAIL` otherwise.
- **Verification Method**: Automated Vitest tests simulating multi-frame target movement (including near-pole coordinates) and lock/unlock transitions.
- **Expected Observable Result**: Camera converges within tolerance of target follow point and immediately releases control on unlock.

### AC-15 [P3]: Spatial Radar Query (500 km Surface Radius)
- **Pass Condition**: `PASS` if triggering a Spatial Radar Query at `(lat, lon)` with radius `500 km` draws a geodesic scan ring on the globe surface and returns all and only flights, ships, and overhead satellites whose sub-entity ground coordinates lie within `<= 500 km` great-circle distance (Haversine); `FAIL` otherwise.
- **Verification Method**: Automated Vitest tests covering boundary entities (`499 km` included, `501 km` excluded), antimeridian wrap-around, and `RadarPanel` list rendering.
- **Expected Observable Result**: Exact set match on boundary cases; zero false positives/negatives.

### AC-16 [P3]: LayerPanel Toggles, Filters & Entity Search
- **Pass Condition**: `PASS` if `LayerPanel` toggles visibility of all 6 layers (`Satellites`, `Flights`, `Ships`, `Cables`, `Earthquakes`, `Clouds`) independently and applies live filters (satellite group/name e.g. `STARLINK`, flight minimum altitude e.g. `>= 10000 m`, and callsign/NORAD/MMSI search) with matching visible counts; `FAIL` otherwise.
- **Verification Method**: Automated Vitest tests on filter predicates, Zustand store actions, and `LayerPanel` UI interactions.
- **Expected Observable Result**: Hidden layers set `mesh.visible = false`; filtered entity sets match predicate results exactly.

---

## Phase 4 — Polish, Performance Auto-Degradation & Deployment Readiness

### AC-17 [P4]: Selective Bloom & FPS Auto-Degradation
- **Pass Condition**: `PASS` if `PostProcessing` applies configurable Bloom and the performance monitor automatically steps down quality tier (disabling Bloom and capping DPR `<= 1.25`) after sustained `< 40 FPS` over a 5-second window, while respecting explicit user quality override; `FAIL` otherwise.
- **Verification Method**: Automated Vitest state-machine tests feeding synthetic frame-time samples (`16.6 ms` vs `33.3 ms` over 5+ seconds).
- **Expected Observable Result**: Quality tier degrades deterministically under sustained low FPS and does not flap on transient single-frame spikes.

### AC-18 [P4]: Deployment Artifacts, Texture Fetch Script & README
- **Pass Condition**: `PASS` if `apps/server/Dockerfile`, `apps/web/Dockerfile`, `scripts/fetch-textures.mjs`, and root `README.md` exist, Dockerfiles pass syntax/build-context checks (valid referenced paths and workspace commands), and `README.md` accurately documents offline startup, environment variables, and `./.agents/verify.sh`; `FAIL` otherwise.
- **Verification Method**: File existence and content verification + `node --check scripts/fetch-textures.mjs` + `./.agents/verify.sh`.
- **Expected Observable Result**: All deployment files reference valid paths/scripts and pass syntax checks.

---

## Manual Deliverables (Outside Automated Gate)
- **30-second High-Resolution Demo Video** (Phase 4): Produced manually by the project owner once Phase 4 visual tuning is complete.
