# Meridian — Agent & Developer Guide (`AGENTS.md`)

**Meridian** is a browser-based 3D WebGL global real-time telemetry visualization platform combining orbital satellites (SGP4), aviation (ADS-B), maritime (AIS), earthquakes (USGS), and submarine cables on a physically lit Earth.

## Key Documents
- **Architecture & Contracts**: [docs/SPEC.md](docs/SPEC.md)
- **Verification & Acceptance Criteria (`AC-01`–`AC-18`)**: [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)
- **Original Product Roadmap**: [docs/PLAN.md](docs/PLAN.md)

## Repository Map
```text
.
├── packages/
│   └── shared/       # Pure TS domain types, constants, binary protocol (0 runtime deps)
├── apps/
│   ├── server/       # Fastify + WebSocket telemetry proxy, TTL cache, replay engine
│   └── web/          # Vite + React 18 + Tailwind HUD + Pure Three.js engine + SGP4 worker
├── docs/             # PLAN.md, SPEC.md, ACCEPTANCE.md
└── .agents/
    ├── verify.sh     # Canonical local acceptance gate (auto-run by Stop hook)
    └── rules/        # Modular stack-specific engineering rules
```

## Architecture Invariants
1. **Unidirectional Dependencies**:
   - `packages/shared` has **zero** browser, DOM, Three.js, React, Fastify, or Node I/O dependencies.
   - `apps/server` depends only on `@meridian/shared` + Node/Fastify libraries (never `apps/web`).
   - `apps/web` depends only on `@meridian/shared` + frontend libraries (never `apps/server`).
2. **Pure Three.js Decoupling**: All 3D scene/shader/buffer/camera logic lives in `apps/web/src/engine/` and never imports React. React components under `apps/web/src/components/` render only the dark HUD overlay.
3. **Offline-First Guarantee**: Everything in `./.agents/verify.sh` and local dev startup MUST work with zero external API keys and zero internet access via bundled fallbacks, procedural textures, and server Replay mode.
4. **ESM Module Resolution**:
   - `packages/shared` and `apps/server` compile with `NodeNext` — relative imports MUST use explicit `.js` extensions.
   - `apps/web` compiles with Vite (`moduleResolution: "Bundler"`).

## Canonical Local Commands
- **Full verification gate**: `./.agents/verify.sh`
- **Install dependencies**: `pnpm install`
- **Typecheck**: `pnpm typecheck` (automatically compiles `@meridian/shared` first)
- **Lint**: `pnpm lint`
- **Tests**: `pnpm test`
- **Production build**: `pnpm build`
- **Dev stack (backend + frontend)**: `pnpm dev` (starts `@meridian/server` on `127.0.0.1:3001`, waits for `/api/health`, then launches `@meridian/web` on `localhost:5173`)
- **Dev server (backend only)**: `pnpm dev:server` (default `http://127.0.0.1:3001`)
- **Dev server (frontend only)**: `pnpm dev:web` (default `http://127.0.0.1:5173`, proxies `/api` & `/ws`)
