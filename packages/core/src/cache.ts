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
import { MemoryStore } from "./memoryStore.ts";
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

export interface CacheConfig extends Omit<DeviOptions, "name"> {
  /** Called on first use, and again if it failed or if the store was lost, but not after `unavailable`. */
  openStore: () => Promise<Store>;
  timeLimitMs?: number;
}

/** The caching policy shared by all platforms, on top of a platform's {@link Store}. */
export function createCache(config: CacheConfig): Devi {
  return new Cache(config);
}

class Cache implements Devi {
  readonly #session = new MemoryStore();
  readonly #openStore: () => Promise<Store>;
  readonly #ttl: number;
  readonly #maxEntries: number;
  readonly #maxSize: number;
  readonly #version: number;
  readonly #serializer: DeviSerializer;
  readonly #guard: CallGuard;
  readonly #problems: ProblemReporter;
  #persistent: Promise<Store> | undefined;
  #closed = false;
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
    return this.#run("get", async (persistent) => {
      const now = Date.now();
      for (const store of [this.#session, persistent]) {
        const record = await store.read(key);
        if (!record || record.version !== this.#version || isExpired(record, now)) continue;
        if (now - record.usedAt >= USED_AT_PRECISION_MS) {
          // Only affects which entry is evicted first, so the read neither waits nor fails.
          store.markUsed(key, this.#tick()).catch(() => {});
        }
        return this.#toEntry<T>(record);
      }
      return undefined;
    });
  }

  async set(key: string, value: unknown, options: SetOptions = {}): Promise<void> {
    // Serialized before anything async, so later changes to the object are not stored.
    const data = this.#toStorable(key, value);
    if (typeof data === "string" && data.length > LARGE_TEXT_LENGTH) warnAboutLargeText(key, data);
    const ttl = validTtl(options.ttl ?? this.#ttl);
    const startedAt = options.startedAt ?? timestamp();
    const onlyIfCurrent = options.startedAt !== undefined;
    return this.#run("set", async (persistent) => {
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
      const [target, other] =
        options.retention === "session"
          ? [this.#session, persistent]
          : [persistent, this.#session];
      // Both are issued at once: that way, overlapping calls take effect in call order.
      await Promise.all([other.remove(key), target.write(record, this.#limits(), onlyIfCurrent)]);
    });
  }

  async renew(key: string, { etag, ttl }: RenewOptions = {}): Promise<boolean> {
    const lifetime = validTtl(ttl ?? this.#ttl);
    return this.#run("renew", async (persistent) => {
      const now = Date.now();
      const renewal = { now, expiresAt: expiry(now, lifetime), etag, version: this.#version };
      const renewed = await Promise.all([
        this.#session.renew(key, renewal),
        persistent.renew(key, renewal),
      ]);
      return renewed.includes(true);
    });
  }

  delete(key: string): Promise<void> {
    const now = timestamp();
    return this.#run("delete", async (persistent) => {
      await Promise.all([this.#session.remove(key, now), persistent.remove(key, now)]);
    }, "always");
  }

  clear(): Promise<void> {
    const now = timestamp();
    return this.#run("clear", async (persistent) => {
      await Promise.all([this.#session.clear(now), persistent.clear(now)]);
    }, "always");
  }

  keys(): Promise<string[]> {
    return this.#run("keys", async (persistent) => {
      const now = Date.now();
      const keys = await Promise.all(
        [this.#session, persistent].map((store) => store.keys(now, this.#version)),
      );
      return [...new Set(keys.flat())].sort();
    });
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
    await this.#session.close();
    // A store that never opened has nothing to release.
    const released = this.#persistent?.then(
      (store) => store.close(),
      () => {},
    );
    if (released) await this.#guard.watch(released);
  }

  /**
   * Run a call within the time limit. While the storage is stalled, calls fail at once instead of
   * piling up. Removals are the exception (`always`): they have to take effect once it answers again.
   */
  async #run<R>(
    name: string,
    operation: (persistent: Store) => Promise<R>,
    whenStalled: "fail" | "always" = "fail",
  ): Promise<R> {
    try {
      if (this.#closed) throw new DeviError("closed", "This devi instance is closed.");
      if (this.#guard.isStalled && whenStalled === "fail") throw this.#guard.timeoutError();
      const result = await this.#guard.watch(this.#callStore(operation));
      this.#problems.succeeded(name);
      this.#problems.succeeded(ANY_CALL);
      return result;
    } catch (cause) {
      const error = toDeviError(cause);
      this.#problems.failed(error, error.code === "timeout" ? ANY_CALL : name);
      throw error;
    }
  }

  /** Every operation can safely run twice, so a lost store is replaced without the caller noticing. */
  async #callStore<R>(operation: (persistent: Store) => Promise<R>): Promise<R> {
    const opening = this.#open();
    try {
      return await operation(await opening);
    } catch (error) {
      if (!(error instanceof StoreLostError) || this.#closed) throw error;
      if (this.#persistent === opening) this.#persistent = undefined;
      return operation(await this.#open());
    }
  }

  #open(): Promise<Store> {
    if (!this.#persistent) {
      const opening = this.#openStore().then(async (store) => {
        await store.prune(this.#limits(), this.#version);
        return store;
      });
      opening.catch((error) => {
        if (this.#persistent === opening && !isPermanent(error)) this.#persistent = undefined;
      });
      this.#persistent = opening;
    }
    return this.#persistent;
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
    const operation = `value of ${key}`;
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
    try {
      return this.#serializer.parse(data);
    } catch (cause) {
      throw valueError(key, "read", toDeviError(cause).message, cause);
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
