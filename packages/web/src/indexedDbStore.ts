import type { Limits, Renewal, Store, StoredRecord } from "@devi/core/internal";
import { isExpired, isOutdated, REMOVAL_LIFETIME_MS, removalId } from "@devi/core/internal";

const SCHEMA_VERSION = 2;
const ENTRIES = "entries";
const REMOVALS = "removals";
const BY_TIME = "byTime";
const BY_EXPIRY = "byExpiry";
const BY_USE = "byUse";

/** What an operation works with, within one transaction. */
interface Stores {
  entries: IDBObjectStore;
  removals: IDBObjectStore;
}

/** A removal the store remembers, see `removalId`. */
interface Removal {
  id: string;
  removedAt: number;
}

/** One IndexedDB database. Works in pages and in workers. */
export class IndexedDbStore implements Store {
  readonly #name: string;
  #database: Promise<IDBDatabase> | undefined;
  #isClosed = false;

  private constructor(name: string) {
    this.#name = name;
  }

  static async open(name: string): Promise<IndexedDbStore> {
    const store = new IndexedDbStore(name);
    await store.#connect();
    return store;
  }

  read(key: string): Promise<StoredRecord | undefined> {
    return this.#run("readonly", ({ entries }) =>
      done<StoredRecord | undefined>(entries.get(key)),
    );
  }

  write(record: StoredRecord, limits: Limits, onlyIfCurrent = false): Promise<void> {
    return this.#run("readwrite", async ({ entries, removals }) => {
      if (onlyIfCurrent) {
        const [stored, removed, cleared] = await Promise.all([
          done<StoredRecord | undefined>(entries.get(record.key)),
          done<Removal | undefined>(removals.get(removalId(record.key))),
          done<Removal | undefined>(removals.get(removalId())),
        ]);
        const changes = {
          writtenAt: stored?.startedAt,
          removedAt: [removed?.removedAt, cleared?.removedAt],
        };
        if (isOutdated(record.startedAt, changes, limits.now)) return;
      }
      entries.put(record);
      await pruneEntries(entries, limits);
    });
  }

  renew(key: string, { now, expiresAt, etag }: Renewal): Promise<boolean> {
    return this.#run("readwrite", async ({ entries }) => {
      const record = await done<StoredRecord | undefined>(entries.get(key));
      if (!record || isExpired(record, now)) return false;
      if (etag !== undefined && record.etag !== etag) return false;
      entries.put({ ...record, expiresAt, updatedAt: now, usedAt: now });
      return true;
    });
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#run("readwrite", async ({ entries }) => {
      const record = await done<StoredRecord | undefined>(entries.get(key));
      if (record) entries.put({ ...record, usedAt: now });
    });
  }

  remove(key: string, removedAt?: number): Promise<void> {
    return this.#run("readwrite", async ({ entries, removals }) => {
      entries.delete(key);
      if (removedAt === undefined) return;
      removals.put({ id: removalId(key), removedAt } satisfies Removal);
      await forgetRemovals(removals, removedAt);
    });
  }

  prune(limits: Limits): Promise<void> {
    return this.#run("readwrite", async ({ entries, removals }) => {
      await forgetRemovals(removals, limits.now);
      await pruneEntries(entries, limits);
    });
  }

  clear(removedAt: number): Promise<void> {
    return this.#run("readwrite", async ({ entries, removals }) => {
      entries.clear();
      removals.clear();
      removals.put({ id: removalId(), removedAt } satisfies Removal);
    });
  }

  keys(now: number): Promise<string[]> {
    return this.#run("readonly", async ({ entries }) => {
      const [all, expired] = await Promise.all([
        done(entries.getAllKeys()),
        done(entries.index(BY_EXPIRY).getAllKeys(IDBKeyRange.upperBound(now))),
      ]);
      const gone = new Set(expired);
      return all.filter((key) => !gone.has(key)) as string[];
    });
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    const database = await this.#database;
    this.#database = undefined;
    database?.close();
  }

  /** Browsers may drop a connection at any time, for example in the background. Then reconnect once. */
  async #run<R>(mode: IDBTransactionMode, operation: (stores: Stores) => Promise<R>): Promise<R> {
    const connection = this.#connect();
    try {
      return await transact(await connection, mode, operation);
    } catch (error) {
      if (this.#isClosed || !isConnectionLoss(error)) throw error;
      this.#disconnect(connection);
      return transact(await this.#connect(), mode, operation);
    }
  }

  #connect(): Promise<IDBDatabase> {
    if (!this.#database) {
      const connection: Promise<IDBDatabase> = openDatabase(this.#name, () =>
        this.#disconnect(connection),
      );
      connection.catch(() => this.#disconnect(connection));
      this.#database = connection;
    }
    return this.#database;
  }

  /** Many calls can notice the same loss; only the first one may drop the connection. */
  #disconnect(connection: Promise<IDBDatabase>): void {
    if (this.#database !== connection) return;
    this.#database = undefined;
    connection.then(
      (database) => database.close(),
      () => {},
    );
  }
}

/** Resolves once the transaction is committed, so a finished write is really stored. */
async function transact<R>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  operation: (stores: Stores) => Promise<R>,
): Promise<R> {
  const transaction = database.transaction([ENTRIES, REMOVALS], mode);
  const committed = commit(transaction);
  // If the operation throws, its error is reported and not the one of the aborted transaction.
  committed.catch(() => {});
  try {
    const result = await operation({
      entries: transaction.objectStore(ENTRIES),
      removals: transaction.objectStore(REMOVALS),
    });
    await committed;
    return result;
  } catch (error) {
    abort(transaction);
    // An aborted transaction knows the cause, such as a full disk; its requests only say "aborted".
    throw transaction.error ?? error;
  }
}

/** A closed connection, one the browser ended midway, or a browser database that crashed. */
function isConnectionLoss(error: unknown): boolean {
  const { name } = error as Error;
  return name === "InvalidStateError" || name === "AbortError" || name === "UnknownError";
}

function openDatabase(name: string, onClosed: () => void): Promise<IDBDatabase> {
  const request = indexedDB.open(name, SCHEMA_VERSION);
  request.onupgradeneeded = () => {
    const database = request.result;
    // It's a cache: with a new layout, it starts empty.
    for (const store of [...database.objectStoreNames]) database.deleteObjectStore(store);
    const entries = database.createObjectStore(ENTRIES, { keyPath: "key" });
    // Entries without an expiry have `null` here, which IndexedDB leaves out of the index.
    entries.createIndex(BY_EXPIRY, "expiresAt");
    entries.createIndex(BY_USE, "usedAt");
    database.createObjectStore(REMOVALS, { keyPath: "id" }).createIndex(BY_TIME, "removedAt");
  };
  return done(request).then((database) => {
    database.onclose = onClosed;
    // Another tab wants to delete or upgrade the database: don't block it.
    database.onversionchange = () => {
      onClosed();
      database.close();
    };
    return database;
  });
}

function forgetRemovals(removals: IDBObjectStore, now: number): Promise<void> {
  const old = IDBKeyRange.upperBound(now - REMOVAL_LIFETIME_MS);
  return deleteAll(removals.index(BY_TIME).openKeyCursor(old), removals);
}

async function pruneEntries(entries: IDBObjectStore, { now, maxEntries }: Limits): Promise<void> {
  await deleteAll(entries.index(BY_EXPIRY).openKeyCursor(IDBKeyRange.upperBound(now)), entries);
  const excess = (await done(entries.count())) - maxEntries;
  if (excess > 0) await deleteAll(entries.index(BY_USE).openKeyCursor(), entries, excess);
}

function deleteAll(
  cursorRequest: IDBRequest<IDBCursor | null>,
  store: IDBObjectStore,
  limit = Infinity,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let deleted = 0;
    cursorRequest.onerror = () => reject(cursorRequest.error);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || deleted >= limit) return resolve();
      store.delete(cursor.primaryKey);
      deleted += 1;
      cursor.continue();
    };
  });
}

function done<R>(request: IDBRequest<R>): Promise<R> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Undo everything the transaction did so far. */
function abort(transaction: IDBTransaction): void {
  try {
    transaction.abort();
  } catch {
    // It already ended, usually because the failure aborted it.
  }
}

function commit(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Transaction aborted."));
  });
}
