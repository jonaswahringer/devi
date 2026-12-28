import type {
  Devi,
  DeviEntry,
  DeviOptions,
  DeviSerializer,
  RenewOptions,
  SetOptions,
} from "./devi.ts";
import { warnInDevelopment } from "./development.ts";
import { DeviError, toDeviError } from "./errors.ts";
import { isExpired, type Limits, type Store, type StoredRecord } from "./store.ts";

const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_MAX_SIZE = 50_000_000;

/** Turning this much text into objects takes a few milliseconds on a slow device, and the app stands still. */
const LARGE_TEXT_LENGTH = 1_000_000;

/** Reads within this time don't write a new "last used" time, so most reads stay read-only. */
const USED_AT_PRECISION_MS = 60_000;

export interface CacheConfig extends Omit<DeviOptions, "name"> {
  /** Called on first use, and again if it failed, but not after `unavailable`. */
  openStore: () => Promise<Store>;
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
  readonly #serializer: DeviSerializer;
  #store: Promise<Store> | undefined;
  #closed = false;
  #lastTick = 0;

  constructor(config: CacheConfig) {
    const { ttl, maxEntries, maxSize, serializer } = config;
    this.#openStore = config.openStore;
    this.#ttl = validTtl(ttl ?? Infinity);
    this.#maxEntries = validMaxEntries(maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.#maxSize = validMaxSize(maxSize ?? DEFAULT_MAX_SIZE);
    this.#serializer = serializer ?? JSON;
  }

  get<T = unknown>(key: string): Promise<DeviEntry<T> | undefined> {
    return this.#run(async (store) => {
      const now = Date.now();
      const record = await store.read(key);
      if (!record || isExpired(record, now)) return undefined;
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
    return this.#run(async (store) => {
      const now = Date.now();
      const record: StoredRecord = {
        key,
        data,
        etag: options.etag ?? null,
        updatedAt: now,
        expiresAt: expiry(now, ttl),
        usedAt: this.#tick(),
        size: sizeOf(key, data),
      };
      await store.write(record, this.#limits());
    });
  }

  async renew(key: string, { etag, ttl }: RenewOptions = {}): Promise<boolean> {
    const lifetime = validTtl(ttl ?? this.#ttl);
    return this.#run((store) => {
      const now = Date.now();
      return store.renew(key, {
        now,
        expiresAt: expiry(now, lifetime),
        usedAt: this.#tick(),
        etag,
      });
    });
  }

  delete(key: string): Promise<void> {
    return this.#run((store) => store.remove(key));
  }

  clear(): Promise<void> {
    return this.#run((store) => store.clear());
  }

  keys(): Promise<string[]> {
    return this.#run(async (store) => (await store.keys(Date.now())).sort());
  }

  async size(): Promise<number> {
    return (await this.keys()).length;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    // A store that never opened has nothing to release.
    await this.#store?.then(
      (store) => store.close(),
      () => {},
    );
  }

  async #run<R>(operation: (store: Store) => Promise<R>): Promise<R> {
    try {
      if (this.#closed) throw new DeviError("closed", "This devi instance is closed.");
      return await operation(await this.#open());
    } catch (cause) {
      throw toDeviError(cause);
    }
  }

  #open(): Promise<Store> {
    if (!this.#store) {
      const opening = this.#openStore().then(async (store) => {
        try {
          await store.cleanUp(this.#limits());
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
    const data = this.#serialize(key, value);
    if (sizeOf(key, data) > this.#maxSize) throw tooLargeError(key, this.#maxSize);
    return data;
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

function tooLargeError(key: string, maxSize: number): DeviError {
  return new DeviError("quota", `The value of "${key}" is larger than maxSize (${maxSize} bytes).`);
}

function valueError(key: string, action: "stored" | "read", reason: string, cause?: unknown): DeviError {
  return new DeviError("storage", `The value of "${key}" can't be ${action}: ${reason}`, { cause });
}
