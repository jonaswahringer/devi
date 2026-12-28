import {
  GroupedWrites,
  latestPlausible,
  type Limits,
  REMOVAL_LIFETIME_MS,
  removalId,
  type Renewal,
  type Store,
  type StoredRecord,
} from "@devi-cache/core/internal";

/** The part of an `expo-sqlite` database that devi needs. */
export interface SqliteDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: SqliteValue[]): Promise<{ changes: number }>;
  getFirstAsync<Row>(sql: string, params: SqliteValue[]): Promise<Row | null>;
  getAllAsync<Row>(sql: string, params: SqliteValue[]): Promise<Row[]>;
  closeAsync(): Promise<void>;
}

type SqliteValue = string | number | null | Uint8Array;

// SQLite rewrites whole rows. Values have a table of their own, so renewing an entry does not rewrite
// a large value. `data` has no declared type, so text stays text and bytes stay bytes.
const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 0;
  CREATE TABLE IF NOT EXISTS devi_entries (
    key       TEXT PRIMARY KEY NOT NULL,
    etag      TEXT,
    updatedAt INTEGER NOT NULL,
    expiresAt INTEGER,
    usedAt    INTEGER NOT NULL,
    startedAt REAL NOT NULL,
    version   INTEGER NOT NULL,
    size      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS devi_entries_by_expiry ON devi_entries (expiresAt);
  CREATE INDEX IF NOT EXISTS devi_entries_by_use ON devi_entries (usedAt, size);
  CREATE TABLE IF NOT EXISTS devi_values (
    key  TEXT PRIMARY KEY NOT NULL,
    data NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS devi_entry_deleted AFTER DELETE ON devi_entries BEGIN
    DELETE FROM devi_values WHERE key = OLD.key;
  END;
  CREATE TABLE IF NOT EXISTS devi_removals (
    id        TEXT PRIMARY KEY NOT NULL,
    removedAt REAL NOT NULL
  );
`;

// Older versions of `expo-sqlite` on iOS cut text off at a NUL character, which JSON escapes,
// and can't store empty bytes, so a number stands for them.
const toKeyColumn = (key: string): string => JSON.stringify(key);
const fromKeyColumn = (column: string): string => JSON.parse(column);
const EMPTY_BYTES = 0;

/** A call waits about a second for another connection to the same file, such as a second devi instance. */
const LOCK_TRIES = 100;
const LOCK_RETRY_MS = 10;

interface Write {
  record: StoredRecord;
  limits: Limits;
  onlyIfCurrent: boolean;
}

/** Tables in a SQLite database. The connection must not be used for anything else. */
export class SqliteStore implements Store {
  readonly #database: SqliteDatabase;
  readonly #writes = new GroupedWrites<Write>((writes) => this.#storeWrites(writes));
  #lastOperation: Promise<unknown> = Promise.resolve();

  private constructor(database: SqliteDatabase) {
    this.#database = database;
  }

  static async open(database: SqliteDatabase): Promise<SqliteStore> {
    try {
      await whenUnlocked(() => database.execAsync(SCHEMA));
    } catch (error) {
      await database.closeAsync().catch(() => {});
      throw error;
    }
    return new SqliteStore(database);
  }

  read(key: string): Promise<StoredRecord | undefined> {
    return this.#run(async () => {
      const record = await this.#database.getFirstAsync<Omit<StoredRecord, "key">>(
        `SELECT data, etag, updatedAt, expiresAt, usedAt, startedAt, version, size
         FROM devi_entries JOIN devi_values USING (key) WHERE key = ?`,
        [toKeyColumn(key)],
      );
      if (!record) return undefined;
      const data = typeof record.data === "number" ? new Uint8Array() : record.data;
      return { ...record, key, data };
    });
  }

  write(record: StoredRecord, limits: Limits, onlyIfCurrent = false): Promise<void> {
    return this.#writes.add({ record, limits, onlyIfCurrent });
  }

  renew(key: string, renewal: Renewal): Promise<boolean> {
    const { now, expiresAt, usedAt, version, startedAt, etag = null } = renewal;
    return this.#run(async () => {
      const changes = await this.#change(
        `UPDATE devi_entries SET updatedAt = ?, expiresAt = ?, usedAt = ?, startedAt = ?
         WHERE key = ? AND version = ? AND (expiresAt IS NULL OR expiresAt > ?)
           AND NOT (startedAt > ? AND startedAt <= ?) AND (? IS NULL OR etag = ?)`,
        [
          ...[now, expiresAt, usedAt, startedAt, toKeyColumn(key), version, startedAt],
          ...[startedAt, latestPlausible(now), etag, etag],
        ],
      );
      return changes > 0;
    });
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#run(async () => {
      await this.#change("UPDATE devi_entries SET usedAt = ? WHERE key = ?", [
        now,
        toKeyColumn(key),
      ]);
    });
  }

  remove(key: string, removedAt: number, now: number): Promise<void> {
    return this.#runAtomically(async () => {
      await this.#remember(removalId(toKeyColumn(key)), removedAt, now);
      await this.#database.runAsync(
        "DELETE FROM devi_entries WHERE key = ? AND NOT (startedAt > ? AND startedAt <= ?)",
        [toKeyColumn(key), removedAt, latestPlausible(now)],
      );
    });
  }

  cleanUp(limits: Limits, version: number): Promise<void> {
    return this.#runAtomically(async () => {
      await this.#database.runAsync("DELETE FROM devi_entries WHERE version != ?", [version]);
      await this.#forgetRemovals(limits.now);
      await this.#enforceLimits(limits);
    });
  }

  clear(removedAt: number, now: number): Promise<void> {
    return this.#runAtomically(async () => {
      await this.#remember(removalId(), removedAt, now);
      await this.#database.runAsync(
        "DELETE FROM devi_entries WHERE NOT (startedAt > ? AND startedAt <= ?)",
        [removedAt, latestPlausible(now)],
      );
    });
  }

  keys(now: number, version: number): Promise<string[]> {
    return this.#run(async () => {
      const rows = await this.#database.getAllAsync<{ key: string }>(
        "SELECT key FROM devi_entries WHERE version = ? AND (expiresAt IS NULL OR expiresAt > ?)",
        [version, now],
      );
      return rows.map((row) => fromKeyColumn(row.key));
    });
  }

  close(): Promise<void> {
    return this.#run(() => this.#database.closeAsync());
  }

  #storeWrites(writes: Write[]): Promise<void> {
    return this.#enqueue(() =>
      this.#transact(async () => {
        for (const write of writes) await this.#storeWrite(write);
        await this.#enforceLimits(writes.at(-1)!.limits);
      }),
    );
  }

  async #storeWrite({ record, limits, onlyIfCurrent }: Write): Promise<void> {
    const { data, etag, updatedAt, expiresAt, usedAt, startedAt, version, size } = record;
    const key = toKeyColumn(record.key);
    const unlessChangedAfter = onlyIfCurrent ? startedAt : Number.MAX_SAFE_INTEGER;
    const latest = latestPlausible(limits.now);
    const { changes } = await this.#database.runAsync(
      `INSERT OR REPLACE INTO devi_entries
         (key, etag, updatedAt, expiresAt, usedAt, startedAt, version, size)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM devi_entries WHERE key = ? AND startedAt > ? AND startedAt <= ?
       ) AND NOT EXISTS (
         SELECT 1 FROM devi_removals WHERE id IN (?, ?) AND removedAt >= ? AND removedAt <= ?
       )`,
      [
        ...[key, etag, updatedAt, expiresAt, usedAt, startedAt, version, size],
        ...[key, unlessChangedAfter, latest],
        ...[removalId(key), removalId(), unlessChangedAfter, latest],
      ],
    );
    if (changes === 0) return;
    await this.#database.runAsync("INSERT OR REPLACE INTO devi_values (key, data) VALUES (?, ?)", [
      key,
      data.length === 0 && typeof data !== "string" ? EMPTY_BYTES : data,
    ]);
  }

  async #enforceLimits({ now, maxEntries, maxSize }: Limits): Promise<void> {
    await this.#database.runAsync("DELETE FROM devi_entries WHERE expiresAt <= ?", [now]);
    const total = await this.#database.getFirstAsync<{ count: number; size: number }>(
      "SELECT COUNT(*) AS count, TOTAL(size) AS size FROM devi_entries",
      [],
    );
    if (!total || (total.count <= maxEntries && total.size <= maxSize)) return;
    await this.#database.runAsync(
      `DELETE FROM devi_entries WHERE key IN (
         SELECT key FROM (
           SELECT key, ROW_NUMBER() OVER latestFirst AS count, SUM(size) OVER latestFirst AS size
           FROM devi_entries
           WINDOW latestFirst AS (ORDER BY usedAt DESC, key ROWS UNBOUNDED PRECEDING)
         ) WHERE count > ? OR size > ?
       )`,
      [maxEntries, maxSize],
    );
  }

  async #remember(id: string, removedAt: number, now: number): Promise<void> {
    await this.#forgetRemovals(now);
    await this.#database.runAsync(
      `INSERT INTO devi_removals (id, removedAt) VALUES (?, ?)
       ON CONFLICT (id) DO UPDATE SET removedAt = excluded.removedAt
       WHERE NOT (removedAt > excluded.removedAt AND removedAt <= ?)`,
      [id, removedAt, latestPlausible(now)],
    );
  }

  async #forgetRemovals(now: number): Promise<void> {
    await this.#database.runAsync("DELETE FROM devi_removals WHERE removedAt <= ?", [
      now - REMOVAL_LIFETIME_MS,
    ]);
  }

  /** One statement outside of a transaction. Returns how many rows it changed. */
  async #change(sql: string, params: SqliteValue[]): Promise<number> {
    const { changes } = await whenUnlocked(() => this.#database.runAsync(sql, params));
    return changes;
  }

  #run<R>(operation: () => Promise<R>): Promise<R> {
    this.#writes.flush();
    return this.#enqueue(operation);
  }

  #runAtomically(operation: () => Promise<void>): Promise<void> {
    return this.#run(() => this.#transact(operation));
  }

  /** All or nothing. Other connections are locked out, so none can change anything in between. */
  async #transact(operation: () => Promise<void>): Promise<void> {
    await whenUnlocked(() => this.#database.execAsync("BEGIN IMMEDIATE"));
    try {
      await operation();
      await this.#database.execAsync("COMMIT");
    } catch (error) {
      // Some errors, such as a full disk, already ended the transaction.
      await this.#database.execAsync("ROLLBACK").catch(() => {});
      throw error;
    }
  }

  /** An async statement has several steps; the queue keeps overlapping calls in order. */
  #enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const result = this.#lastOperation.then(operation);
    this.#lastOperation = result.catch(() => {});
    return result;
  }
}

/**
 * Runs a statement again while another connection is writing.
 *
 * SQLite could wait on its own with `busy_timeout`. But on iOS, `expo-sqlite` runs the calls of all
 * connections one after the other, so the other connection could not finish meanwhile.
 */
async function whenUnlocked<R>(statement: () => Promise<R>): Promise<R> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await statement();
    } catch (error) {
      const isLocked = /database is locked/i.test((error as Error).message);
      if (!isLocked || tries === LOCK_TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
}
