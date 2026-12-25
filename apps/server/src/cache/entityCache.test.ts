import type { EntityMetadata } from '@meridian/shared';
import { describe, expect, it } from 'vitest';
import { EntityCache } from './entityCache.js';

function makeFlight(entityId: number, lat: number, lon: number, lastSeenMs: number): EntityMetadata {
  return {
    id: entityId,
    entityId,
    layer: 'flights',
    callsign: `FLT${entityId}`,
    originCountry: 'Taiwan',
    category: 'Heavy',
    lat,
    lon,
    alt: 10_500,
    heading: 90,
    speed: 240,
    lastSeenMs,
  };
}

function makeShip(mmsi: number, lat: number, lon: number, lastSeenMs: number, name?: string): EntityMetadata {
  return {
    id: mmsi,
    entityId: mmsi,
    layer: 'ships',
    callsign: `S${mmsi}`,
    name,
    originCountry: 'Singapore',
    category: 'Container Ship',
    lat,
    lon,
    alt: 0,
    heading: 180,
    speed: 8.5,
    lastSeenMs,
  };
}

describe('EntityCache deduplication & TTL eviction (AC-10)', () => {
  it('deduplicates entities in place by uint32 ID including 9-digit ship MMSIs', () => {
    let nowMs = 1_766_700_000_000;
    const cache = new EntityCache<EntityMetadata>({
      ttlMs: 900_000, // 15 minutes for ships
      now: () => nowMs,
      merge: (existing, incoming) => ({
        ...incoming,
        name: incoming.name ?? existing.name,
      }),
    });

    cache.upsert(987_654_321, makeShip(987_654_321, 24.1, 119.8, nowMs, 'EVER GIVEN'));
    cache.upsert(416_123_456, makeShip(416_123_456, 1.9, 102.6, nowMs, 'MAERSK SENTOSA'));
    expect(cache.size).toBe(2);

    // Update same MMSI in place without duplicating; preserves name via merge
    nowMs += 5_000;
    cache.upsert(987_654_321, makeShip(987_654_321, 24.25, 119.95, nowMs, undefined));
    expect(cache.size).toBe(2);
    expect(cache.values()).toHaveLength(2);

    const updated = cache.get(987_654_321);
    expect(updated).toBeDefined();
    expect(updated!.lat).toBeCloseTo(24.25, 6);
    expect(updated!.lon).toBeCloseTo(119.95, 6);
    expect(updated!.name).toBe('EVER GIVEN');
  });

  it('evicts flights older than 60s TTL and ships older than 15m TTL deterministically on sweep', () => {
    let nowMs = 1_766_700_000_000;
    const flightCache = new EntityCache<EntityMetadata>({
      ttlMs: 60_000,
      now: () => nowMs,
    });
    const shipCache = new EntityCache<EntityMetadata>({
      ttlMs: 900_000,
      now: () => nowMs,
    });

    flightCache.upsert(0x899001, makeFlight(0x899001, 25.03, 121.56, nowMs));
    shipCache.upsert(416_123_456, makeShip(416_123_456, 24.1, 119.8, nowMs, 'EVER GIVEN'));

    // At +30s, add a second flight and refresh nothing on first flight
    nowMs += 30_000;
    flightCache.upsert(0x899002, makeFlight(0x899002, 35.55, 139.78, nowMs));

    // At +59.999s from start, first flight is still alive
    nowMs = 1_766_700_000_000 + 59_999;
    expect(flightCache.sweep()).toBe(0);
    expect(flightCache.has(0x899001)).toBe(true);
    expect(flightCache.has(0x899002)).toBe(true);

    // At +60.000s from start, first flight expires while second flight (age 30s) and ship (age 60s) remain
    nowMs = 1_766_700_000_000 + 60_000;
    expect(flightCache.sweep()).toBe(1);
    expect(flightCache.get(0x899001)).toBeUndefined();
    expect(flightCache.get(0x899002)).toBeDefined();
    expect(flightCache.size).toBe(1);

    // Ship remains alive at +14m 59s, then expires at +15m
    nowMs = 1_766_700_000_000 + 899_999;
    expect(shipCache.sweep()).toBe(0);
    expect(shipCache.has(416_123_456)).toBe(true);

    nowMs = 1_766_700_000_000 + 900_000;
    expect(shipCache.sweep()).toBe(1);
    expect(shipCache.get(416_123_456)).toBeUndefined();
    expect(shipCache.size).toBe(0);
  });

  it('rejects invalid TTLs and non-uint32 entity IDs', () => {
    expect(() => new EntityCache<EntityMetadata>({ ttlMs: 0 })).toThrow(RangeError);
    expect(() => new EntityCache<EntityMetadata>({ ttlMs: -100 })).toThrow(RangeError);
    expect(() => new EntityCache<EntityMetadata>({ ttlMs: Number.NaN })).toThrow(RangeError);

    const cache = new EntityCache<EntityMetadata>({ ttlMs: 60_000 });
    expect(() => cache.upsert(-1, makeFlight(1, 0, 0, 0))).toThrow(RangeError);
    expect(() => cache.upsert(1.5, makeFlight(1, 0, 0, 0))).toThrow(RangeError);
    expect(() => cache.upsert(0x1_0000_0000, makeFlight(1, 0, 0, 0))).toThrow(RangeError);
  });
});
