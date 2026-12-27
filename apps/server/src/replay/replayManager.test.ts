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

    // Stale recordedMetadata entries older than maxDurationMs are pruned alongside aged-out frames
    const staleEntityId = 0x777777;
    rolling.recordFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'flights',
      timestampMs: t0 + 100_000,
      entities: [{ entityId: staleEntityId, lat: 10, lon: 10, alt: 9_000, heading: 0, speed: 200 }],
    });
    expect(rolling.getRecordedEntityMetadata('flights', staleEntityId)).toBeDefined();
    rolling.recordFrame(makeFlightFrame(t0 + 200_000, 0.2));
    expect(rolling.getRecordedEntityMetadata('flights', staleEntityId)).toBeUndefined();
  });

  it('supports honest point-in-time historical lookup without substituting synthetic demo fixtures and preserves history across playback source switches', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'meridian-history-meta-'));
    const metaPath = join(tempDir, 'replay-metadata.json');

    try {
      const baseMs = Date.UTC(2026, 11, 26, 10, 0, 0);
      const mgr = new ReplayManager({ initialMode: 'live', recording: true, maxDurationMs: 3_600_000 });

      // Before recording any real frames, history status honestly reports no recorded archive
      const emptyStatus = mgr.getHistoryStatus();
      expect(emptyStatus.hasRecordedHistory).toBe(false);
      expect(emptyStatus.earliestMs).toBeNull();
      expect(mgr.getHistoricalLayerSnapshot('flights', baseMs).available).toBe(false);
      expect(mgr.getHistoricalLayerSnapshot('ships', baseMs).available).toBe(false);

      // Record real frames with entity metadata
      mgr.recordFrame(makeFlightFrame(baseMs, 0), [
        {
          id: 0x899001,
          entityId: 0x899001,
          layer: 'flights',
          callsign: 'EVA101',
          name: 'EVA101 Commercial',
          originCountry: 'Taiwan',
          category: 'Heavy',
          lat: 25.033,
          lon: 121.5654,
          alt: 10_500,
          heading: 45,
          speed: 240,
          lastSeenMs: baseMs,
        },
      ]);
      mgr.recordFrame(makeFlightFrame(baseMs + 60_000, 0.5));
      mgr.recordFrame(makeShipFrame(baseMs + 30_000, 0.1), [
        {
          id: 987_654_321,
          entityId: 987_654_321,
          layer: 'ships',
          callsign: 'BKSG',
          name: 'EVER FORWARD',
          originCountry: 'Taiwan',
          category: 'Cargo',
          lat: 24.1,
          lon: 119.9,
          alt: 0,
          heading: 30,
          speed: 9.5,
          lastSeenMs: baseMs + 30_000,
        },
      ]);

      const status = mgr.getHistoryStatus();
      expect(status.hasRecordedHistory).toBe(true);
      expect(status.earliestMs).toBe(baseMs);
      expect(status.latestMs).toBe(baseMs + 60_000);
      expect(status.flightFrameCount).toBe(2);
      expect(status.shipFrameCount).toBe(1);

      // Exact nearest snapshot lookup within drift window
      const flightSnap = mgr.getHistoricalLayerSnapshot('flights', baseMs + 50_000, 30_000);
      expect(flightSnap.available).toBe(true);
      expect(flightSnap.snapshotMs).toBe(baseMs + 60_000);
      expect(flightSnap.driftMs).toBe(10_000);
      expect(flightSnap.entities[0]!.lat).toBeCloseTo(25.533, 3);
      expect(flightSnap.index.find((e) => e.entityId === 0x899001)?.callsign).toBe('EVA101');

      // Timestamp far outside recorded range returns available: false (never bundled demo data)
      const ancientSnap = mgr.getHistoricalLayerSnapshot('flights', Date.UTC(2024, 3, 3, 6, 0, 0), 300_000);
      expect(ancientSnap.available).toBe(false);
      expect(ancientSnap.entities).toHaveLength(0);

      // Switching playbackSource to 'bundled' serves demo fixtures while keeping recorded history intact
      mgr.setPlaybackSource('bundled');
      expect(mgr.getHistoryStatus().flightFrameCount).toBe(2);
      expect(mgr.getHistoricalLayerSnapshot('ships', baseMs + 30_000, 60_000).available).toBe(true);

      // Companion metadata persistence round-trips cleanly
      const saved = mgr.saveMetadataToFile(metaPath);
      expect(saved).toBeGreaterThanOrEqual(2);
      const reloaded = new ReplayManager();
      expect(reloaded.loadMetadataFromFile(metaPath)).toBe(saved);
      expect(reloaded.getRecordedEntityMetadata('ships', 987_654_321)?.name).toBe('EVER FORWARD');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('retrieves per-entity tracks in O(1) time without decoding stored frames and prunes aged-out tracks', () => {
    const baseMs = Date.UTC(2026, 11, 26, 12, 0, 0);
    const mgr = new ReplayManager({ initialMode: 'live', recording: true, maxDurationMs: 600_000 });

    // Record 100 frames x 400 ships (40,000 entity-frame records)
    for (let f = 0; f < 100; f++) {
      const ts = baseMs + f * 5_000;
      const entities = Array.from({ length: 400 }, (_, i) => ({
        entityId: 400_000_000 + i,
        lat: 20 + f * 0.01,
        lon: 120 + i * 0.01,
        alt: 0,
        heading: 90,
        speed: 8.5,
      }));
      mgr.recordFrame({ version: BINARY_PROTOCOL_VERSION, layer: 'ships', timestampMs: ts, entities });
    }

    const t0 = performance.now();
    const track = mgr.getEntityTrack('ships', 400_000_123, { source: 'recorded', maxPoints: 120 });
    const elapsedMs = performance.now() - t0;

    expect(track.source).toBe('recorded');
    expect(track.points).toHaveLength(100);
    expect(track.points[0]!.timestampMs).toBe(baseMs);
    expect(track.points[99]!.timestampMs).toBe(baseMs + 99 * 5_000);
    // O(1) lookup must be orders of magnitude faster than scanning 100 frames x 400 entities
    expect(elapsedMs).toBeLessThan(20);

    // Advancing past maxDurationMs evicts expired entity track cleanly
    mgr.recordFrame({
      version: BINARY_PROTOCOL_VERSION,
      layer: 'ships',
      timestampMs: baseMs + 1_200_000,
      entities: [{ entityId: 999_000_001, lat: 25, lon: 121, alt: 0, heading: 0, speed: 5 }],
    });
    expect(mgr.getEntityTrack('ships', 400_000_123, { source: 'recorded' }).points).toHaveLength(0);
    expect(mgr.getEntityTrack('ships', 999_000_001, { source: 'recorded' }).points).toHaveLength(1);
  });
});
