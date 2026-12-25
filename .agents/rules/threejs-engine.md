---
trigger: glob
globs:
  - apps/web/src/engine/**
  - apps/web/src/shaders/**
  - apps/web/src/workers/**
  - apps/web/src/utils/**
description: >-
  Three.js rendering architecture, coordinate conventions, GPU draw-call budgets,
  Web Worker SGP4 propagation, and deterministic resource cleanup rules for Meridian.
---

# Three.js Engine & Rendering Standards

## 1. Strict Separation from React
- Modules in `apps/web/src/engine/`, `shaders/`, `workers/`, and `utils/` MUST NOT import `react` or React components.
- Read UI/simulation state inside the `requestAnimationFrame` loop via `useMeridianStore.getState()` rather than passing high-frequency props from React.

## 2. Coordinate System & Clearances
- Use right-handed Y-up coordinates with `EARTH_RADIUS_SCENE = 100.0` (`@meridian/shared`).
- Geodetic `(lat, lon, r)` -> `x = -r * cos(phi) * cos(lambda)`, `y = r * sin(phi)`, `z = r * cos(phi) * sin(lambda)`.
- Maintain documented radial clearances above `R = 100` to prevent z-fighting (cables `100.08`, ships `100.12`, earthquakes `100.15`, flights `100.35 + altKm * 0.05`, clouds `100.60`, atmosphere `102.5`, satellites proportional `100 * (1 + altKm / 6371)`).
- Keep `camera.near >= 0.1` and `camera.far <= 5000` to preserve depth-buffer precision.

## 3. Draw-Call & Frame-Time Budgets
- Enforce **at most 1 draw call per dynamic entity layer**: use `THREE.Points` or `THREE.InstancedMesh` for satellites, `THREE.InstancedMesh` for flights and ships, and a single `THREE.LineSegments` for submarine cables.
- Run SGP4 satellite propagation exclusively inside `propagator.worker.ts` and transfer positions back via zero-copy Transferable `Float32Array`.
- NEVER run 3D raycasting against 10,000+ satellites on `pointermove`; perform picking only on click (`pointerdown`/`pointerup` without drag) via screen-space or spatial lookup.

## 4. Offline Assets & Deterministic Cleanup
- Provide procedural canvas fallback textures when 4K NASA `.webp` files in `public/textures/` are unavailable; never leave uncaught texture-load rejections.
- Every engine class MUST implement an idempotent `.dispose()` method that frees all `BufferGeometry`, `Material`, `Texture`, `RenderTarget`, `OrbitControls`, Web Workers, `requestAnimationFrame` handles, and DOM/WebGL listeners.
- Always guard against `webglcontextlost` and `webglcontextrestored`.
