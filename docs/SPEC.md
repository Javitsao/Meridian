# Meridian — System Specification (`docs/SPEC.md`)

> **Status**: Baseline Approved (derived from [PLAN.md](./PLAN.md))  
> **Scope**: Full Roadmap (Phase 0 – Phase 4)  
> **Visual Direction**: Aerospace telemetry console, minimalist military radar, dark high-contrast HUD (`JetBrains Mono` / `IBM Plex Mono`).

---

## 1. System Overview & Target Users

**Meridian** is a browser-based 3D WebGL global digital twin and real-time telemetry visualization platform ("a living Earth"). Without installing native software, users inspect real-time orbital satellites, commercial aviation, maritime traffic, seismic events, and submarine fiber-optic cables on a physically lit 3D globe.

### Target Users
- **Primary**: Desktop browser users (engineers, analysts, aviation/space enthusiasts, demo viewers) running modern WebGL2-capable browsers.
- **Secondary**: Low-powered laptops or mobile viewers supported via graceful visual quality degradation (reduced pixel ratio / Bloom disabled).

### Locked Architectural Decisions
1. **Pure Three.js Engine**: 3D rendering lives in imperative TypeScript modules under `apps/web/src/engine/`, decoupled from React. React renders only the HUD overlay and mounts the canvas container.
2. **TypeScript Monorepo**: Managed with `pnpm` workspaces (`apps/web`, `apps/server`, `packages/shared`) sharing domain types and binary protocol codecs.
3. **Offline-First Degradation**: The entire stack boots and verifies locally with **zero external API keys and zero internet access** using bundled fallback TLEs, submarine cable GeoJSON, earthquake fixtures, procedural Earth textures, and backend Replay snapshots. When upstream feeds and keys are configured and reachable, Meridian upgrades seamlessly to live telemetry.

---

## 2. Architecture, Module Boundaries & Dependency Flow

```text
+-----------------------------------------------------------------------------+
|                         External Public Telemetry                           |
|  CelesTrak (TLE) | OpenSky / adsb.lol (ADS-B) | AISStream (AIS) | USGS      |
+------------------+----------------------------+-----------------+-----------+
                   | (2-4h + disk cache)        | (poll / WS)     | (5m poll)
                   v                            v                 v
+-----------------------------------------------------------------------------+
|               apps/server (Fastify + Native WS + TypeScript)                |
|  collectors/  -->  cache/ (EntityCache + TTL)  -->  replay/ (Record/Play)   |
|                    routes/ (REST Metadata)          ws/ (Binary Broadcast)  |
+--------------------------------------+--------------------------------------+
                                       | WS: Binary Frames (Header + N*24B)
                                       | REST: TLE, Entity Metadata, USGS
                                       v
+-----------------------------------------------------------------------------+
|                apps/web (Vite + React 18 + TypeScript + Tailwind)           |
|                                                                             |
|  network/ (TelemetryClient + Fallback)                                      |
|       |                                                                     |
|       +--> workers/propagator.worker.ts (SGP4 + Transferable Float32Array)  |
|       |                                                                     |
|       +--> store/ (Zustand state; engine reads getState() off-render-cycle) |
|       |                                                                     |
|       +--> engine/ (Pure Three.js: Earth, Satellites, Flights, Ships,       |
|       |             StaticLayers, CameraController, PostProcessing)         |
|       |                                                                     |
|       +--> components/ (React HUD: TopBar, LayerPanel, Inspector,           |
|                         TimeScrubber, RadarPanel)                           |
+-----------------------------------------------------------------------------+
```

### Workspace Packages & Strict Dependency Direction

| Package | Responsibility | Allowed Dependencies | Forbidden Dependencies |
| :--- | :--- | :--- | :--- |
| `packages/shared` | Canonical domain types, binary protocol codec (`DataView`), shared constants, pure geodetic/math utilities | None (pure TypeScript / standard JS APIs) | DOM, Three.js, React, Fastify, Node `fs`/`http` |
| `apps/server` | Upstream telemetry collectors, rate-limit protection, TTL entity cache, replay recorder/player, REST & binary WS endpoints | `packages/shared`, Fastify, `@fastify/websocket`, `ws`, Node stdlib | `apps/web`, React, Three.js, DOM |
| `apps/web` | Pure Three.js 3D globe engine, GLSL shaders, SGP4 Web Worker, Zustand state store, React HUD | `packages/shared`, `three`, `satellite.js`, `zustand`, React, Tailwind | `apps/server`, Fastify, Node server APIs |

### Internal Layering inside `apps/web/src/`
Dependency flow is strictly unidirectional:
1. `utils/` — Pure math (`latLonToVector3`, `computeSubsolarPoint`, `haversineKm`, `slerpOnSphere`). Zero React/DOM side effects.
2. `workers/` — `propagator.worker.ts` (SGP4 propagation & binary decoding). Communicates via Transferable `ArrayBuffer`/`Float32Array`.
3. `store/` — Zustand store (`useMeridianStore`). Holds UI/simulation state (`layers`, `filters`, `selectedEntity`, `lockedTarget`, `simTimeMs`, `timeScale`, `paused`, `connectionStatus`, `radarQuery`, `qualityTier`).
4. `network/` — `TelemetryClient` managing WS reconnection, binary frame dispatching, REST metadata lookups, and automatic fallback loading when offline.
5. `engine/` — Pure Three.js scene controller (`MeridianEngine`) and layer classes (`Earth`, `SatelliteLayer`, `FlightLayer`, `ShipLayer`, `StaticLayers`, `CameraController`, `PostProcessing`). Reads Zustand via `useMeridianStore.getState()` inside `requestAnimationFrame`; pushes selection/metrics updates back through store actions. Never imports React.
6. `components/` — React HUD overlays (`TopBar`, `LayerPanel`, `Inspector`, `TimeScrubber`, `RadarPanel`). Subscribes to narrow Zustand selectors; never touches Three.js objects directly.

### Internal Layering inside `apps/server/src/`
1. `config.ts` — Environment configuration (`PORT`, `MERIDIAN_MODE=auto|live|replay`, `AISSTREAM_API_KEY`, `OPENSKY_USERNAME`, `OPENSKY_PASSWORD`, `OPENSKY_BBOX`, cache TTLs).
2. `cache/entityCache.ts` — Generic in-memory `Map<number, CachedEntity<T>>` with deduplication by `uint32` ID and scheduled TTL sweep.
3. `collectors/` — Isolated I/O adapters (`celestrak.ts`, `opensky.ts`, `aisstream.ts`, `usgs.ts`) behind a uniform `TelemetryCollector` interface with rate-limit guards and graceful error fallback.
4. `replay/replayManager.ts` — Records rolling 5-minute binary frame sequences to disk and replays bundled/recorded fixtures when in `replay` mode or when upstream feeds are unavailable.
5. `server.ts` & `index.ts` — Fastify app factory (`buildServer()`) for clean unit/integration testing + CLI entry point.

---

## 3. Coordinate System, Math & Rendering Specifications

### 3.1 Geodetic to Three.js Cartesian Mapping
Three.js uses a **right-handed Y-up** coordinate system.
- `EARTH_RADIUS_KM = 6371.0`
- `EARTH_RADIUS_SCENE = 100.0`
- Given latitude $\phi = \text{degToRad}(\text{lat})$, longitude $\lambda = \text{degToRad}(\text{lon} + \text{UV\_LON\_OFFSET\_DEG})$ (default offset `0°`, aligned to equirectangular Earth textures):

$$x = -r \cdot \cos(\phi) \cdot \cos(\lambda)$$
$$y = r \cdot \sin(\phi)$$
$$z = r \cdot \cos(\phi) \cdot \sin(\lambda)$$

#### Layer Radial Clearances ($r$)
- **Earth surface**: $r = 100.0$
- **Submarine cables**: $r = 100.08$
- **Ships**: $r = 100.12$
- **Earthquake ripples**: $r = 100.15$
- **Clouds sphere**: $r = 100.60$
- **Flights**: $r = 100.35 + \max(0, \text{altMeters} / 1000) \cdot 0.05$ (prevents z-fighting at low altitude while visibly separating cruise flight levels up to ~15 km)
- **Atmosphere Fresnel shell**: $r = 102.5$ (`THREE.BackSide`, `THREE.AdditiveBlending`)
- **Satellites**: True proportional altitude $r = 100.0 \cdot (1 + \text{altKm} / 6371.0)$ (e.g., ISS at 420 km $\Rightarrow r \approx 106.59$)

Calibration verification points: **Taipei** `(25.0330°N, 121.5654°E)` and **London** `(51.5074°N, 0.0°E)` must match the equirectangular Earth texture landmasses.

### 3.2 Day/Night Terminator & Atmosphere Shaders
- **Subsolar Point**: Calculated from simulation UTC timestamp (Julian Date -> solar declination $\delta$ and Greenwich Hour Angle -> subsolar lat/lon -> unit vector `uSunDirection`).
- **Day/Night Blending (`earth.frag`)**:
  - Computes $d = \vec{N} \cdot \vec{L}$.
  - Smooth twilight transition via `smoothstep(-0.15, 0.15, d)` between day albedo (`uDayMap`) and night city lights (`uNightMap`).
  - Subtle warm amber scattering band concentrated around $d \approx 0$.
- **Fresnel Atmosphere (`atmosphere.frag`)**:
  - $I_{\text{glow}} = (1.0 - \max(\vec{N} \cdot \vec{V}, 0.0))^p$, with $p \in [3.0, 4.5]$, tinted aerospace cyan-blue (`#38bdf8` / `#0ea5e9`), modulated weakly on the night hemisphere.
- **Procedural Fallback Textures**: If `/textures/earth_day_4k.webp`, `earth_night_4k.webp`, or `earth_clouds_4k.webp` fail to load (404 / offline without downloaded NASA assets), `Earth.ts` generates deterministic procedural canvas textures (graticule, stylized ocean/continents, city light grid, soft cloud bands) so the globe renders cleanly with zero runtime errors.

### 3.3 SGP4 Satellite Propagation & Picking
- `propagator.worker.ts` parses TLE pairs using `satellite.js` (`twoline2satrec`), propagates at simulation time $t$ via `propagate(satrec, date)`, converts ECI to geodetic with `eciToGeodetic(posEci, gstime(date))`, and writes packed `[x, y, z]` coordinates into a pre-allocated `Float32Array` transferred zero-copy (`postMessage(msg, [positions.buffer])`).
- Single-satellite 90-minute orbit prediction samples 180 points (30-second steps) in the worker or utility module and renders as a single `THREE.Line`.
- **Picking Rule**: Never raycast 10,000+ satellites on `pointermove`. Perform picking only on click (`pointerdown`/`pointerup` without drag) using screen-space projection distance against the active satellite position buffer (or spatial grid).

### 3.4 Buffered Interpolation for Flights & Ships
- Frontend stores two timestamped snapshots per dynamic layer: `prev` ($t_0$) and `curr` ($t_1$), rendering one update interval behind live receipt.
- Normalized progress $\alpha = \text{clamp}\left(\frac{t_{\text{render}} - t_1}{t_1 - t_0}, 0, 1\right)$.
- Positions interpolate on the sphere via SLERP (or normalized LERP scaled to interpolated radius $r$), with forward tangent computed from spherical derivative (or interpolated heading when stationary) to orient each `InstancedMesh` matrix.

---

## 4. Interfaces, Binary Protocol & Data Contracts

### 4.1 Binary Telemetry Frame (`packages/shared/src/binaryProtocol.ts`)
To prevent precision loss for 9-digit maritime MMSI numbers (up to `999,999,999`, which exceeds IEEE-754 `float32`'s 24-bit exact integer limit of `16,777,216`), `entityId` is encoded as **`uint32`** via `DataView` (little-endian), preserving the exact 24-byte-per-entity footprint.

#### Frame Header (16 Bytes, Little-Endian)
| Offset | Type | Field | Description |
| :--- | :--- | :--- | :--- |
| `0..1` | `uint16` | `magic` | Constant `0x4D52` (`"MR"`) |
| `2` | `uint8` | `version` | Protocol version (`1`) |
| `3` | `uint8` | `layer` | `1 = FLIGHTS`, `2 = SHIPS` |
| `4..11` | `float64` | `timestampMs` | Server epoch timestamp (ms) |
| `12..15` | `uint32` | `count` | Number of entity records `N` |

#### Entity Record (24 Bytes × `N`, Little-Endian)
| Offset | Type | Field | Unit / Range |
| :--- | :--- | :--- | :--- |
| `+0` | `uint32` | `entityId` | Flight: 24-bit ICAO24 int; Ship: 9-digit MMSI int |
| `+4` | `float32` | `lat` | Degrees `[-90, 90]` |
| `+8` | `float32` | `lon` | Degrees `[-180, 180]` |
| `+12` | `float32` | `alt` | Meters above MSL (`0` for ships) |
| `+16` | `float32` | `heading` | Degrees clockwise from North `[0, 360)` |
| `+20` | `float32` | `speed` | Meters per second (`m/s`, `>= 0`) |

Total frame size = `16 + count * 24` bytes (5,000 entities = `120,016` bytes). Decoder MUST validate magic, version, layer enum, and exact byte length, throwing a typed `BinaryProtocolError` on malformed input.

### 4.2 Backend HTTP & WebSocket Endpoints (`apps/server`)

| Endpoint | Method / Protocol | Response / Contract |
| :--- | :--- | :--- |
| `/api/health` | `GET` | `200 OK`: `{ status: "ok", mode: "live" \| "replay" \| "hybrid", uptimeSec: number, counts: { satellites, flights, ships, earthquakes }, lastUpdated: { satellites, flights, ships, earthquakes } }` |
| `/api/satellites/tle` | `GET` | `200 OK` (`text/plain`): TLE dataset. Headers: `X-Meridian-Source: live \| cache \| fallback`, `X-Meridian-Updated-At: <ISO8601>`. |
| `/api/entities/:layer/:id` | `GET` | `layer ∈ {flights, ships}`, `id` = unsigned integer. `200 OK`: JSON metadata (`id`, `layer`, `callsign`, `name`, `originCountry`, `category`, optional ADS-B/AIS extras, `lat`, `lon`, `alt`, `heading`, `speed`, `lastSeenMs`). `400` on invalid params; `404` if unknown/evicted. |
| `/api/entities/:layer/:id/track` | `GET` | `200 OK`: `{ layer, entityId, source, points: EntityTrackPoint[] }` returning recorded/replay/live trajectory waypoints for 3D tracks & altitude sparklines. |
| `/api/cables/:id` | `GET` | `200 OK`: cached TeleGeography submarine cable detail (`name`, `lengthLabel`, `owners`, `suppliers`, `rfs`, `landingPoints`) or `{ id, available: false, source: "fallback" }` offline. |
| `/api/earthquakes` | `GET` | `200 OK`: `{ source: "live" \| "cache" \| "fallback", updatedAt: string, events: EarthquakeEvent[] }`. Optional `?at=<epochMs\|ISO>&windowHours=24` queries historical USGS FDSNWS window `[at - windowHours, at]`. |
| `/api/history/status` | `GET` | `200 OK`: `{ hasRecordedHistory, recording, earliestMs, latestMs, flightFrameCount, shipFrameCount, maxRetentionSec, recordedTimestamps }` reflecting only real recorded telemetry frames. |
| `/api/history/snapshot` | `GET` | `200 OK` (`?at=<epochMs\|ISO>&maxDriftMs=300000&windowHours=24`): `{ requestedMs, maxDriftMs, flights, ships, earthquakes, historyRange }` — returns nearest real recorded flight/ship frames (never synthetic demo fixtures) plus historical USGS earthquakes for `[at - windowHours, at]`. |
| `/api/replay/status` | `GET` | `200 OK`: `{ mode: "live" \| "replay", recording: boolean, frameCount: number, durationSec: number }`. |
| `/api/replay/mode` | `POST` | Body `{ mode: "live" \| "replay" \| "hybrid", enableUpstream?: boolean }` -> switches active broadcast stream (and optional upstream collector polling); returns updated status. |
| `/ws/telemetry` | `WebSocket` | Server pushes binary frames (`ArrayBuffer`) for flights (~10s cadence) and ships (~5s cadence), plus JSON text status envelopes `{ type: "status", mode, counts, serverTimeMs }`. On connect, server immediately pushes latest snapshots for flights and ships. |

### 4.3 Core Shared Domain Types (`packages/shared/src/types.ts`)
- `TelemetryLayer = 'flights' | 'ships'`
- `BinaryEntityRecord`: `{ entityId: number; lat: number; lon: number; alt: number; heading: number; speed: number }`
- `TelemetryFrame`: `{ version: number; layer: TelemetryLayer; timestampMs: number; entities: BinaryEntityRecord[] }`
- `EntityMetadata`: `{ entityId: number; layer: TelemetryLayer; callsign: string; name?: string; originCountry?: string; category?: string; lastSeenMs: number }`
- `SatelliteSummary`: `{ noradId: number; name: string; line1: string; line2: string; group?: string }`
- `EarthquakeEvent`: `{ id: string; lat: number; lon: number; depthKm: number; magnitude: number; place: string; timeMs: number }`
- `RadarQueryResult`: `{ centerLat: number; centerLon: number; radiusKm: number; satellites: number[]; flights: number[]; ships: number[] }`

---

## 5. Performance Budgets & Resource Management

| Metric | Target / Budget | Verification Strategy |
| :--- | :--- | :--- |
| Dynamic Draw Calls | `<= 1` per layer (`Satellites`, `Flights`, `Ships`, `Cables`) | Engine inspection / unit assertion on mesh hierarchy |
| Binary Codec Latency (5,000 entities) | Decode `< 1 ms`, Round-trip `< 5 ms` | Vitest micro-benchmark test |
| SGP4 Worker Tick (10,000 TLEs) | `< 16 ms` target on desktop (`< 50 ms` CI ceiling) | Node/Vitest propagation benchmark |
| Target Frame Rate | 60 FPS on modern desktop GPU; auto-degrade below 40 FPS sustained (5s) | Rolling FPS monitor + quality tier transition unit tests |
| Camera Depth Precision | `camera.near >= 0.1`, `camera.far <= 5000`, `R = 100` | CameraController config assertion |
| GPU & Worker Cleanup | Zero leaked listeners, intervals, workers, geometries, or materials | `.dispose()` unit tests + unmount verification |

---

## 6. Explicit Non-Goals

The following are **intentionally out of scope** for Meridian Phases 0–4:
1. **Authentication & Multi-Tenancy**: No user accounts, login flows, roles, or per-user saved dashboards.
2. **Long-Term Historical Database**: No SQL/time-series database persistence (PostgreSQL, TimescaleDB, Redis required). In-memory `Map` + TTL eviction + bounded 5-minute file-based Replay buffer is sufficient.
3. **Native Mobile App / Touch-First Mobile UX**: Desktop browser is the primary experience; mobile/low-end hardware receives graceful quality degradation only.
4. **Paid Commercial Data Feeds & External SLAs**: Only public/free endpoints (CelesTrak, OpenSky/adsb.lol, AISStream, USGS, TeleGeography, NASA Visible Earth) with local fallback.
5. **Server-Side Rendering (SSR) / SEO**: Pure client-side SPA + WebGL canvas.
6. **Automated Promotional Video Production**: Recording the 30-second high-resolution Demo video mentioned in Phase 4 is a manual human deliverable and excluded from automated verification gates.

---

## 7. Key Technical Risks, Compatibility & Rollback

| Risk | Impact | Mitigation & Rollback |
| :--- | :--- | :--- |
| **Upstream API Rate Limiting / IP Ban** (CelesTrak, OpenSky, missing AISStream key) | Empty globe or 429 errors | Backend enforces minimum fetch intervals (CelesTrak >= 2h, OpenSky >= 10s, USGS >= 5m), persists TLE cache to disk, and automatically falls back to bundled/recorded Replay Mode. Rollback lever: set `MERIDIAN_MODE=replay` env var. |
| **Binary Protocol Schema Drift** | Corrupted coordinates or client crashes | 16-byte header carries explicit `magic` (`0x4D52`) and `version` (`1`). Additive changes require a version bump and dual-reader migration; mismatch fails fast with structured error. |
| **Main-Thread Frame Drops from Picking / Propagation** | Jank below 60 FPS | SGP4 runs strictly inside `propagator.worker.ts` with Transferable buffers; picking runs only on click (never on `pointermove`). |
| **Missing 4K NASA Textures in Clean Checkouts / CI** | Black Earth sphere or 404 console errors | `Earth.ts` falls back seamlessly to procedural canvas textures; `scripts/fetch-textures.mjs` fetches NASA `.webp` assets on demand without bloating Git history. |
| **WebGL Context Loss or Software WebGL in Headless Environments** | Crash on low-end GPUs or CI | Engine listens to `webglcontextlost`/`webglcontextrestored`; core math, SGP4, binary protocol, cache, and server tests run in Node/Vitest without WebGL; Playwright smoke check is optional. |
| **Deployment Rollback** | Broken production release | Stateless frontend static bundle + stateless backend container (`apps/server/Dockerfile`) allow instant image/artifact rollback with zero schema migrations. |
