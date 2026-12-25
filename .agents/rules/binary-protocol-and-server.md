---
trigger: glob
globs:
  - packages/shared/**
  - apps/server/**
description: >-
  Shared package purity, binary WebSocket protocol layout (uint32 entityId),
  Fastify collector isolation, TTL caching, and offline Replay fallback rules.
---

# Shared Protocol & Backend Telemetry Standards

## 1. Shared Package Purity (`packages/shared`)
- Keep `packages/shared` strictly runtime-agnostic pure TypeScript: zero dependencies on browser DOM, Three.js, React, Fastify, or Node I/O modules.
- Use explicit `.js` extensions on relative ESM imports (`moduleResolution: "NodeNext"`).

## 2. Binary Telemetry Protocol (`binaryProtocol.ts`)
- Maintain the little-endian `DataView` layout:
  - **16-byte header**: `uint16 magic (0x4D52)`, `uint8 version (1)`, `uint8 layer (1=flights, 2=ships)`, `float64 timestampMs`, `uint32 count`.
  - **24-byte entity record**: `uint32 entityId`, `float32 lat`, `float32 lon`, `float32 alt`, `float32 heading`, `float32 speed`.
- NEVER store `entityId` in a `Float32` slot (9-digit ship MMSIs exceed `float32`'s 24-bit exact integer limit).
- Validate magic, version, layer code, and exact byte length (`16 + count * 24`) on every decode, throwing `BinaryProtocolError` on mismatch.
- Any breaking wire change MUST bump `BINARY_PROTOCOL_VERSION` and update tests in `packages/shared`.

## 3. Collector Isolation, Rate Guards & Offline Fallback (`apps/server`)
- Isolate all upstream HTTP/WS calls (`CelesTrak`, `OpenSky`/`adsb.lol`, `AISStream`, `USGS`) inside `apps/server/src/collectors/` behind testable interfaces.
- Enforce minimum poll intervals and local disk/memory caches (e.g., CelesTrak >= 2h, OpenSky >= 10s, USGS >= 5m); never let frontend clients trigger direct upstream fetches.
- Deduplicate dynamic entities in `EntityCache` by `uint32` ID and sweep expired records past TTL on a timer.
- Construct Fastify instances via `buildServer()` so tests can verify HTTP routes via `app.inject()` without opening network sockets or requiring API keys.
- Automatically fall back to bundled/recorded Replay mode when API keys are missing or upstream feeds fail.
