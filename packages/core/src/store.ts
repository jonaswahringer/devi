import { latestPlausible } from "./timestamp.ts";

/** What a platform has to persist for one entry. Policy such as lifetimes is decided in `cache.ts`. */
export interface StoredRecord {
  key: string;
  /** Text is a serialized value, bytes are a binary value. */
  data: string | Uint8Array;
  etag: string | null;
  updatedAt: number;
  expiresAt: number | null;
  usedAt: number;
  /** When the request that led to this value started, or when it was written without one. */
  startedAt: number;
  /** Version of the app's data that this value belongs to. Other versions count as missing. */
  version: number;
  /** What the entry counts towards `maxSize`. */
  size: number;
}

export interface Limits {
  now: number;
  maxEntries: number;
  maxSize: number;
}

export interface Renewal {
  now: number;
  expiresAt: number | null;
  usedAt: number;
  version: number;
  /** Skip the renewal if the entry had already expired at this time, or was written by a later request. */
  startedAt: number;
  /** Skip the renewal if the stored ETag differs. */
  etag?: string;
}

/**
 * Raw storage of one platform.
 *
 * Calls take effect in the order they were made, and each call is atomic.
 */
export interface Store {
  /** Returns expired records and those of other versions, too. The caller owns the record, including its bytes. */
  read(key: string): Promise<StoredRecord | undefined>;
  /**
   * Write a record, then remove expired records and those beyond the limits. Writes that overlap may do
   * so once, after the last of them.
   *
   * With `onlyIfCurrent`, nothing is written if the record is {@link isOutdated}: the entry was
   * removed, or written by a later request, after `record.startedAt`.
   */
  write(record: StoredRecord, limits: Limits, onlyIfCurrent?: boolean): Promise<void>;
  /** Restart the lifetime. The entry then counts as written by the request that confirmed it. */
  renew(key: string, renewal: Renewal): Promise<boolean>;
  markUsed(key: string, now: number): Promise<void>;
  /**
   * Also remember when, for `onlyIfCurrent` writes.
   *
   * A removal can arrive late, for example if it runs again after the store was lost. So it leaves
   * alone what {@link isLater} than `removedAt`: an entry that was written since, and a newer removal.
   */
  remove(key: string, removedAt: number, now: number): Promise<void>;
  /**
   * Called after opening. Remove records of other versions and expired ones, then the least
   * recently used ones beyond the limits.
   */
  cleanUp(limits: Limits, version: number): Promise<void>;
  /** Like `remove`, for all records. */
  clear(removedAt: number, now: number): Promise<void>;
  /** Keys of all records of this version that have not expired. */
  keys(now: number, version: number): Promise<string[]>;
  close(): Promise<void>;
}

export function isExpired(record: Pick<StoredRecord, "expiresAt">, now: number): boolean {
  return record.expiresAt !== null && record.expiresAt <= now;
}

/** Removals are remembered for longer than any request takes. */
export const REMOVAL_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Name under which a store remembers the removal of one key, or of everything. */
export function removalId(key?: string): string {
  return key === undefined ? "all" : `key:${key}`;
}

/** A time in the future does not count: it was recorded before the clock was set back. */
export function isLater(time: number | undefined, than: number, now: number): boolean {
  return time !== undefined && time > than && time <= latestPlausible(now);
}

/**
 * Whether the entry was written by a later request, or removed, after `startedAt`.
 *
 * Within a tab, `timestamp` never returns the same time twice. Two tabs can get the same one;
 * then the removal counts as the later one, so removed data does not come back.
 */
export function isOutdated(
  startedAt: number,
  { writtenAt, removedAt }: { writtenAt?: number; removedAt: (number | undefined)[] },
  now: number,
): boolean {
  if (isLater(writtenAt, startedAt, now)) return true;
  const latest = latestPlausible(now);
  return removedAt.some((at) => at !== undefined && at >= startedAt && at <= latest);
}
