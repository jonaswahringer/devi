import { CallGuard } from "./callGuard.ts";
import type {
  Devi,
  DeviEntry,
  DeviOptions,
  DeviSerializer,
  RenewOptions,
  SetOptions,
} from "./devi.ts";
import { warnInDevelopment } from "./development.ts";
import { DeviError, StoreLostError, toDeviError } from "./errors.ts";
import { ProblemReporter } from "./problemReporter.ts";
import { isExpired, type Limits, type Store, type StoredRecord } from "./store.ts";
import { timestamp } from "./timestamp.ts";

const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_MAX_SIZE = 50_000_000;
const DEFAULT_VERSION = 1;

/** Turning this much text into objects takes a few milliseconds on a slow device, and the app stands still. */
const LARGE_TEXT_LENGTH = 1_000_000;

/** Reads within this time don't write a new "last used" time, so most reads stay read-only. */
const USED_AT_PRECISION_MS = 60_000;

/**
 * Beyond this, loading from the network is better than waiting for the cache.
 * A healthy storage answers within a few milliseconds, also right after opening.
 */
const TIME_LIMIT_MS = 500;

/** A storage that does not answer affects all calls, so any answer in time shows that this is over. */
const ANY_CALL = "any call";

/** Decides what happens to a call when the storage hangs or is lost, see `#run` and `#callStore`. */
type CallKind = "read" | "write" | "removal";

export interface CacheConfig extends Omit<DeviOptions, "name"> {
  /**
   * Called on first use, and again if it failed or if the store was lost, but not after `unavailable`.
   * The signal is aborted if the store does not close in time. A store that can be ended by force
   * then releases everything, even if it is still opening.
   */
  openStore: (signal: AbortSignal) => Promise<Store>;
  timeLimitMs?: number;
}

/** The caching policy shared by all platforms, on top of a platform's {@link Store}. */
export function createCache(config: CacheConfig): Devi {
  return new Cache(config);
}

class Cache implements Devi {
  readonly #openStore: CacheConfig["openStore"];
  readonly #ttl: number;
  readonly #maxEntries: number;
  readonly #maxSize: number;
  readonly #version: number;
  readonly #serializer: DeviSerializer;
  readonly #guard: CallGuard;
  readonly #problems: ProblemReporter;
  #store: Promise<Store> | undefined;
  #closed = false;
  /** Ends a store that does not close in time. */
  readonly #force = new AbortController();
  #lastTick = 0;

  constructor(config: CacheConfig) {
    const { ttl, maxEntries, maxSize, version, serializer, timeLimitMs } = config;
    this.#openStore = config.openStore;
    this.#ttl = validTtl(ttl ?? Infinity);
    this.#maxEntries = validMaxEntries(maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.#maxSize = validMaxSize(maxSize ?? DEFAULT_MAX_SIZE);
    this.#version = validVersion(version ?? DEFAULT_VERSION);
    this.#serializer = serializer ?? JSON;
    this.#problems = new ProblemReporter(config.onCacheError);
    this.#guard = new CallGuard(timeLimitMs ?? TIME_LIMIT_MS);
  }

  get<T = unknown>(key: string): Promise<DeviEntry<T> | undefined> {
    return this.#run("get", "read", async (store) => {
      const now = Date.now();
      const record = await store.read(key);
      if (!record || record.version !== this.#version || isExpired(record, now)) return undefined;
      if (now - record.usedAt >= USED_AT_PRECISION_MS) {
        // Only affects which entry is evicted first, so the read neither waits nor fails.
        store.markUsed(key, this.#tick()).catch(() => {});
      }
      return this.#toEntry<T>(record);
    });
  }

  async set(key: string, value: unknown, options: SetOptions = {}): Promise<void> {
    // Serialized before anything async, so later changes to the object are not stored.
    const data = this.#toStorable(key, value);
    if (typeof data === "string" && data.length > LARGE_TEXT_LENGTH) warnAboutLargeText(key, data);
    const ttl = validTtl(options.ttl ?? this.#ttl);
    const startedAt = options.startedAt ?? timestamp();
    const onlyIfCurrent = options.startedAt !== undefined;
    return this.#run("set", "write", async (store) => {
      const now = Date.now();
      const record: StoredRecord = {
        key,
        data,
        etag: options.etag ?? null,
        updatedAt: now,
        expiresAt: expiry(now, ttl),
        usedAt: this.#tick(),
        startedAt,
        version: this.#version,
        size: sizeOf(key, data),
      };
      await store.write(record, this.#limits(), onlyIfCurrent);
    });
  }

  async renew(key: string, { etag, ttl, startedAt = timestamp() }: RenewOptions = {}): Promise<boolean> {
    const lifetime = validTtl(ttl ?? this.#ttl);
    return this.#run("renew", "write", (store) => {
      const now = Date.now();
      return store.renew(key, {
        now,
        expiresAt: expiry(now, lifetime),
        usedAt: this.#tick(),
        startedAt,
        etag,
        version: this.#version,
      });
    });
  }

  delete(key: string): Promise<void> {
    const removedAt = timestamp();
    return this.#run("delete", "removal", (store) => store.remove(key, removedAt, Date.now()));
  }

  clear(): Promise<void> {
    const removedAt = timestamp();
    return this.#run("clear", "removal", (store) => store.clear(removedAt, Date.now()));
  }

  keys(): Promise<string[]> {
    return this.#run("keys", "read", async (store) =>
      (await store.keys(Date.now(), this.#version)).sort(),
    );
  }

  async size(): Promise<number> {
    return (await this.keys()).length;
  }

  reportCacheError(error: DeviError): void {
    this.#problems.report(error);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    // A store that never opened has nothing to release.
    const released = this.#store?.then(
      (store) => store.close(),
      () => {},
    );
    if (!released) return;
    try {
      await this.#guard.watch(released);
    } catch (error) {
      this.#force.abort();
      throw error;
    }
  }

  /**
   * Run a call within the time limit. While the storage is stalled, calls fail at once instead of
   * piling up. Removals are the exception: they have to take effect once it answers again.
   */
  async #run<R>(
    name: string,
    kind: CallKind,
    operation: (store: Store) => Promise<R>,
  ): Promise<R> {
    try {
      if (this.#closed) throw new DeviError("closed", "This devi instance is closed.");
      if (this.#guard.isStalled && kind !== "removal") throw this.#guard.timeoutError();
      const result = await this.#guard.watch(this.#callStore(kind, operation));
      this.#problems.succeeded(name);
      this.#problems.succeeded(ANY_CALL);
      return result;
    } catch (cause) {
      const error = toDeviError(cause);
      this.#problems.failed(error, error.code === "timeout" ? ANY_CALL : name);
      throw error;
    }
  }

  /**
   * After a loss, the call runs again on another store, unless it is a write: it may have been stored
   * before the loss, and something later may have replaced or removed it. Repeating it would undo that.
   */
  async #callStore<R>(kind: CallKind, operation: (store: Store) => Promise<R>): Promise<R> {
    try {
      return await this.#tryStore(operation);
    } catch (error) {
      if (!(error instanceof StoreLostError) || kind === "write" || this.#closed) throw error;
      return this.#tryStore(operation);
    }
  }

  /** A lost store is forgotten, so the next call opens another one. */
  async #tryStore<R>(operation: (store: Store) => Promise<R>): Promise<R> {
    const opening = this.#open();
    try {
      return await operation(await opening);
    } catch (error) {
      if (error instanceof StoreLostError && this.#store === opening) this.#store = undefined;
      throw error;
    }
  }

  #open(): Promise<Store> {
    if (!this.#store) {
      const opening = this.#openStore(this.#force.signal).then(async (store) => {
        try {
          await store.cleanUp(this.#limits(), this.#version);
          return store;
        } catch (error) {
          store.close().catch(() => {});
          throw error;
        }
      });
      opening.catch((error) => {
        if (this.#store === opening && !isPermanent(error)) this.#store = undefined;
      });
      this.#store = opening;
    }
    return this.#store;
  }

  #limits(): Limits {
    return { now: Date.now(), maxEntries: this.#maxEntries, maxSize: this.#maxSize };
  }

  /** Strictly increasing, so entries written within one millisecond still have an order. */
  #tick(): number {
    this.#lastTick = Math.max(Date.now(), this.#lastTick + 1);
    return this.#lastTick;
  }

  #toStorable(key: string, value: unknown): string | Uint8Array {
    const operation = `storing ${key}`;
    try {
      const data = this.#serialize(key, value);
      if (sizeOf(key, data) > this.#maxSize) throw tooLargeError(key, this.#maxSize);
      this.#problems.succeeded(operation);
      return data;
    } catch (error) {
      this.#problems.failed(toDeviError(error), operation);
      throw error;
    }
  }

  #serialize(key: string, value: unknown): string | Uint8Array {
    try {
      if (value instanceof Uint8Array) return new Uint8Array(value);
      const text = this.#serializer.stringify(value);
      if (typeof text === "string") return text;
    } catch (cause) {
      throw valueError(key, "stored", toDeviError(cause).message, cause);
    }
    throw valueError(key, "stored", `it is ${typeof value}.`);
  }

  #parse(key: string, data: string | Uint8Array): unknown {
    if (typeof data !== "string") return data;
    const operation = `reading ${key}`;
    try {
      const value = this.#serializer.parse(data);
      this.#problems.succeeded(operation);
      return value;
    } catch (cause) {
      const error = valueError(key, "read", toDeviError(cause).message, cause);
      this.#problems.failed(error, operation);
      throw error;
    }
  }

  #toEntry<T>(record: StoredRecord): DeviEntry<T> {
    const { key, data, etag, updatedAt, expiresAt } = record;
    return {
      key,
      value: this.#parse(key, data) as T,
      etag: etag ?? undefined,
      updatedAt,
      expiresAt: expiresAt ?? undefined,
    };
  }
}

/** An environment without storage does not get one later. Any other failure is worth another try. */
function isPermanent(error: unknown): boolean {
  return error instanceof DeviError && error.code === "unavailable";
}

function warnAboutLargeText(key: string, text: string): void {
  const megabytes = (text.length / 1_000_000).toFixed(1);
  warnInDevelopment(
    `size ${key}`,
    `"${key}" is ${megabytes} MB of JSON. Reading or writing it can briefly freeze the app. ` +
      "Consider splitting it into smaller entries, such as one per page of results.",
  );
}

/** What an entry counts towards `maxSize`. */
function sizeOf(key: string, data: string | Uint8Array): number {
  return key.length + data.length;
}

function expiry(now: number, ttl: number): number | null {
  return ttl === Infinity ? null : now + ttl;
}

function validTtl(ttl: number): number {
  if (!(ttl > 0)) throw new RangeError(`ttl must be more than 0 milliseconds, got ${ttl}.`);
  return ttl;
}

function validMaxEntries(maxEntries: number): number {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError(`maxEntries must be a whole number of at least 1, got ${maxEntries}.`);
  }
  return maxEntries;
}

function validMaxSize(maxSize: number): number {
  if (!(maxSize > 0)) throw new RangeError(`maxSize must be more than 0 bytes, got ${maxSize}.`);
  // Not every database takes `Infinity`.
  return Math.min(maxSize, Number.MAX_SAFE_INTEGER);
}

function validVersion(version: number): number {
  if (!Number.isSafeInteger(version)) {
    throw new RangeError(`version must be a whole number, got ${version}.`);
  }
  return version;
}

function tooLargeError(key: string, maxSize: number): DeviError {
  return new DeviError("quota", `The value of "${key}" is larger than maxSize (${maxSize} bytes).`);
}

/** Names the key, so that the problems of different values are told apart. */
function valueError(key: string, action: "stored" | "read", reason: string, cause?: unknown): DeviError {
  return new DeviError("storage", `The value of "${key}" can't be ${action}: ${reason}`, { cause });
}
