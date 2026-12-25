import { describe, expect, it } from 'vitest';
import {
  BINARY_HEADER_BYTES,
  BINARY_PROTOCOL_VERSION,
  BINARY_RECORD_BYTES,
  BinaryProtocolError,
  decodeTelemetryFrame,
  encodeTelemetryFrame,
  type BinaryEntityRecord,
} from './index.js';

describe('binary telemetry protocol (AC-02)', () => {
  it('losslessly encodes and decodes 9-digit ship MMSIs and flight ICAO24 IDs', () => {
    const entities: BinaryEntityRecord[] = [
      {
        entityId: 987_654_321,
        lat: 25.033,
        lon: 121.5654,
        alt: 0,
        heading: 182.5,
        speed: 9.25,
      },
      {
        entityId: 416_000_001,
        lat: -33.8688,
        lon: 151.2093,
        alt: 0,
        heading: 45.0,
        speed: 12.1,
      },
      {
        entityId: 0xffffffff,
        lat: 51.5074,
        lon: -0.1278,
        alt: 10_668,
        heading: 270.25,
        speed: 245.5,
      },
    ];

    const timestampMs = 1_766_700_000_123;
    const buffer = encodeTelemetryFrame({
      layer: 'ships',
      timestampMs,
      entities,
    });

    expect(buffer.byteLength).toBe(BINARY_HEADER_BYTES + entities.length * BINARY_RECORD_BYTES);

    const decoded = decodeTelemetryFrame(buffer);
    expect(decoded.version).toBe(BINARY_PROTOCOL_VERSION);
    expect(decoded.layer).toBe('ships');
    expect(decoded.timestampMs).toBe(timestampMs);
    expect(decoded.entities).toHaveLength(entities.length);

    entities.forEach((expected, index) => {
      const actual = decoded.entities[index]!;
      expect(actual.entityId).toBe(expected.entityId);
      expect(actual.lat).toBeCloseTo(expected.lat, 4);
      expect(actual.lon).toBeCloseTo(expected.lon, 4);
      expect(actual.alt).toBeCloseTo(expected.alt, 3);
      expect(actual.heading).toBeCloseTo(expected.heading, 4);
      expect(actual.speed).toBeCloseTo(expected.speed, 4);
    });
  });

  it('round-trips 5,000 flight entities within performance budget', () => {
    const count = 5_000;
    const entities: BinaryEntityRecord[] = Array.from({ length: count }, (_, i) => ({
      entityId: 100_000_000 + i,
      lat: ((i % 180) - 90) * 0.9,
      lon: ((i % 360) - 180) * 0.9,
      alt: 10_000 + (i % 3_000),
      heading: i % 360,
      speed: 220 + (i % 50),
    }));

    const encoded = encodeTelemetryFrame({
      layer: 'flights',
      timestampMs: 1_766_700_005_000,
      entities,
    });

    expect(encoded.byteLength).toBe(BINARY_HEADER_BYTES + count * BINARY_RECORD_BYTES);

    // Warm-up JIT before timing
    decodeTelemetryFrame(encoded);

    const start = performance.now();
    const decoded = decodeTelemetryFrame(encoded);
    const decodeMs = performance.now() - start;

    expect(decoded.entities).toHaveLength(count);
    expect(decoded.entities[0]!.entityId).toBe(100_000_000);
    expect(decoded.entities[count - 1]!.entityId).toBe(100_004_999);
    expect(decodeMs).toBeLessThan(5);
  });

  it('rejects malformed frames with BinaryProtocolError', () => {
    expect(() => decodeTelemetryFrame(new ArrayBuffer(8))).toThrow(BinaryProtocolError);

    const valid = encodeTelemetryFrame({
      layer: 'flights',
      timestampMs: 1_766_700_000_000,
      entities: [],
    });

    const badMagic = valid.slice(0);
    new DataView(badMagic).setUint16(0, 0x1234, true);
    expect(() => decodeTelemetryFrame(badMagic)).toThrow(BinaryProtocolError);

    const badVersion = valid.slice(0);
    new DataView(badVersion).setUint8(2, 99);
    expect(() => decodeTelemetryFrame(badVersion)).toThrow(BinaryProtocolError);

    const badLayer = valid.slice(0);
    new DataView(badLayer).setUint8(3, 7);
    expect(() => decodeTelemetryFrame(badLayer)).toThrow(BinaryProtocolError);

    const badCount = valid.slice(0);
    new DataView(badCount).setUint32(12, 3, true);
    expect(() => decodeTelemetryFrame(badCount)).toThrow(BinaryProtocolError);

    expect(() =>
      encodeTelemetryFrame({
        layer: 'ships',
        timestampMs: 0,
        entities: [{ entityId: -1, lat: 0, lon: 0, alt: 0, heading: 0, speed: 0 }],
      }),
    ).toThrow(BinaryProtocolError);
  });
});
