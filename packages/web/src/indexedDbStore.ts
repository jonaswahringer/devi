import type { Limits, Renewal, Store, StoredRecord } from "@devi/core/internal";
import { isExpired } from "@devi/core/internal";

const SCHEMA_VERSION = 1;
const ENTRIES = "entries";
const BY_EXPIRY = "byExpiry";
const BY_USE = "byUse";

/** One IndexedDB database with one object store. Works in pages and in workers. */
export class IndexedDbStore implements Store {
  readonly #name: string;
  #database: Promise<IDBDatabase> | undefined;

  private constructor(name: string) {
    this.#name = name;
  }

  static async open(name: string): Promise<IndexedDbStore> {
    const store = new IndexedDbStore(name);
    await store.#connect();
    return store;
  }

  read(key: string): Promise<StoredRecord | undefined> {
    return this.#run("readonly", (entries) => done<StoredRecord | undefined>(entries.get(key)));
  }

  write(record: StoredRecord, limits: Limits): Promise<void> {
    return this.#run("readwrite", async (entries) => {
      entries.put(record);
      await pruneEntries(entries, limits);
    });
  }

  renew(key: string, { now, expiresAt, etag }: Renewal): Promise<boolean> {
    return this.#run("readwrite", async (entries) => {
      const record = await done<StoredRecord | undefined>(entries.get(key));
      if (!record || isExpired(record, now)) return false;
      if (etag !== undefined && record.etag !== etag) return false;
      entries.put({ ...record, expiresAt, updatedAt: now, usedAt: now });
      return true;
    });
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#run("readwrite", async (entries) => {
      const record = await done<StoredRecord | undefined>(entries.get(key));
      if (record) entries.put({ ...record, usedAt: now });
    });
  }

  remove(key: string): Promise<void> {
    return this.#run("readwrite", async (entries) => {
      entries.delete(key);
    });
  }

  prune(limits: Limits): Promise<void> {
    return this.#run("readwrite", (entries) => pruneEntries(entries, limits));
  }

  clear(): Promise<void> {
    return this.#run("readwrite", async (entries) => {
      entries.clear();
    });
  }

  keys(now: number): Promise<string[]> {
    return this.#run("readonly", async (entries) => {
      const [all, expired] = await Promise.all([
        done(entries.getAllKeys()),
        done(entries.index(BY_EXPIRY).getAllKeys(IDBKeyRange.upperBound(now))),
      ]);
      const gone = new Set(expired);
      return all.filter((key) => !gone.has(key)) as string[];
    });
  }

  async close(): Promise<void> {
    const database = await this.#database;
    this.#database = undefined;
    database?.close();
  }

  /** Resolves once the transaction is committed, so a finished write is really stored. */
  async #run<R>(
    mode: IDBTransactionMode,
    operation: (entries: IDBObjectStore) => Promise<R>,
  ): Promise<R> {
    const database = await this.#connect();
    const transaction = database.transaction(ENTRIES, mode);
    const committed = commit(transaction);
    // If the operation throws, its error is reported and not the one of the aborted transaction.
    committed.catch(() => {});
    try {
      const result = await operation(transaction.objectStore(ENTRIES));
      await committed;
      return result;
    } catch (error) {
      abort(transaction);
      // An aborted transaction knows the cause, such as a full disk; its requests only say "aborted".
      throw transaction.error ?? error;
    }
  }

  /** Browsers may close a connection at any time, for example in the background. Then reconnect. */
  #connect(): Promise<IDBDatabase> {
    if (!this.#database) {
      const forget = () => {
        this.#database = undefined;
      };
      this.#database = openDatabase(this.#name, forget);
      this.#database.catch(forget);
    }
    return this.#database;
  }
}

function openDatabase(name: string, onClosed: () => void): Promise<IDBDatabase> {
  const request = indexedDB.open(name, SCHEMA_VERSION);
  request.onupgradeneeded = () => {
    const entries = request.result.createObjectStore(ENTRIES, { keyPath: "key" });
    // Entries without an expiry have `null` here, which IndexedDB leaves out of the index.
    entries.createIndex(BY_EXPIRY, "expiresAt");
    entries.createIndex(BY_USE, "usedAt");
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

async function pruneEntries(entries: IDBObjectStore, { now, maxEntries }: Limits): Promise<void> {
  await deleteAll(entries.index(BY_EXPIRY).openKeyCursor(IDBKeyRange.upperBound(now)), entries);
  const excess = (await done(entries.count())) - maxEntries;
  if (excess > 0) await deleteAll(entries.index(BY_USE).openKeyCursor(), entries, excess);
}

function deleteAll(
  cursorRequest: IDBRequest<IDBCursor | null>,
  entries: IDBObjectStore,
  limit = Infinity,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let deleted = 0;
    cursorRequest.onerror = () => reject(cursorRequest.error);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || deleted >= limit) return resolve();
      entries.delete(cursor.primaryKey);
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
