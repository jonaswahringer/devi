import {
  isExpired,
  isOutdated,
  type Limits,
  REMOVAL_LIFETIME_MS,
  type Renewal,
  removalId,
  type Store,
  type StoredRecord,
} from "./store.ts";

/** Expired records may stay this much longer, so many short lifetimes don't mean many timers. */
const MIN_SWEEP_DELAY_MS = 1000;
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** Holds `session` entries, on every platform. */
export class MemoryStore implements Store {
  readonly #records = new Map<string, StoredRecord>();
  /** Oldest first. */
  readonly #removals = new Map<string, number>();
  #sweep: { timer: ReturnType<typeof setTimeout>; at: number } | undefined;

  async read(key: string): Promise<StoredRecord | undefined> {
    const record = this.#records.get(key);
    return record && copy(record);
  }

  async write(record: StoredRecord, limits: Limits, onlyIfCurrent = false): Promise<void> {
    if (onlyIfCurrent) {
      const changes = {
        writtenAt: this.#records.get(record.key)?.startedAt,
        removedAt: [removalId(record.key), removalId()].map((id) => this.#removals.get(id)),
      };
      if (isOutdated(record.startedAt, changes, limits.now)) return;
    }
    this.#records.set(record.key, copy(record));
    this.#prune(limits);
    this.#sweepAt(record.expiresAt);
  }

  async renew(key: string, { now, expiresAt, version, etag }: Renewal): Promise<boolean> {
    const record = this.#records.get(key);
    if (!record || record.version !== version || isExpired(record, now)) return false;
    if (etag !== undefined && record.etag !== etag) return false;
    Object.assign(record, { expiresAt, updatedAt: now, usedAt: now });
    this.#sweepAt(expiresAt);
    return true;
  }

  async markUsed(key: string, now: number): Promise<void> {
    const record = this.#records.get(key);
    if (record) record.usedAt = now;
  }

  async remove(key: string, removedAt?: number): Promise<void> {
    this.#records.delete(key);
    if (removedAt !== undefined) this.#remember(removalId(key), removedAt);
  }

  async prune(limits: Limits, version: number): Promise<void> {
    for (const record of this.#records.values()) {
      if (record.version !== version) this.#records.delete(record.key);
    }
    this.#prune(limits);
  }

  async clear(removedAt: number): Promise<void> {
    this.#records.clear();
    this.#removals.clear();
    this.#remember(removalId(), removedAt);
  }

  async keys(now: number, version: number): Promise<string[]> {
    return [...this.#records.values()]
      .filter((record) => record.version === version && !isExpired(record, now))
      .map((record) => record.key);
  }

  async close(): Promise<void> {
    this.#records.clear();
    this.#removals.clear();
    clearTimeout(this.#sweep?.timer);
    this.#sweep = undefined;
  }

  #remember(id: string, removedAt: number): void {
    this.#removals.delete(id);
    this.#removals.set(id, removedAt);
    for (const [oldId, at] of this.#removals) {
      if (at > removedAt - REMOVAL_LIFETIME_MS) break;
      this.#removals.delete(oldId);
    }
  }

  #prune({ now, maxEntries, maxSize }: Limits): void {
    this.#removeExpired(now);
    let size = 0;
    for (const record of this.#records.values()) size += record.size;
    if (this.#records.size <= maxEntries && size <= maxSize) return;
    const oldestFirst = [...this.#records.values()].sort((a, b) => a.usedAt - b.usedAt);
    for (const record of oldestFirst) {
      if (this.#records.size <= maxEntries && size <= maxSize) return;
      this.#records.delete(record.key);
      size -= record.size;
    }
  }

  #removeExpired(now: number): void {
    for (const record of this.#records.values()) {
      if (isExpired(record, now)) this.#records.delete(record.key);
    }
  }

  /** Free the memory of expired records, even if the cache isn't used any more. */
  #sweepAt(expiresAt: number | null): void {
    if (expiresAt === null || (this.#sweep && this.#sweep.at <= expiresAt)) return;
    clearTimeout(this.#sweep?.timer);
    const delay = Math.max(expiresAt - Date.now(), MIN_SWEEP_DELAY_MS);
    const timer = setTimeout(() => {
      this.#sweep = undefined;
      this.#removeExpired(Date.now());
      this.#sweepAt(this.#nextExpiry());
    }, Math.min(delay, MAX_TIMER_DELAY_MS));
    // Node and Bun would otherwise not exit before the timer is due. Browsers return a number.
    (timer as { unref?: () => void }).unref?.();
    this.#sweep = { timer, at: expiresAt };
  }

  #nextExpiry(): number | null {
    let next: number | null = null;
    for (const { expiresAt } of this.#records.values()) {
      if (expiresAt !== null && (next === null || expiresAt < next)) next = expiresAt;
    }
    return next;
  }
}

/** Callers may change their bytes afterwards; that must not change the cache. */
function copy(record: StoredRecord): StoredRecord {
  const { data } = record;
  return { ...record, data: typeof data === "string" ? data : data.slice() };
}
