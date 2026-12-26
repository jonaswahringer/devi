import type { Limits, Renewal, Store, StoredRecord } from "@devi/core/internal";
import { GroupedWrites, isExpired, isOutdated, REMOVAL_LIFETIME_MS, removalId } from "@devi/core/internal";

const SCHEMA_VERSION = 3;
const ENTRIES = "entries";
const VALUES = "values";
const REMOVALS = "removals";
const BY_TIME = "byTime";
const BY_EXPIRY = "byExpiry";
const BY_USE = "byUse";

/**
 * An entry without its value. The value has a place of its own, under the same key, because
 * IndexedDB only writes whole records: this way, renewing an entry does not rewrite a large value.
 */
type EntryDetails = Omit<StoredRecord, "data">;

interface Write {
  record: StoredRecord;
  limits: Limits;
  onlyIfCurrent: boolean;
}

/** What an operation works with, within one transaction. */
interface Stores {
  entries: IDBObjectStore;
  values: IDBObjectStore;
  removals: IDBObjectStore;
}

/** A removal the store remembers, see `removalId`. */
interface Removal {
  id: string;
  removedAt: number;
}

/** One IndexedDB database. Runs in the worker. */
export class IndexedDbStore implements Store {
  readonly #name: string;
  #database: Promise<IDBDatabase> | undefined;
  #isClosed = false;
  readonly #writes = new GroupedWrites<Write>((writes) => this.#storeWrites(writes));

  private constructor(name: string) {
    this.#name = name;
  }

  static async open(name: string): Promise<IndexedDbStore> {
    const store = new IndexedDbStore(name);
    await store.#connect();
    return store;
  }

  read(key: string): Promise<StoredRecord | undefined> {
    return this.#run("readonly", async ({ entries, values }) => {
      const [details, data] = await Promise.all([
        done<EntryDetails | undefined>(entries.get(key)),
        done<StoredRecord["data"]>(values.get(key)),
      ]);
      return details && { ...details, data };
    });
  }

  write(record: StoredRecord, limits: Limits, onlyIfCurrent = false): Promise<void> {
    return this.#writes.add({ record, limits, onlyIfCurrent });
  }

  renew(key: string, { now, expiresAt, etag }: Renewal): Promise<boolean> {
    return this.#run("readwrite", async ({ entries }) => {
      const record = await done<EntryDetails | undefined>(entries.get(key));
      if (!record || isExpired(record, now)) return false;
      if (etag !== undefined && record.etag !== etag) return false;
      entries.put({ ...record, expiresAt, updatedAt: now, usedAt: now });
      return true;
    });
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#run("readwrite", async ({ entries }) => {
      const record = await done<EntryDetails | undefined>(entries.get(key));
      if (record) entries.put({ ...record, usedAt: now });
    });
  }

  remove(key: string, removedAt?: number): Promise<void> {
    return this.#run("readwrite", async ({ entries, values, removals }) => {
      entries.delete(key);
      values.delete(key);
      if (removedAt === undefined) return;
      removals.put({ id: removalId(key), removedAt } satisfies Removal);
      await forgetRemovals(removals, removedAt);
    });
  }

  prune(limits: Limits): Promise<void> {
    return this.#run("readwrite", async (stores) => {
      await forgetRemovals(stores.removals, limits.now);
      await pruneEntries(stores, limits);
    });
  }

  clear(removedAt: number): Promise<void> {
    return this.#run("readwrite", async ({ entries, values, removals }) => {
      entries.clear();
      values.clear();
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

  #storeWrites(writes: Write[]): Promise<void> {
    return this.#transact("readwrite", async (stores) => {
      for (const { record, limits, onlyIfCurrent } of writes) {
        if (onlyIfCurrent && (await isRecordOutdated(stores, record, limits.now))) continue;
        const { data, ...details } = record;
        stores.entries.put(details satisfies EntryDetails);
        stores.values.put(data, record.key);
      }
      await pruneEntries(stores, writes.at(-1)!.limits);
    });
  }

  #run<R>(mode: IDBTransactionMode, operation: (stores: Stores) => Promise<R>): Promise<R> {
    this.#writes.flush();
    return this.#transact(mode, operation);
  }

  /**
   * Browsers may drop a connection at any time, for example in the background. A call that notices
   * it before its transaction started reconnects. A transaction that was interrupted fails and is not
   * repeated: later calls may be done already, and the repetition would undo them.
   */
  async #transact<R>(
    mode: IDBTransactionMode,
    operation: (stores: Stores) => Promise<R>,
  ): Promise<R> {
    let connection = this.#connect();
    let transaction: IDBTransaction | undefined;
    try {
      transaction = begin(await connection, mode);
    } catch (error) {
      if (this.#isClosed || !isConnectionLoss(error)) throw error;
      this.#disconnect(connection);
      connection = this.#connect();
    }
    try {
      transaction ??= begin(await connection, mode);
      return await complete(transaction, operation);
    } catch (error) {
      if (isConnectionLoss(error)) this.#disconnect(connection);
      throw error;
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

function begin(database: IDBDatabase, mode: IDBTransactionMode): IDBTransaction {
  return database.transaction([ENTRIES, VALUES, REMOVALS], mode);
}

/** Resolves once the transaction is committed, so a finished write is really stored. */
async function complete<R>(
  transaction: IDBTransaction,
  operation: (stores: Stores) => Promise<R>,
): Promise<R> {
  const committed = commit(transaction);
  // If the operation throws, its error is reported and not the one of the aborted transaction.
  committed.catch(() => {});
  try {
    const result = await operation({
      entries: transaction.objectStore(ENTRIES),
      values: transaction.objectStore(VALUES),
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
    database.createObjectStore(VALUES);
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
  return deleteAll(removals.index(BY_TIME).openKeyCursor(old), [removals]);
}

async function isRecordOutdated(
  { entries, removals }: Stores,
  { key, startedAt }: StoredRecord,
  now: number,
): Promise<boolean> {
  const [stored, removed, cleared] = await Promise.all([
    done<EntryDetails | undefined>(entries.get(key)),
    done<Removal | undefined>(removals.get(removalId(key))),
    done<Removal | undefined>(removals.get(removalId())),
  ]);
  const removedAt = [removed?.removedAt, cleared?.removedAt];
  return isOutdated(startedAt, { writtenAt: stored?.startedAt, removedAt }, now);
}

async function pruneEntries(
  { entries, values }: Stores,
  { now, maxEntries }: Limits,
): Promise<void> {
  const expired = entries.index(BY_EXPIRY).openKeyCursor(IDBKeyRange.upperBound(now));
  await deleteAll(expired, [entries, values]);
  const excess = (await done(entries.count())) - maxEntries;
  if (excess <= 0) return;
  await deleteAll(entries.index(BY_USE).openKeyCursor(), [entries, values], excess);
}

function deleteAll(
  cursorRequest: IDBRequest<IDBCursor | null>,
  stores: IDBObjectStore[],
  limit = Infinity,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let deleted = 0;
    cursorRequest.onerror = () => reject(cursorRequest.error);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || deleted >= limit) return resolve();
      for (const store of stores) store.delete(cursor.primaryKey);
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
