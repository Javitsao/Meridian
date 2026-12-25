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

    // Invalid layer string must fail fast on encode (never emit corrupt layer=0 frames)
    expect(() =>
      encodeTelemetryFrame({
        layer: 'satellites' as unknown as 'flights',
        timestampMs: 1_766_700_000_000,
        entities: [],
      }),
    ).toThrow(BinaryProtocolError);

    // Non-finite or out-of-range coordinates must be rejected on encode and decode
    expect(() =>
      encodeTelemetryFrame({
        layer: 'flights',
        timestampMs: Number.NaN,
        entities: [],
      }),
    ).toThrow(BinaryProtocolError);

    expect(() =>
      encodeTelemetryFrame({
        layer: 'flights',
        timestampMs: 1_766_700_000_000,
        entities: [{ entityId: 1, lat: Number.NaN, lon: 0, alt: 0, heading: 0, speed: 0 }],
      }),
    ).toThrow(BinaryProtocolError);

    expect(() =>
      encodeTelemetryFrame({
        layer: 'flights',
        timestampMs: 1_766_700_000_000,
        entities: [{ entityId: 1, lat: 120, lon: 0, alt: 0, heading: 0, speed: 0 }],
      }),
    ).toThrow(BinaryProtocolError);

    expect(() =>
      encodeTelemetryFrame({
        layer: 'flights',
        timestampMs: 1_766_700_000_000,
        entities: [{ entityId: 1, lat: 0, lon: 0, alt: 0, heading: 0, speed: -5 }],
      }),
    ).toThrow(BinaryProtocolError);

    // Malformed raw binary payload containing NaN float32 must be rejected on decode
    const oneEntity = encodeTelemetryFrame({
      layer: 'flights',
      timestampMs: 1_766_700_000_000,
      entities: [{ entityId: 7, lat: 10, lon: 20, alt: 1000, heading: 90, speed: 100 }],
    });
    const nanCorrupted = oneEntity.slice(0);
    new DataView(nanCorrupted).setFloat32(BINARY_HEADER_BYTES + 4, Number.NaN, true);
    expect(() => decodeTelemetryFrame(nanCorrupted)).toThrow(BinaryProtocolError);

    // Non-buffer inputs must throw BinaryProtocolError (not raw TypeError)
    expect(() => decodeTelemetryFrame(null as unknown as ArrayBuffer)).toThrow(BinaryProtocolError);

    // Float32-overflowing values and null-prototype objects must throw BinaryProtocolError (never emit Infinity or raw TypeError)
    expect(() =>
      encodeTelemetryFrame({
        layer: 'flights',
        timestampMs: 1_766_700_000_000,
        entities: [{ entityId: 1, lat: 0, lon: 0, alt: 1e39, heading: 90, speed: 10 }],
      }),
    ).toThrow(BinaryProtocolError);
    expect(() =>
      encodeTelemetryFrame({
        layer: 'flights',
        timestampMs: 1_766_700_000_000,
        entities: [{ entityId: 1, lat: 0, lon: 0, alt: 0, heading: 1e39, speed: 10 }],
      }),
    ).toThrow(BinaryProtocolError);
    expect(() =>
      encodeTelemetryFrame({
        layer: 'flights',
        timestampMs: 1_766_700_000_000,
        entities: [{ entityId: 1, lat: 0, lon: 0, alt: 0, heading: 90, speed: 1e39 }],
      }),
    ).toThrow(BinaryProtocolError);
    expect(() =>
      encodeTelemetryFrame({
        layer: Object.create(null) as 'flights',
        timestampMs: 1_766_700_000_000,
        entities: [],
      }),
    ).toThrow(BinaryProtocolError);
  });

  it('decodes Uint8Array, DataView, and pooled Buffer slices with non-zero byteOffset', () => {
    const encoded = encodeTelemetryFrame({
      layer: 'ships',
      timestampMs: 1_766_700_000_000,
      entities: [
        { entityId: 987_654_321, lat: 25.033, lon: 121.5654, alt: 0, heading: 90, speed: 10 },
      ],
    });

    const slab = new ArrayBuffer(13 + encoded.byteLength + 17);
    new Uint8Array(slab).fill(0xaa);
    new Uint8Array(slab).set(new Uint8Array(encoded), 13);

    const slicedUint8 = new Uint8Array(slab, 13, encoded.byteLength);
    const slicedDataView = new DataView(slab, 13, encoded.byteLength);

    expect(decodeTelemetryFrame(slicedUint8).entities[0]?.entityId).toBe(987_654_321);
    expect(decodeTelemetryFrame(slicedDataView).entities[0]?.entityId).toBe(987_654_321);
  });
});
