import {
  isExpired,
  isLater,
  isOutdated,
  type Limits,
  REMOVAL_LIFETIME_MS,
  type Renewal,
  removalId,
  type Store,
  type StoredRecord,
} from "@devi-cache/core/internal";

/** The simplest store that fulfils the contract. Tests of everything above the stores use it. */
export class MemoryStore implements Store {
  readonly #records = new Map<string, StoredRecord>();
  readonly #removals = new Map<string, number>();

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
    this.#enforceLimits(limits);
  }

  async renew(key: string, renewal: Renewal): Promise<boolean> {
    const { now, expiresAt, usedAt, version, startedAt, etag } = renewal;
    const record = this.#records.get(key);
    if (!record || record.version !== version || isExpired(record, startedAt)) return false;
    if (isOutdated(startedAt, { writtenAt: record.startedAt, removedAt: [] }, now)) return false;
    if (etag !== undefined && record.etag !== etag) return false;
    Object.assign(record, { expiresAt, updatedAt: now, usedAt, startedAt });
    return true;
  }

  async markUsed(key: string, now: number): Promise<void> {
    const record = this.#records.get(key);
    if (record) record.usedAt = now;
  }

  async remove(key: string, removedAt: number, now: number): Promise<void> {
    if (!isLater(this.#records.get(key)?.startedAt, removedAt, now)) this.#records.delete(key);
    this.#remember(removalId(key), removedAt, now);
  }

  async cleanUp(limits: Limits, version: number): Promise<void> {
    for (const record of this.#records.values()) {
      if (record.version !== version) this.#records.delete(record.key);
    }
    this.#enforceLimits(limits);
  }

  async clear(removedAt: number, now: number): Promise<void> {
    for (const { key, startedAt } of this.#records.values()) {
      if (!isLater(startedAt, removedAt, now)) this.#records.delete(key);
    }
    this.#remember(removalId(), removedAt, now);
  }

  async keys(now: number, version: number): Promise<string[]> {
    return [...this.#records.values()]
      .filter((record) => record.version === version && !isExpired(record, now))
      .map((record) => record.key);
  }

  async close(): Promise<void> {
    this.#records.clear();
    this.#removals.clear();
  }

  #remember(id: string, removedAt: number, now: number): void {
    if (!isLater(this.#removals.get(id), removedAt, now)) this.#removals.set(id, removedAt);
    for (const [oldId, at] of this.#removals) {
      if (at <= now - REMOVAL_LIFETIME_MS) this.#removals.delete(oldId);
    }
  }

  #enforceLimits({ now, maxEntries, maxSize }: Limits): void {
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
}

/** Callers may change their bytes afterwards; that must not change the cache. */
function copy(record: StoredRecord): StoredRecord {
  const { data } = record;
  return { ...record, data: typeof data === "string" ? data : data.slice() };
}
