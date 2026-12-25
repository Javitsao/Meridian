---
trigger: glob
globs:
  - apps/web/src/components/**
  - apps/web/src/store/**
  - apps/web/src/App.tsx
description: >-
  Zustand state architecture and dark aerospace HUD UI conventions for Meridian.
---

# HUD UI & Zustand State Standards

## 1. State Management (`useMeridianStore`)
- Keep HUD React components subscribed to narrow atomic selectors (`useMeridianStore((s) => s.selectedEntity)`) — never subscribe a component to the entire store object.
- Never store mutable Three.js objects (`THREE.Mesh`, `THREE.Scene`, `Float32Array` GPU buffers) inside Zustand state.
- High-frequency telemetry updates belong inside engine/worker typed arrays; push only low-frequency HUD snapshots (FPS ~2 Hz, counts, selected entity inspector data, simulation time display) into Zustand.

## 2. Aerospace HUD Visual Style
- Follow the dark high-contrast tactical aesthetic: deep slate/void background (`#020617` / `bg-hud-bg`), translucent panel surfaces (`bg-hud-panel`), crisp cyan hairline borders (`border-hud-border`), and monospace typography (`font-mono`: `JetBrains Mono` / `IBM Plex Mono`).
- Overlay containers must use `pointer-events-none` on layout wrappers and `pointer-events-auto` only on interactive panels/controls so canvas drag/zoom remains unobstructed.
- Avoid blocking modals or marketing copy; keep labels terse, uppercase/instrument-styled, and numeric readouts fixed-width (`tabular-nums`) to prevent layout jitter.
