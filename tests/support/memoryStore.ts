import {
  isExpired,
  type Limits,
  type Renewal,
  type Store,
  type StoredRecord,
} from "@devi-cache/core/internal";

/** The simplest store that fulfils the contract. Tests of everything above the stores use it. */
export class MemoryStore implements Store {
  readonly #records = new Map<string, StoredRecord>();

  async read(key: string): Promise<StoredRecord | undefined> {
    const record = this.#records.get(key);
    return record && copy(record);
  }

  async write(record: StoredRecord, limits: Limits): Promise<void> {
    this.#records.set(record.key, copy(record));
    this.#enforceLimits(limits);
  }

  async renew(key: string, renewal: Renewal): Promise<boolean> {
    const { now, expiresAt, usedAt, etag } = renewal;
    const record = this.#records.get(key);
    if (!record || isExpired(record, now)) return false;
    if (etag !== undefined && record.etag !== etag) return false;
    Object.assign(record, { expiresAt, updatedAt: now, usedAt });
    return true;
  }

  async markUsed(key: string, now: number): Promise<void> {
    const record = this.#records.get(key);
    if (record) record.usedAt = now;
  }

  async remove(key: string): Promise<void> {
    this.#records.delete(key);
  }

  async cleanUp(limits: Limits): Promise<void> {
    this.#enforceLimits(limits);
  }

  async clear(): Promise<void> {
    this.#records.clear();
  }

  async keys(now: number): Promise<string[]> {
    return [...this.#records.values()]
      .filter((record) => !isExpired(record, now))
      .map((record) => record.key);
  }

  async close(): Promise<void> {
    this.#records.clear();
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
