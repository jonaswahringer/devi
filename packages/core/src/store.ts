/** What a platform has to persist for one entry. Policy such as lifetimes is decided in `cache.ts`. */
export interface StoredRecord {
  key: string;
  /** Text is a serialized value, bytes are a binary value. */
  data: string | Uint8Array;
  etag: string | null;
  updatedAt: number;
  expiresAt: number | null;
  usedAt: number;
}

export interface Limits {
  now: number;
  maxEntries: number;
}

export interface Renewal {
  now: number;
  expiresAt: number | null;
  /** Skip the renewal if the stored ETag differs. */
  etag?: string;
}

/**
 * Raw storage of one platform.
 *
 * Calls take effect in the order they were made, and each call is atomic.
 */
export interface Store {
  /** Returns expired records too. */
  read(key: string): Promise<StoredRecord | undefined>;
  /** Write a record, then prune. */
  write(record: StoredRecord, limits: Limits): Promise<void>;
  renew(key: string, renewal: Renewal): Promise<boolean>;
  markUsed(key: string, now: number): Promise<void>;
  remove(key: string): Promise<void>;
  /** Remove expired records, then the least recently used ones beyond the limit. */
  prune(limits: Limits): Promise<void>;
  clear(): Promise<void>;
  /** Keys of all records that have not expired. */
  keys(now: number): Promise<string[]>;
  close(): Promise<void>;
}

export function isExpired(record: Pick<StoredRecord, "expiresAt">, now: number): boolean {
  return record.expiresAt !== null && record.expiresAt <= now;
}
