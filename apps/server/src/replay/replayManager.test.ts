import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BINARY_PROTOCOL_VERSION,
  decodeTelemetryFrame,
  type TelemetryFrame,
} from '@meridian/shared';
import { describe, expect, it } from 'vitest';
import { ReplayManager } from './replayManager.js';

function makeFlightFrame(timestampMs: number, latOffset: number): TelemetryFrame {
  return {
    version: BINARY_PROTOCOL_VERSION,
    layer: 'flights',
    timestampMs,
    entities: [
      {
        entityId: 0x899001,
        lat: 25.033 + latOffset,
        lon: 121.5654 + latOffset,
        alt: 10_500,
        heading: 45,
        speed: 240,
      },
      {
        entityId: 0x899002,
        lat: 35.55 + latOffset,
        lon: 179.9,
        alt: 11_200,
        heading: 88,
        speed: 255,
      },
    ],
  };
}

function makeShipFrame(timestampMs: number, lonOffset: number): TelemetryFrame {
  return {
    version: BINARY_PROTOCOL_VERSION,
    layer: 'ships',
    timestampMs,
    entities: [
      {
        entityId: 987_654_321,
        lat: 24.1,
        lon: 119.8 + lonOffset,
        alt: 0,
        heading: 30,
        speed: 9.5,
      },
    ],
  };
}

describe('ReplayManager rolling recording, disk persistence & deterministic playback (AC-11)', () => {
  it('records a multi-frame sequence, persists to disk, reloads, and reproduces entity counts & coordinates deterministically', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'meridian-replay-'));
    const filePath = join(tempDir, 'session.mrrp');

    try {
      const baseMs = Date.UTC(2026, 11, 26, 1, 0, 0);
      const recorder = new ReplayManager({ initialMode: 'live', recording: true });

      const f0 = makeFlightFrame(baseMs, 0);
      const f1 = makeFlightFrame(baseMs + 10_000, 0.25);
      const f2 = makeFlightFrame(baseMs + 20_000, 0.5);
      const s0 = makeShipFrame(baseMs, 0);
      const s1 = makeShipFrame(baseMs + 5_000, 0.05);

      recorder.recordFrame(f0);
      recorder.recordFrame(f1);
      recorder.recordFrame(f2);
      recorder.recordFrame(s0);
      recorder.recordFrame(s1);

      const status = recorder.getStatus();
      expect(status.mode).toBe('live');
      expect(status.recording).toBe(true);
      expect(status.frameCount).toBe(5);
      expect(status.durationSec).toBe(20);

      // Persist binary container to disk and load into a fresh offline ReplayManager
      const writtenCount = recorder.saveToFile(filePath);
      expect(writtenCount).toBe(5);

      const player = new ReplayManager({ initialMode: 'replay' });
      const loadedCount = player.loadFromFile(filePath);
      expect(loadedCount).toBe(5);

      // Replay flights in order and assert exact counts, entityIds, and coordinates
      const playedF0 = decodeTelemetryFrame(player.nextFrameBinary('flights'));
      const playedF1 = decodeTelemetryFrame(player.nextFrameBinary('flights'));
      const playedF2 = decodeTelemetryFrame(player.nextFrameBinary('flights'));
      // Wraps deterministically back to frame 0
      const wrappedF0 = decodeTelemetryFrame(player.nextFrameBinary('flights'));

      expect(playedF0.entities).toHaveLength(2);
      expect(playedF0.entities[0]!.entityId).toBe(0x899001);
      expect(playedF0.entities[0]!.lat).toBeCloseTo(25.033, 4);
      expect(playedF1.entities[0]!.lat).toBeCloseTo(25.283, 4);
      expect(playedF2.entities[0]!.lat).toBeCloseTo(25.533, 4);
      expect(wrappedF0.entities[0]!.lat).toBeCloseTo(25.033, 4);

      // Replay ships with exact 9-digit MMSI precision
      const playedS0 = decodeTelemetryFrame(player.nextFrameBinary('ships'));
      const playedS1 = decodeTelemetryFrame(player.nextFrameBinary('ships'));
      expect(playedS0.entities).toHaveLength(1);
      expect(playedS0.entities[0]!.entityId).toBe(987_654_321);
      expect(playedS0.entities[0]!.lon).toBeCloseTo(119.8, 4);
      expect(playedS1.entities[0]!.lon).toBeCloseTo(119.85, 4);

      // Broadcast advanceFrameBinary moves immediately from frame 0 -> frame 1 with synced metadata
      player.resetCursors();
      const initialPeek = decodeTelemetryFrame(player.getCurrentFrameBinary('flights'));
      const firstTick = decodeTelemetryFrame(player.advanceFrameBinary('flights'));
      expect(initialPeek.entities[0]!.lat).toBeCloseTo(25.033, 4);
      expect(firstTick.entities[0]!.lat).toBeCloseTo(25.283, 4);
      expect(player.getEntityMetadata('flights', 0x899001)?.lat).toBeCloseTo(25.283, 4);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('prunes rolling recording buffer to maxDurationMs (5 minutes) and exposes bundled offline dataset by default', () => {
    const bundled = new ReplayManager({ initialMode: 'replay' });
    const status = bundled.getStatus();
    expect(status.mode).toBe('replay');
    expect(status.frameCount).toBeGreaterThanOrEqual(20);
    expect(status.durationSec).toBeGreaterThan(0);

    // Bundled flights and ships include valid metadata & 9-digit MMSIs
    const firstShipFrame = decodeTelemetryFrame(bundled.getCurrentFrameBinary('ships'));
    expect(firstShipFrame.entities.length).toBeGreaterThan(0);
    expect(firstShipFrame.entities.some((e) => e.entityId === 987_654_321)).toBe(true);
    expect(bundled.getEntityMetadata('ships', 987_654_321)?.id).toBe(987_654_321);

    // Rolling window eviction test (60s window)
    const rolling = new ReplayManager({ maxDurationMs: 60_000 });
    const t0 = 1_766_700_000_000;
    for (let i = 0; i < 10; i++) {
      rolling.recordFrame(makeFlightFrame(t0 + i * 10_000, i * 0.01));
    }
    // Frames span 90s -> oldest frames beyond 60s window must be pruned (leaves 7 frames spanning 60s)
    const firstRetained = decodeTelemetryFrame(rolling.nextFrameBinary('flights'));
    expect(firstRetained.timestampMs).toBe(t0 + 30_000);
  });
});
