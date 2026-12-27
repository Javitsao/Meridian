# Meridian

**Meridian** is a browser-based 3D WebGL global real-time telemetry visualization platform ("a living Earth") combining physically lit Day/Night Earth rendering, Web Worker SGP4 orbital satellites, real-time commercial aviation (ADS-B), maritime vessels (AIS), global seismic events (USGS), and submarine fiber-optic cables inside a minimalist dark aerospace HUD.

> **Offline-First Guarantee**: Everything builds, runs, and passes `./.agents/verify.sh` locally with **zero external API keys and zero internet access** using bundled TLE/cable/earthquake fixtures, procedural Earth textures, and the backend Replay engine. When upstream feeds and API keys are provided, Meridian upgrades seamlessly to live telemetry.

---

## Core Capabilities

- **Physically Lit 3D Globe & Adaptive Multi-Basemap HD Zoom (`Earth.ts`, `SurfaceTileLayer.ts`)**: Custom GLSL Day/Night terminator shader driven by UTC subsolar point (`uSunDirection`), ocean specular sunglint, warm amber sunset/sunrise twilight band, 1-click **Day/Night vs Full Daylight** lighting toggle, street-level zoom down to ~14 km surface altitude (`MIN_CAMERA_DISTANCE = 100.22`) with 6 switchable surface basemaps (**ESRI HD Satellite**, **Satellite+Labels**, **OpenStreetMap Streets**, **ESRI Topographic**, **ESRI Dark Tactical**, and **Offline Globe**) streaming curved Web Mercator tiles (`z = 3..16`) with automatic ocean-placeholder fallback, rotating cloud sphere (auto-fading completely out at close zoom), additive Fresnel atmosphere shell (`1.025 R`), and zero-error procedural canvas fallback textures.
- **Real-Time Orbital Satellites (`propagator.worker.ts`, `SatelliteLayer.ts`)**: Off-thread `satellite.js` SGP4 propagation transferred via zero-copy `Float32Array`, single-draw-call GPU rendering (`Points`), click-only picking (never per-frame `pointermove` raycasts), and 90-minute 3D orbit prediction (`180` samples).
- **Binary Telemetry Proxy & Dynamic Air/Sea Layers (`apps/server`, `FlightLayer.ts`, `ShipLayer.ts`)**: Fastify + WebSocket proxy pushing compact little-endian binary frames (16-byte header + 24 bytes per entity with exact `uint32` ICAO24/MMSI IDs), in-memory TTL `EntityCache`, recognizable single-draw-call 3D commercial jet & container vessel silhouettes with **zoom-compensated screen-consistent scaling**, buffered spherical SLERP interpolation, and rolling Replay recording/playback.
- **Advanced Geospatial Layers & War-Room Interactions**:
  - Complete **TeleGeography global submarine fiber-optic cable dataset (`~735` cables)** rendered in a single `LineSegments` draw call (`apps/web/public/data/submarine_cables.geojson`, refreshable via `pnpm fetch:cables`), paired with magnitude-proportional expanding 3D USGS earthquake ripples (`InstancedMesh`).
  - **Real Historical Point-in-Time Replay (`TimeScrubber`, `/api/history/*`)**: Jump to any past UTC timestamp (or scrub the continuously recorded real traffic archive) to view exact astronomical Day/Night Earth sunlight, SGP4 satellite orbits, real historical USGS earthquakes (`[T-24h, T]`), and real recorded flights/ships closest to `T` without faking synthetic traffic when no recording exists.
  - **Mouse-Tracked Globe Control & Lock-On Camera (`CameraController.ts`)**: Altitude-calibrated 1:1 cursor-tracking drag rotation across all zoom levels, plus smooth third-person Lock-On tracking for any selected satellite, flight, or ship (including near-polar passes) with instant `Escape` / `UNLOCK` release.
  - **Spatial Radar (`RadarLayer.ts`, `RadarPanel.tsx`)**: 500 km geodesic surface Haversine scan listing overhead satellites, flights, and ships inside the scan radius.
  - **Multi-Language HUD, Layers, Filters & Search (`TopBar.tsx`, `LayerPanel.tsx`)**: Instant UI language switcher (`English`, `繁體中文`, `简体中文`, `日本語`), independent toggles for all 6 layers (`Satellites`, `Flights`, `Ships`, `Cables`, `Earthquakes`, `Clouds`), **Telemetry Feed** switcher (`OFFLINE DEMO` vs `LIVE FEEDS`), satellite group filter (e.g., `STARLINK`), flight minimum altitude filter (e.g., `>= 10,000 m`), and live callsign / NORAD ID / MMSI search.
- **Selective Bloom & FPS Auto-Degradation (`PostProcessing.ts`, `PerformanceMonitor.ts`)**: Configurable `EffectComposer` + `UnrealBloomPass` highlighting night lights, orbit lines, cables, and bright telemetry markers, paired with a rolling 5-second FPS monitor that automatically steps down quality (`high` -> `medium` -> `low`, disabling Bloom and capping DPR `<= 1.25`) under sustained `< 40 FPS`, while strictly respecting explicit user quality overrides (`AUTO` / `HIGH` / `MED` / `LOW`).

---

## Prerequisites

- **Node.js** `>= 20.0.0`
- **pnpm** `>= 9.0.0`
- *(Optional)* **Docker** for container builds (`apps/server/Dockerfile`, `apps/web/Dockerfile`)
- *(Optional)* **`cwebp`** or **`ffmpeg`** for `.webp` transcoding when fetching 4K NASA textures

---

## Offline Quick Start (Zero API Keys)

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Launch both the backend telemetry proxy (http://127.0.0.1:3001) and Vite 3D frontend (http://localhost:5173)
pnpm dev

# Optional: custom backend port (Vite proxy updates automatically) or forwarded Vite flags
PORT=3002 pnpm dev
pnpm dev -- --port 5174 --host
pnpm dev --help
```

Or run the backend and frontend in separate terminals:

```bash
# Terminal 1: Start the telemetry backend proxy in offline Replay mode (http://127.0.0.1:3001)
pnpm dev:server

# Terminal 2: Launch the Vite 3D frontend (http://localhost:5173)
#             Vite proxies /api and /ws to MERIDIAN_API_UPSTREAM (default http://127.0.0.1:3001)
pnpm dev:web
```

> Running `pnpm dev:web` standalone without the backend also works — the frontend automatically falls back to bundled TLEs, submarine cables, earthquakes, and procedural Earth textures (with flights/ships offline until the backend connects).

### Switching Between Offline Demo & Live Public Data

By default, Meridian starts in offline `replay` (`OFFLINE DEMO`) mode (`2,500` bundled satellites, `320` demo flights, `320` demo ships, **`735` real global submarine cables**, `10` earthquakes) so it works reliably with zero API keys or internet access.

To fetch live global public feeds with **zero API keys required** (**CelesTrak** 10,000+ satellites, **USGS** 24h earthquakes, **OpenSky** global flights, and **Open Waters AIS** thousands of real global maritime vessels across 12 major shipping corridors) while continuously recording real history for Point-in-Time scrubbing:
- **In the HUD**: Click `LIVE FEEDS` under **TELEMETRY FEED** in the left panel (`LayerPanel`) to enable live feeds dynamically (with automatic fallback if an upstream is unreachable).
- **From the CLI**: Pass environment variables directly in your shell (`.env` files are not auto-loaded):
  ```bash
  MERIDIAN_MODE=hybrid pnpm dev
  # Or with optional personal API keys for higher quotas & disk history persistence:
  MERIDIAN_MODE=hybrid MERIDIAN_CACHE_DIR=apps/server/.cache OPENWATERS_API_KEY=<token> AISSTREAM_API_KEY=<key> OPENSKY_USERNAME=<user> OPENSKY_PASSWORD=<pass> pnpm dev
  ```
- **Via REST API** (`enableUpstream` defaults to `false` when switching from offline `replay` mode so automated tests stay offline; set `"enableUpstream": true` to actively start upstream collectors, or `"enableUpstream": false` to pause them):
  ```bash
  curl -s http://127.0.0.1:3001/api/health
  curl -s -X POST http://127.0.0.1:3001/api/replay/mode \
    -H 'Content-Type: application/json' \
    -d '{"mode":"hybrid","enableUpstream":true}'
  ```

---

## Interactive Controls & Shortcuts

| Action | Control |
| :--- | :--- |
| **Orbit / Zoom** | Left-drag to rotate globe (1:1 surface-tracked to cursor across all zoom depths); scroll wheel to zoom; focus canvas + `Arrow` keys / `+` / `-` for keyboard navigation |
| **Toggle Sidebars / Zen View** | Click panel collapse buttons or press `H` to toggle sidebars; press `/` to focus Search; press `R` to arm Spatial Radar |
| **Language Switcher** | Select `English`, `繁體中文`, `简体中文`, or `日本語` from the top-right dropdown in `TopBar` |
| **Inspect Entity** | Click any satellite, 3D aircraft, 3D vessel, earthquake ripple, or submarine cable to inspect telemetry, 3D trajectories, altitude/depth comparison scales, or landing points |
| **Lock-On Camera** | Click `LOCK` in Inspector or press `L` to follow target; press `Esc` or `UNLOCK` to release |
| **500 km Spatial Radar** | `Shift+Click` or `Alt+Click` on the globe, click `SCAN` in `RadarPanel`, or pick a preset (`Taipei`, `London`, `Tokyo`) |
| **Time Simulation & History** | `Space` to pause/resume; `1x`–`1000x`, `LIVE`, or click `HISTORY` in `TimeScrubber` to jump to any past UTC timestamp / scrub recorded real traffic |
| **Layer Toggles & Filters** | Toggle all 6 layers, filter satellite groups (`STARLINK`, `STATIONS`, etc.), flight altitude (`>= 10 km`), or search in `LayerPanel` |
| **Earth Lighting Mode** | Switch between `DAY / NIGHT` (real-time UTC shadow, city lights & sunset terminator) and `FULL DAYLIGHT` in `LayerPanel` |
| **Telemetry Feed Mode** | Switch between `OFFLINE DEMO` (offline fixtures) and `LIVE FEEDS` (live CelesTrak / OpenSky / Open Waters AIS / USGS + history recorder) in `LayerPanel` |
| **Render Quality / Bloom** | Switch between `AUTO`, `HIGH` (Bloom ON, DPR `<= 2.00x`), `MED` (Bloom OFF, DPR `<= 1.25x`), and `LOW` (Bloom OFF, DPR `<= 1.00x`) in `LayerPanel` |

---

## Optional: Fetch 4K NASA Earth Textures

Large `.webp`/`.jpg` satellite textures are intentionally excluded from Git history (`.gitignore`). Without them, `Earth.ts` renders deterministic procedural continents, oceans, night city lights, and clouds.

To download NASA Visible Earth Blue Marble, Black Marble, and Cloud textures on demand:

```bash
# Inspect target paths & source URLs offline (zero network access)
node scripts/fetch-textures.mjs --dry-run

# Download textures into apps/web/public/textures/
pnpm fetch:textures
# or selectively:
node scripts/fetch-textures.mjs --only day,night --force
```

When `cwebp` or `ffmpeg` is available on `PATH`, downloaded images are automatically transcoded to `4096x2048` `.webp` (`earth_day_4k.webp`, `earth_night_4k.webp`, `earth_clouds_4k.webp`). Otherwise, native `.jpg`/`.png` files are saved and auto-detected by Vite.

### Refresh Full Submarine Cable Dataset

The full TeleGeography global submarine cable dataset (~735 cables) is already bundled in `apps/web/public/data/submarine_cables.geojson`. To refresh it from TeleGeography v3:

```bash
node scripts/fetch-cables.mjs --dry-run
pnpm fetch:cables -- --force
```

---

## Environment Variables

All environment variables are optional. By default, `apps/server` runs offline in `replay` mode with zero credentials.

| Variable | Scope | Default | Description |
| :--- | :--- | :--- | :--- |
| `HOST` | `server` | `127.0.0.1` | Bind interface (`0.0.0.0` in Docker containers) |
| `PORT` | `server` | `3001` | HTTP & WebSocket server port |
| `MERIDIAN_MODE` | `server` | `replay` | Telemetry mode: `replay` (offline fixtures), `live` (upstream feeds), `hybrid` (live with replay fallback), or `auto` (resolves to `hybrid` when live credentials are configured, otherwise `replay`) |
| `OPENWATERS_API_KEY` | `server` | *(unset)* | Optional personal token for [Open Waters AIS](https://ais.openwaters.io/) (anonymous free tier works out of the box with zero key; token raises rate & bbox limits) |
| `OPENWATERS_MIN_INTERVAL_MS` | `server` | `4000` | Minimum Open Waters AIS corridor poll interval (ms; default `4000` = max 15 req/min) |
| `AISSTREAM_API_KEY` | `server` | *(unset)* | Optional free API key from [aisstream.io](https://aisstream.io/) for supplementary live AIS WebSocket ingestion |
| `AIRLABS_API_KEY` | `server` | *(unset)* | Optional free API key from [AirLabs](https://airlabs.co/) to upgrade flight route cards from zero-key great-circle ETD/ETA estimation to official scheduled/actual departure & arrival times, delays, terminals, and gates |
| `OPENSKY_USERNAME` | `server` | *(unset)* | Optional OpenSky Network username for higher ADS-B quota |
| `OPENSKY_PASSWORD` | `server` | *(unset)* | Optional OpenSky Network password |
| `OPENSKY_BBOX` | `server` | *(unset)* | Optional ADS-B bounding box `"lamin,lomin,lamax,lomax"` (e.g. `"18,105,46,148"` for East Asia) |
| `FLIGHT_TTL_MS` | `server` | `60000` | In-memory flight cache TTL (ms) before eviction |
| `SHIP_TTL_MS` | `server` | `900000` | In-memory ship cache TTL (ms; default 15 min) before eviction |
| `CELESTRAK_MIN_INTERVAL_MS` | `server` | `7200000` | Minimum CelesTrak TLE upstream poll interval (ms; default 2 h) |
| `OPENSKY_MIN_INTERVAL_MS` | `server` | `10000` | Minimum OpenSky ADS-B upstream poll interval (ms; default 10 s) |
| `USGS_MIN_INTERVAL_MS` | `server` | `300000` | Minimum USGS earthquake upstream poll interval (ms; default 5 m) |
| `FLIGHT_BROADCAST_INTERVAL_MS` | `server` | `10000` | WebSocket binary flight snapshot broadcast cadence (ms) |
| `SHIP_BROADCAST_INTERVAL_MS` | `server` | `5000` | WebSocket binary ship snapshot broadcast cadence (ms) |
| `MERIDIAN_HISTORY_MAX_DURATION_MS` | `server` | `21600000` | Rolling live history archive retention window (ms; default 6 hours) for `/api/history/*` |
| `MERIDIAN_CACHE_DIR` | `server` | *(unset)* | Optional local directory for persisting CelesTrak TLE cache & historical `.mrrp` + metadata archives |
| `MERIDIAN_CORS_ORIGINS` | `server` | *(loopback only)* | Comma-separated extra allowed HTTP/HTTPS CORS origins (e.g. `https://meridian.example.com`) |
| `MERIDIAN_API_UPSTREAM` | `web-docker` | `http://server:3001` | Upstream backend URL proxied by Nginx for `/api/` and `/ws/` in `apps/web/Dockerfile` |
| `MERIDIAN_TEXTURE_DIR` | `scripts` | `apps/web/public/textures` | Optional output directory override for `scripts/fetch-textures.mjs` |

---

## Backend HTTP & WebSocket API

| Endpoint | Method / Protocol | Purpose & Key Response Fields |
| :--- | :--- | :--- |
| `/` | `GET` | Service discovery metadata (`service`, `status`, `mode`, `upstreamEnabled`, `binaryProtocol`, `endpoints`, `methods`) |
| `/api/health` | `GET` | Service status, active `mode` (`live \| replay \| hybrid`), `upstreamEnabled`, `uptimeSec`, `counts`, and ISO `lastUpdated` timestamps |
| `/api/geo/timezone` | `GET` | Zero-key cached IP-to-IANA timezone lookup (GeoJS primary, ipwho.is fallback) for automatic HUD clock & schedule localization (returns zero-I/O `{ source: "fallback", timeZone: null }` offline) |
| `/api/satellites/tle` | `GET` | Active TLE catalog (`text/plain`) with `X-Meridian-Source`, `X-Meridian-Updated-At`, `Cache-Control`, and `ETag` (`304 Not Modified` supported) |
| `/api/entities/index` | `GET` | Compact index of active flights & ships (`{ flights: [{ entityId, callsign, name }], ships: [...] }`) for chaining into `/api/entities/:layer/:id` |
| `/api/entities/:layer/:id` | `GET` | Detailed metadata `{ id, entityId, layer, callsign, name, originCountry, category, verticalRateMs, baroAltitudeM, geoAltitudeM, squawk, onGround, destination, draughtM, lengthM, beamM, lat, lon, alt, heading, speed, lastSeenMs }` by `uint32` `entityId` (optional `?includeHistory=true` to query archived historical records; `400` invalid, `404` unknown) |
| `/api/entities/:layer/:id/track` | `GET` | O(1) chronological trajectory waypoints `{ layer, entityId, source, points: [{ timestampMs, lat, lon, alt, heading, speed }] }` for 3D flight/ship tracks & altitude profile charts |
| `/api/cables/:id` | `GET` | Cached TeleGeography submarine cable detail proxy (`name`, `lengthLabel`, `owners`, `suppliers`, `rfs`, `isPlanned`, `landingPoints`) with negative caching, `Cache-Control`, and graceful offline `{ available: false }` fallback |
| `/api/earthquakes` | `GET` | `{ source, updatedAt, events: [{ id, lat, lon, depthKm, magnitude, place, timeMs }] }` (supports optional `?at=<epochMs\|ISO>&windowHours=24` for historical USGS queries; `windowHours` requires `at`) |
| `/api/history/status` | `GET` | Recorded live-traffic history range (`hasRecordedHistory`, `recording`, `earliestMs`, `latestMs`, `flightFrameCount`, `shipFrameCount`, `recordedTimestamps`) |
| `/api/history/snapshot` | `GET` | Point-in-time snapshot (`?at=<epochMs\|ISO>&maxDriftMs=300000&windowHours=24&includeIndex=true`) supporting `br`/`gzip` HTTP compression; returns nearest real recorded flights/ships (never fake demo data) plus real USGS earthquakes in `[at-windowHours, at]` |
| `/api/replay/status` | `GET` | `{ mode: "live" \| "replay", serverMode: "live" \| "replay" \| "hybrid", streamSource: "live" \| "replay", upstreamEnabled: boolean, recording: boolean, frameCount: number, durationSec: number }` |
| `/api/replay/mode` | `POST` | Switch active stream mode with strict JSON body `{ "mode": "live" \| "replay" \| "hybrid", "enableUpstream"?: boolean }` (rejects unknown fields with `400`, disallowed `Origin` with `403`) |
| `/ws/telemetry` | `WebSocket` | Enforces the same `Origin` allowlist as HTTP (`loopback` + `MERIDIAN_CORS_ORIGINS`, non-browser clients without `Origin` permitted). Pushes JSON status envelope `{ type: "status", mode, upstreamEnabled, counts, serverTimeMs }` + periodic binary frames (initial snapshots preserve original capture timestamps) |

### Binary WebSocket Wire Format (`WS /ws/telemetry`)

All multi-byte fields are **little-endian** (read via `DataView`). Total frame byte length is always `16 + count * 24`.

| Frame Section | Byte Offset | Type | Field | Description / Units |
| :--- | :---: | :---: | :--- | :--- |
| **Header (16 B)** | `0..1` | `uint16 LE` | `magic` | `0x4D52` (`"MR"`, wire bytes `52 4D`) |
| | `2` | `uint8` | `version` | Protocol version (`1`) |
| | `3` | `uint8` | `layer` | `1 = flights`, `2 = ships` |
| | `4..11` | `float64 LE` | `timestampMs` | Capture epoch time in ms (**note**: 4-byte offset, read with `DataView.getFloat64(4, true)`) |
| | `12..15` | `uint32 LE` | `count` | Number of entity records `N` |
| **Record (24 B × N)** | `+0..+3` | `uint32 LE` | `entityId` | Exact unsigned 32-bit ID (24-bit ICAO24 for flights, 9-digit MMSI for ships) |
| | `+4..+7` | `float32 LE` | `lat` | Latitude in degrees `[-90, 90]` |
| | `+8..+11` | `float32 LE` | `lon` | Longitude in degrees `[-180, 180]` |
| | `+12..+15` | `float32 LE` | `alt` | Altitude in meters above MSL (`0` for ships) |
| | `+16..+19` | `float32 LE` | `heading` | Heading in degrees clockwise from true North `[0, 360)` |
| | `+20..+23` | `float32 LE` | `speed` | Ground speed in meters per second (`m/s`, `>= 0`) |

---

## Deployment

Both Dockerfiles build from the **repository root** so workspace package `@meridian/shared` is compiled and linked cleanly.

### Docker (Backend & Frontend)

```bash
# Build backend telemetry proxy image
docker build -f apps/server/Dockerfile -t meridian-server:local .

# Build static WebGL frontend + Nginx reverse-proxy image
# (Optional: run `pnpm fetch:textures` before building to bundle 4K NASA Earth textures into the image)
docker build -f apps/web/Dockerfile -t meridian-web:local .

# Run standalone containers
docker run --rm -p 3001:3001 -e MERIDIAN_MODE=replay meridian-server:local
docker run --rm -p 8080:80 -e MERIDIAN_API_UPSTREAM=http://host.docker.internal:3001 meridian-web:local

# Or run the full stack together via Docker Compose (http://127.0.0.1:8080)
docker compose up --build
```

### Cloud / Managed Hosting
- **Frontend (`apps/web`)**: Deploy the static Vite build (`pnpm --filter @meridian/shared build && pnpm --filter @meridian/web build`, output directory `apps/web/dist`) to **Vercel** or **Cloudflare Pages**, proxying `/api/*` and `/ws/*` to your backend origin (or deploy `apps/web/Dockerfile` with `MERIDIAN_API_UPSTREAM=https://<your-backend>`).
- **Backend (`apps/server`)**: Deploy `apps/server/Dockerfile` to **Fly.io**, **Railway**, or any VPS container host. Set `MERIDIAN_MODE=replay` for guaranteed zero-key demo resilience or `MERIDIAN_MODE=hybrid` alongside `AISSTREAM_API_KEY` / `OPENSKY_*` for live feeds.
- **Rollback**: Both containers and static bundles are stateless (no external database migrations). Tag releases immutably (e.g., `meridian-server:<git-sha>`) for instant image rollback, or switch to offline replay without restart via `POST /api/replay/mode` with `{"mode":"replay"}` (or env `MERIDIAN_MODE=replay`).

---

## Verification & Workspace Commands

| Command | Description |
| :--- | :--- |
| `pnpm dev` | Launch both `@meridian/server` (`127.0.0.1:3001`) and `@meridian/web` (`localhost:5173`) with automatic proxy alignment (`pnpm dev --help` for options) |
| `pnpm dev:server` | Start only the Fastify + WebSocket backend telemetry proxy (`node apps/server/dist/index.js --help` for server env reference) |
| `pnpm dev:web` | Start only the Vite frontend dev server (offline fallback mode if backend is stopped) |
| `./.agents/verify.sh` (or `pnpm verify`) | Canonical offline verification gate: typecheck, ESLint, Vitest, and production build |
| `pnpm typecheck` | Run TypeScript strict typechecks across `packages/shared`, `apps/server`, and `apps/web` |
| `pnpm lint` | Run ESLint across all packages, E2E specs, and scripts |
| `pnpm test` | Run automated Vitest unit & integration suites across all packages |
| `pnpm build` | Build production artifacts (`packages/shared/dist`, `apps/server/dist`, `apps/web/dist`) |
| `pnpm test:e2e` | Run Playwright headless Chromium WebGL + backend proxy E2E smoke test |
| `pnpm fetch:textures` | Download optional 4K NASA Earth textures (`--help`, `--dry-run`, `--only`, `--out-dir`, `--timeout-ms`, `--force`) |
| `pnpm fetch:cables` | Refresh the full TeleGeography submarine cable GeoJSON dataset (`--help`, `--dry-run`, `--out`, `--timeout-ms`, `--force`) |

---

## Troubleshooting

- **Port `3001` already in use**: Run with another port (`PORT=3002 pnpm dev`) — `pnpm dev` automatically points Vite's proxy to the custom port (or reuses an existing Meridian backend already running on that port).
- **Seeing fixed round entity counts (`2,500` / `320` / `10`)**: You are in default offline `REPLAY` mode. Click **LIVE FEEDS** in the left panel or launch with `MERIDIAN_MODE=hybrid pnpm dev` to pull real CelesTrak, USGS, and OpenSky feeds.
- **Dark areas & orange ring on Earth**: Real-time astronomical night hemisphere (with Black Marble city lights) and solar sunset/sunrise twilight terminator. Switch **EARTH LIGHTING** in the left panel to `FULL DAYLIGHT` for a uniformly lit globe.
- **4K NASA textures not loaded**: Run `pnpm fetch:textures` and restart `pnpm dev` so Vite detects the downloaded files under `apps/web/public/textures/`.
- **Low FPS on integrated GPU / laptop**: Leave **RENDER QUALITY** on `AUTO` (auto-disables Bloom & caps DPR `<= 1.25x` under sustained `< 40 FPS`) or switch manually to `MED` / `LOW`.

---

## Documentation

- Architecture & Data Contracts: [docs/SPEC.md](./docs/SPEC.md)
- Acceptance Criteria (`AC-01`–`AC-18`): [docs/ACCEPTANCE.md](./docs/ACCEPTANCE.md)
- Product Roadmap: [docs/PLAN.md](./docs/PLAN.md)
