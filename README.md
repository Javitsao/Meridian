# Meridian

**Meridian** is a browser-based 3D WebGL global real-time telemetry visualization platform combining physically lit Day/Night Earth rendering, orbital satellites (SGP4), and upcoming aviation (ADS-B), maritime (AIS), earthquake (USGS), and submarine cable layers.

> **Offline-First**: Everything builds, runs, and passes verification locally with **zero external API keys and zero internet access** using procedural Earth textures and bundled TLE orbital data.

---

## Prerequisites
- **Node.js** `>= 20.0.0`
- **pnpm** `>= 9.0.0`

## Quick Start (Phase 1)

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Launch the interactive 3D web frontend (http://127.0.0.1:5173)
pnpm dev
# (equivalent to: pnpm dev:web)

# 3. Optional: launch the telemetry backend proxy (http://127.0.0.1:3001/api/health)
pnpm dev:server
```

## Phase 1 Interactive Controls
- **Orbit / Zoom**: Left-drag to rotate the globe, scroll to zoom.
- **Inspect Satellite**: Click any satellite on the globe (or click `ISS (25544)`, `CSS (48274)`, or `HST (20580)` in the Inspector standby panel) to view Name, NORAD ID, Altitude (`km`), Velocity (`km/s`), sub-satellite coordinates, and its 90-minute predicted 3D orbit trajectory (`180` samples). Press `Esc` or click empty space to clear selection.
- **Simulation Time Controls (`TimeScrubber`)**: Toggle `PAUSE`/`RESUME` (`Space`), switch speed between `1x`, `10x`, `100x`, and `1000x`, or click `LIVE` to snap back to real-time UTC.

## Verification & Workspace Commands

| Command | Description |
| :--- | :--- |
| `./.agents/verify.sh` (or `pnpm verify`) | Canonical offline verification gate: typecheck, ESLint, Vitest, and production build |
| `pnpm dev` / `pnpm dev:web` | Start Vite frontend dev server (`http://127.0.0.1:5173`) |
| `pnpm dev:server` | Start Fastify backend dev server (`http://127.0.0.1:3001`) |
| `pnpm preview` | Preview production frontend build (`apps/web/dist`) |
| `pnpm typecheck` | Run TypeScript checks across all workspace packages |
| `pnpm lint` | Run ESLint across the monorepo |
| `pnpm test` | Run Vitest unit & integration suites |
| `pnpm build` | Build `packages/shared`, `apps/server`, and `apps/web` |

## Documentation
- Architecture & Contracts: [docs/SPEC.md](./docs/SPEC.md)
- Acceptance Criteria (`AC-01`–`AC-18`): [docs/ACCEPTANCE.md](./docs/ACCEPTANCE.md)
- Product Roadmap: [docs/PLAN.md](./docs/PLAN.md)
