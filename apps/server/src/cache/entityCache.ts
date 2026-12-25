import { MAX_UINT32 } from '@meridian/shared';

export interface CachedEntity<T> {
  readonly id: number;
  readonly data: T;
  readonly updatedAtMs: number;
}

export interface EntityCacheOptions<T> {
  /** Time-to-live in milliseconds before an entry is eligible for eviction. */
  ttlMs: number;
  /** Optional controllable clock for deterministic testing (defaults to Date.now). */
  now?: () => number;
  /** Optional merge strategy when updating an existing entity ID in place. */
  merge?: (existing: T, incoming: T) => T;
}

function assertValidUint32Id(id: number): void {
  if (!Number.isInteger(id) || id < 0 || id > MAX_UINT32) {
    throw new RangeError(`Entity ID must be an unsigned 32-bit integer, got: ${String(id)}`);
  }
}

/**
 * In-memory entity cache keyed by uint32 entity ID with in-place deduplication
 * and deterministic TTL sweep eviction.
 */
export class EntityCache<T extends object> {
  public readonly ttlMs: number;

  private readonly now: () => number;
  private readonly merge?: (existing: T, incoming: T) => T;
  private readonly store = new Map<number, CachedEntity<T>>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: EntityCacheOptions<T>) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) {
      throw new RangeError(`EntityCache ttlMs must be a positive finite number, got: ${String(options.ttlMs)}`);
    }
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? (() => Date.now());
    this.merge = options.merge;
  }

  private isExpired(entry: CachedEntity<T>, nowMs: number): boolean {
    return nowMs - entry.updatedAtMs >= this.ttlMs;
  }

  public upsert(id: number, data: T, timestampMs?: number): CachedEntity<T> {
    assertValidUint32Id(id);
    const ts = timestampMs !== undefined && Number.isFinite(timestampMs) ? timestampMs : this.now();
    const existing = this.store.get(id);
    const nextData = existing && this.merge ? this.merge(existing.data, data) : data;
    const record: CachedEntity<T> = {
      id,
      data: nextData,
      updatedAtMs: ts,
    };
    this.store.set(id, record);
    return record;
  }

  public upsertMany(
    items: ReadonlyArray<{ id: number; data: T; timestampMs?: number }>,
    defaultTimestampMs?: number,
  ): number {
    let count = 0;
    for (const item of items) {
      this.upsert(item.id, item.data, item.timestampMs ?? defaultTimestampMs);
      count += 1;
    }
    return count;
  }

  public get(id: number, nowMs: number = this.now()): T | undefined {
    const entry = this.store.get(id);
    if (!entry) return undefined;
    if (this.isExpired(entry, nowMs)) {
      this.store.delete(id);
      return undefined;
    }
    return entry.data;
  }

  public getRecord(id: number, nowMs: number = this.now()): CachedEntity<T> | undefined {
    const entry = this.store.get(id);
    if (!entry) return undefined;
    if (this.isExpired(entry, nowMs)) {
      this.store.delete(id);
      return undefined;
    }
    return entry;
  }

  public has(id: number, nowMs: number = this.now()): boolean {
    return this.get(id, nowMs) !== undefined;
  }

  public delete(id: number): boolean {
    return this.store.delete(id);
  }

  /**
   * Sweep and remove all entries older than or equal to configured TTL.
   * Returns the number of evicted entries.
   */
  public sweep(nowMs: number = this.now()): number {
    let evicted = 0;
    for (const [id, entry] of this.store) {
      if (this.isExpired(entry, nowMs)) {
        this.store.delete(id);
        evicted += 1;
      }
    }
    return evicted;
  }

  public values(nowMs: number = this.now()): T[] {
    const active: T[] = [];
    for (const [id, entry] of this.store) {
      if (this.isExpired(entry, nowMs)) {
        this.store.delete(id);
        continue;
      }
      active.push(entry.data);
    }
    return active;
  }

  public entries(nowMs: number = this.now()): CachedEntity<T>[] {
    const active: CachedEntity<T>[] = [];
    for (const [id, entry] of this.store) {
      if (this.isExpired(entry, nowMs)) {
        this.store.delete(id);
        continue;
      }
      active.push(entry);
    }
    return active;
  }

  public get size(): number {
    return this.store.size;
  }

  public activeCount(nowMs: number = this.now()): number {
    this.sweep(nowMs);
    return this.store.size;
  }

  public clear(): void {
    this.store.clear();
  }

  public startSweepTimer(intervalMs: number): void {
    this.stopSweepTimer();
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    this.sweepTimer = setInterval(() => {
      this.sweep();
    }, intervalMs);
    if (typeof this.sweepTimer.unref === 'function') {
      this.sweepTimer.unref();
    }
  }

  public stopSweepTimer(): void {
    if (this.sweepTimer !== null) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }
}
