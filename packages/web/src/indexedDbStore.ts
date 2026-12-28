import type { Limits, Renewal, Store, StoredRecord } from "@devi-cache/core/internal";
import {
  GroupedWrites,
  isExpired,
  isLater,
  isOutdated,
  REMOVAL_LIFETIME_MS,
  removalId,
} from "@devi-cache/core/internal";
import { EntryTable } from "./entryTable.ts";
import { done, forEach } from "./idbRequest.ts";

/** Raise it when the layout changes. Versions below 4 only existed during development. */
const SCHEMA_VERSION = 4;
const REMOVALS = "removals";
const BY_TIME = "byTime";

interface Write {
  record: StoredRecord;
  limits: Limits;
  onlyIfCurrent: boolean;
}

/** What an operation works with, within one transaction. */
interface Tables {
  entries: EntryTable;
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
    return this.#run("readonly", async ({ entries }) => {
      const [details, data] = await Promise.all([entries.details(key), entries.value(key)]);
      return details && { ...details, data };
    });
  }

  write(record: StoredRecord, limits: Limits, onlyIfCurrent = false): Promise<void> {
    return this.#writes.add({ record, limits, onlyIfCurrent });
  }

  renew(key: string, renewal: Renewal): Promise<boolean> {
    const { now, expiresAt, usedAt, version, startedAt, etag } = renewal;
    return this.#run("readwrite", async ({ entries }) => {
      const entry = await entries.details(key);
      if (!entry || entry.version !== version || isExpired(entry, startedAt)) return false;
      if (isOutdated(startedAt, { writtenAt: entry.startedAt, removedAt: [] }, now)) return false;
      if (etag !== undefined && entry.etag !== etag) return false;
      entries.update({ ...entry, expiresAt, updatedAt: now, usedAt, startedAt });
      return true;
    });
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#run("readwrite", async ({ entries }) => {
      const entry = await entries.details(key);
      if (entry) entries.update({ ...entry, usedAt: now });
    });
  }

  remove(key: string, removedAt: number, now: number): Promise<void> {
    return this.#run("readwrite", async ({ entries, removals }) => {
      const entry = await entries.details(key);
      if (!isLater(entry?.startedAt, removedAt, now)) entries.delete(key);
      await remember(removals, { id: removalId(key), removedAt }, now);
    });
  }

  cleanUp(limits: Limits, version: number): Promise<void> {
    return this.#run("readwrite", async ({ entries, removals }) => {
      await forgetRemovals(removals, limits.now);
      await entries.deleteOtherVersions(version);
      await entries.enforceLimits(limits);
    });
  }

  clear(removedAt: number, now: number): Promise<void> {
    return this.#run("readwrite", async ({ entries, removals }) => {
      await entries.clear(({ startedAt }) => isLater(startedAt, removedAt, now));
      // Single removals stay: another tab may have made one after this call.
      await remember(removals, { id: removalId(), removedAt }, now);
    });
  }

  keys(now: number, version: number): Promise<string[]> {
    return this.#run("readonly", ({ entries }) => entries.keys(now, version));
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    const database = await this.#database;
    this.#database = undefined;
    database?.close();
  }

  #storeWrites(writes: Write[]): Promise<void> {
    return this.#transact("readwrite", async (tables) => {
      for (const { record, limits, onlyIfCurrent } of writes) {
        if (onlyIfCurrent && (await isRecordOutdated(tables, record, limits.now))) continue;
        tables.entries.put(record);
      }
      await tables.entries.enforceLimits(writes.at(-1)!.limits);
    });
  }

  #run<R>(mode: IDBTransactionMode, operation: (tables: Tables) => Promise<R>): Promise<R> {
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
    operation: (tables: Tables) => Promise<R>,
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
  return database.transaction([...EntryTable.objectStores, REMOVALS], mode);
}

/** Resolves once the transaction is committed, so a finished write is really stored. */
async function complete<R>(
  transaction: IDBTransaction,
  operation: (tables: Tables) => Promise<R>,
): Promise<R> {
  const committed = commit(transaction);
  // If the operation throws, its error is reported and not the one of the aborted transaction.
  committed.catch(() => {});
  try {
    const entries = new EntryTable(transaction);
    const result = await operation({ entries, removals: transaction.objectStore(REMOVALS) });
    await entries.saveSize();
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
    EntryTable.create(database);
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

async function remember(removals: IDBObjectStore, removal: Removal, now: number): Promise<void> {
  const known = await done<Removal | undefined>(removals.get(removal.id));
  if (!isLater(known?.removedAt, removal.removedAt, now)) removals.put(removal);
  await forgetRemovals(removals, now);
}

function forgetRemovals(removals: IDBObjectStore, now: number): Promise<void> {
  const old = IDBKeyRange.upperBound(now - REMOVAL_LIFETIME_MS);
  return forEach(removals.index(BY_TIME).openKeyCursor(old), ({ primaryKey }) => {
    removals.delete(primaryKey);
  });
}

async function isRecordOutdated(
  { entries, removals }: Tables,
  { key, startedAt }: StoredRecord,
  now: number,
): Promise<boolean> {
  const [stored, removed, cleared] = await Promise.all([
    entries.details(key),
    done<Removal | undefined>(removals.get(removalId(key))),
    done<Removal | undefined>(removals.get(removalId())),
  ]);
  const removedAt = [removed?.removedAt, cleared?.removedAt];
  return isOutdated(startedAt, { writtenAt: stored?.startedAt, removedAt }, now);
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
