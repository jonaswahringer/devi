import { isExpired, type Limits, type Renewal, type Store, type StoredRecord } from "./store.ts";

/** Holds `session` entries, on every platform. */
export class MemoryStore implements Store {
  readonly #records = new Map<string, StoredRecord>();

  async read(key: string): Promise<StoredRecord | undefined> {
    const record = this.#records.get(key);
    return record && copy(record);
  }

  async write(record: StoredRecord, limits: Limits): Promise<void> {
    this.#records.set(record.key, copy(record));
    this.#prune(limits);
  }

  async renew(key: string, { now, expiresAt, etag }: Renewal): Promise<boolean> {
    const record = this.#records.get(key);
    if (!record || isExpired(record, now)) return false;
    if (etag !== undefined && record.etag !== etag) return false;
    Object.assign(record, { expiresAt, updatedAt: now, usedAt: now });
    return true;
  }

  async markUsed(key: string, now: number): Promise<void> {
    const record = this.#records.get(key);
    if (record) record.usedAt = now;
  }

  async remove(key: string): Promise<void> {
    this.#records.delete(key);
  }

  async prune(limits: Limits): Promise<void> {
    this.#prune(limits);
  }

  async clear(): Promise<void> {
    this.#records.clear();
  }

  async keys(now: number): Promise<string[]> {
    return [...this.#records.values()].filter((r) => !isExpired(r, now)).map((r) => r.key);
  }

  async close(): Promise<void> {
    this.#records.clear();
  }

  #prune({ now, maxEntries }: Limits): void {
    for (const record of this.#records.values()) {
      if (isExpired(record, now)) this.#records.delete(record.key);
    }
    const excess = this.#records.size - maxEntries;
    if (excess <= 0) return;
    const oldestFirst = [...this.#records.values()].sort((a, b) => a.usedAt - b.usedAt);
    for (const record of oldestFirst.slice(0, excess)) this.#records.delete(record.key);
  }
}

/** Callers may change their bytes afterwards; that must not change the cache. */
function copy(record: StoredRecord): StoredRecord {
  const { data } = record;
  return { ...record, data: typeof data === "string" ? data : data.slice() };
}
