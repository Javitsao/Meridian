# Meridian

**Meridian** is a browser-based 3D WebGL global real-time telemetry visualization platform ("a living Earth") combining physically lit Day/Night Earth rendering, Web Worker SGP4 orbital satellites, real-time commercial aviation (ADS-B), maritime vessels (AIS), global seismic events (USGS), and submarine fiber-optic cables inside a minimalist dark aerospace HUD.

> **Offline-First Guarantee**: Everything builds, runs, and passes `./.agents/verify.sh` locally with **zero external API keys and zero internet access** using bundled TLE/cable/earthquake fixtures, procedural Earth textures, and the backend Replay engine. When upstream feeds and API keys are provided, Meridian upgrades seamlessly to live telemetry.

---

## Core Capabilities

- **Physically Lit 3D Globe (`Earth.ts`)**: Custom GLSL Day/Night terminator shader driven by UTC subsolar point (`uSunDirection`), warm amber twilight scattering band, rotating cloud sphere, additive Fresnel atmosphere shell (`1.025 R`), and zero-error procedural canvas fallback textures.
- **Real-Time Orbital Satellites (`propagator.worker.ts`, `SatelliteLayer.ts`)**: Off-thread `satellite.js` SGP4 propagation transferred via zero-copy `Float32Array`, single-draw-call GPU rendering (`Points`), click-only picking (never per-frame `pointermove` raycasts), and 90-minute 3D orbit prediction (`180` samples).
- **Binary Telemetry Proxy & Dynamic Air/Sea Layers (`apps/server`, `FlightLayer.ts`, `ShipLayer.ts`)**: Fastify + WebSocket proxy pushing compact little-endian binary frames (16-byte header + 24 bytes per entity with exact `uint32` ICAO24/MMSI IDs), in-memory TTL `EntityCache`, buffered spherical SLERP interpolation, and rolling Replay recording/playback.
- **Advanced Geospatial Layers & War-Room Interactions**:
  - Single-draw-call submarine fiber-optic cables (`LineSegments`) and magnitude-proportional expanding 3D USGS earthquake ripples (`InstancedMesh`).
  - **Lock-On Camera (`CameraController.ts`)**: Smooth third-person tracking for any selected satellite, flight, or ship (including near-polar passes) with instant `Escape` / `UNLOCK` release.
  - **Spatial Radar (`RadarLayer.ts`, `RadarPanel.tsx`)**: 500 km geodesic surface Haversine scan listing overhead satellites, flights, and ships inside the scan radius.
  - **Layers, Filters & Search (`LayerPanel.tsx`)**: Independent toggles for all 6 layers (`Satellites`, `Flights`, `Ships`, `Cables`, `Earthquakes`, `Clouds`), satellite group filter (e.g., `STARLINK`), flight minimum altitude filter (e.g., `>= 10,000 m`), and live callsign / NORAD ID / MMSI search.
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

# 2. Start the telemetry backend proxy in offline Replay mode (http://127.0.0.1:3001)
pnpm dev:server

# 3. In a second terminal, launch the Vite 3D frontend (http://127.0.0.1:5173)
#    Vite proxies /api and /ws directly to 127.0.0.1:3001
pnpm dev:web
```

> You can also run `pnpm dev` (alias for `pnpm dev:web`) standalone without the backend — the frontend automatically falls back to bundled TLEs, submarine cables, earthquakes, and procedural Earth textures.

---

## Interactive Controls & Shortcuts

| Action | Control |
| :--- | :--- |
| **Orbit / Zoom** | Left-drag to rotate globe; scroll wheel to zoom |
| **Inspect Entity** | Click any satellite, flight, or ship (or use quick-select / search matches) |
| **Lock-On Camera** | Click `LOCK` in Inspector or press `L` to follow target; press `Esc` or `UNLOCK` to release |
| **500 km Spatial Radar** | `Shift+Click` or `Alt+Click` on the globe, click `SCAN` in `RadarPanel`, or pick a preset (`Taipei`, `London`, `Tokyo`) |
| **Time Simulation** | `Space` to pause/resume; select `1x`, `10x`, `100x`, `1000x`, or `LIVE` in `TimeScrubber` |
| **Layer Toggles & Filters** | Toggle all 6 layers, filter satellite groups (`STARLINK`, `STATIONS`, etc.), flight altitude (`>= 10 km`), or search in `LayerPanel` |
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

---

## Environment Variables

All environment variables are optional. By default, `apps/server` runs offline in `replay` mode with zero credentials.

| Variable | Scope | Default | Description |
| :--- | :--- | :--- | :--- |
| `HOST` | `server` | `127.0.0.1` | Bind interface (`0.0.0.0` in Docker containers) |
| `PORT` | `server` | `3001` | HTTP & WebSocket server port |
| `MERIDIAN_MODE` | `server` | `replay` | Telemetry mode: `replay` (offline fixtures), `live` (upstream feeds), `hybrid` (live with replay fallback), or `auto` (resolves to `hybrid` when live credentials are configured, otherwise `replay`) |
| `AISSTREAM_API_KEY` | `server` | *(unset)* | Optional free API key from [aisstream.io](https://aisstream.io/) for live maritime AIS WebSocket ingestion |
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
| `MERIDIAN_CACHE_DIR` | `server` | *(unset)* | Optional local directory for persisting CelesTrak TLE cache & rolling Replay `.mrrp` recordings |
| `MERIDIAN_CORS_ORIGINS` | `server` | *(loopback only)* | Comma-separated extra allowed HTTP/HTTPS CORS origins (e.g. `https://meridian.example.com`) |
| `MERIDIAN_API_UPSTREAM` | `web-docker` | `http://server:3001` | Upstream backend URL proxied by Nginx for `/api/` and `/ws/` in `apps/web/Dockerfile` |
| `MERIDIAN_TEXTURE_DIR` | `scripts` | `apps/web/public/textures` | Optional output directory override for `scripts/fetch-textures.mjs` |

---

## Backend HTTP & WebSocket API

| Endpoint | Method / Protocol | Purpose |
| :--- | :--- | :--- |
| `/` | `GET` | Self-documenting service discovery metadata, active mode, and endpoint/method index |
| `/api/health` | `GET` | Service status, active mode (`live \| replay \| hybrid`), uptime, entity counts, timestamps |
| `/api/satellites/tle` | `GET` | Active TLE catalog (`text/plain`) with `X-Meridian-Source` & `X-Meridian-Updated-At` headers |
| `/api/entities/index` | `GET` | Compact index of active flights & ships (`{ entityId, callsign, name }`) for chaining into `/api/entities/:layer/:id` |
| `/api/entities/:layer/:id` | `GET` | Detailed metadata for a flight (`flights`) or ship (`ships`) by `uint32` `entityId` (`400` invalid, `404` evicted/unknown) |
| `/api/earthquakes` | `GET` | USGS seismic event feed (`live \| cache \| fallback`) |
| `/api/replay/status` | `GET` | Current replay engine `mode` (`live \| replay`), `serverMode` (`live \| replay \| hybrid`), `recording`, `frameCount`, and `durationSec` |
| `/api/replay/mode` | `POST` | Switch active stream mode with JSON body `{ "mode": "live" \| "replay" \| "hybrid" }` |
| `/ws/telemetry` | `WebSocket` | Immediate status envelope + periodic binary `FLIGHTS` & `SHIPS` frames (`magic 0x4D52`, `v1`, 16B header + `N * 24B`) |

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
| `./.agents/verify.sh` (or `pnpm verify`) | Canonical offline verification gate: typecheck, ESLint, Vitest, and production build |
| `pnpm typecheck` | Run TypeScript strict typechecks across `packages/shared`, `apps/server`, and `apps/web` |
| `pnpm lint` | Run ESLint across all packages, E2E specs, and scripts |
| `pnpm test` | Run automated Vitest unit & integration suites across all packages |
| `pnpm build` | Build production artifacts (`packages/shared/dist`, `apps/server/dist`, `apps/web/dist`) |
| `pnpm test:e2e` | Run Playwright headless Chromium WebGL + backend proxy E2E smoke test |
| `pnpm fetch:textures` | Download optional 4K NASA Earth textures (`--dry-run` for offline manifest check) |

---

## Documentation

- Architecture & Data Contracts: [docs/SPEC.md](./docs/SPEC.md)
- Acceptance Criteria (`AC-01`–`AC-18`): [docs/ACCEPTANCE.md](./docs/ACCEPTANCE.md)
- Product Roadmap: [docs/PLAN.md](./docs/PLAN.md)
