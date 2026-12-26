import type { DeviError } from "./errors.ts";

/**
 * Where an entry lives.
 *
 * - `persistent`: on disk. Survives reloads and restarts.
 * - `session`: in memory only, never on disk. Gone after a reload or restart.
 */
export type Retention = "persistent" | "session";

export interface DeviEntry<T = unknown> {
  key: string;
  value: T;
  /** Version of the value as named by the server, used for conditional requests. */
  etag: string | undefined;
  /** When the value was last written or confirmed by the server (epoch milliseconds). */
  updatedAt: number;
  /** When the entry stops being readable (epoch milliseconds). `undefined`: never. */
  expiresAt: number | undefined;
}

export interface TtlOptions {
  /** Lifetime in milliseconds. `Infinity` never expires. Default: the `ttl` of the instance. */
  ttl?: number;
}

export interface SetOptions extends TtlOptions {
  /** Default: `persistent`. */
  retention?: Retention;
  etag?: string;
  /**
   * When the request for this value started (`Date.now()`), if you load it without `refresh`.
   * The value is not stored if the entry was removed, or set by a later request, since then.
   */
  startedAt?: number;
}

export interface RenewOptions extends TtlOptions {
  /** Renew only if the stored entry still has this ETag. */
  etag?: string;
}

/** Turns values into text and back. `JSON` and `superjson` both fit. */
export interface DeviSerializer {
  stringify(value: unknown): string | undefined;
  parse(text: string): unknown;
}

/** Options that every platform's `createDevi` accepts. */
export interface DeviOptions {
  /** Database name. Different names never share entries. Default: `default`. */
  name?: string;
  /** Default lifetime of entries in milliseconds. Default: `Infinity`. */
  ttl?: number;
  /** Beyond this, the least recently used entries are removed. Default: 1000. */
  maxEntries?: number;
  /**
   * Beyond this many bytes, the least recently used entries are removed. Approximate: it counts one
   * byte for each character of text. Default: 50,000,000 (50 MB).
   */
  maxSize?: number;
  /**
   * Version of your data. Raise it when the shape or meaning of stored values changes:
   * entries of any other version are never returned, and removed on the next start. Default: 1.
   */
  version?: number;
  serializer?: DeviSerializer;
  /**
   * Called when the cache failed and `refresh` or `useLocalFirstQuery` went on without it.
   * The place to log problems in production. A problem that lasts is reported once.
   * Errors of calls you make yourself, such as `get`, are thrown instead. Default: `console.warn`.
   */
  onCacheError?: (error: DeviError) => void;
}

/** An on-device cache. Every platform package returns this interface from `createDevi`. */
export interface Devi {
  /** The entry, or `undefined` if there is none or it has expired. */
  get<T = unknown>(key: string): Promise<DeviEntry<T> | undefined>;
  /** Bytes (`Uint8Array`) are stored as they are, everything else goes through the serializer. */
  set(key: string, value: unknown, options?: SetOptions): Promise<void>;
  /**
   * Restart the lifetime of an entry without changing its value, for example after a 304.
   * Resolves to `false` if there was nothing to renew.
   */
  renew(key: string, options?: RenewOptions): Promise<boolean>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  keys(): Promise<string[]>;
  size(): Promise<number>;
  /**
   * For code that goes on without the cache after an error, as `refresh` does:
   * passes the error to `onCacheError`, unless that problem was reported before.
   */
  reportCacheError(error: DeviError): void;
  /** Release the database. Later calls reject with a `closed` error. */
  close(): Promise<void>;
}
