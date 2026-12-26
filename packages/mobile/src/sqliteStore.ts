import {
  GroupedWrites,
  latestPlausible,
  type Limits,
  REMOVAL_LIFETIME_MS,
  removalId,
  type Renewal,
  type Store,
  type StoredRecord,
} from "@devi/core/internal";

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
  PRAGMA busy_timeout = 1000;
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
    await database.execAsync(SCHEMA);
    return new SqliteStore(database);
  }

  read(key: string): Promise<StoredRecord | undefined> {
    return this.#run(async () => {
      const record = await this.#database.getFirstAsync<StoredRecord>(
        `SELECT key, data, etag, updatedAt, expiresAt, usedAt, startedAt, version, size
         FROM devi_entries JOIN devi_values USING (key) WHERE key = ?`,
        [key],
      );
      return record ?? undefined;
    });
  }

  write(record: StoredRecord, limits: Limits, onlyIfCurrent = false): Promise<void> {
    return this.#writes.add({ record, limits, onlyIfCurrent });
  }

  renew(key: string, { now, expiresAt, version, etag }: Renewal): Promise<boolean> {
    return this.#run(async () => {
      const { changes } = await this.#database.runAsync(
        `UPDATE devi_entries SET updatedAt = ?, expiresAt = ?, usedAt = ?
         WHERE key = ? AND version = ? AND (expiresAt IS NULL OR expiresAt > ?)
           AND (? IS NULL OR etag = ?)`,
        [now, expiresAt, now, key, version, now, etag ?? null, etag ?? null],
      );
      return changes > 0;
    });
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#execute("UPDATE devi_entries SET usedAt = ? WHERE key = ?", [now, key]);
  }

  remove(key: string, removedAt?: number): Promise<void> {
    return this.#run(async () => {
      if (removedAt !== undefined) await this.#remember(removalId(key), removedAt);
      await this.#database.runAsync("DELETE FROM devi_entries WHERE key = ?", [key]);
    });
  }

  prune(limits: Limits, version: number): Promise<void> {
    return this.#run(async () => {
      await this.#database.runAsync("DELETE FROM devi_entries WHERE version != ?", [version]);
      await this.#forgetRemovals(limits.now);
      await this.#prune(limits);
    });
  }

  clear(removedAt: number): Promise<void> {
    return this.#run(async () => {
      await this.#remember(removalId(), removedAt);
      await this.#database.runAsync("DELETE FROM devi_entries", []);
    });
  }

  keys(now: number, version: number): Promise<string[]> {
    return this.#run(async () => {
      const rows = await this.#database.getAllAsync<{ key: string }>(
        "SELECT key FROM devi_entries WHERE version = ? AND (expiresAt IS NULL OR expiresAt > ?)",
        [version, now],
      );
      return rows.map((row) => row.key);
    });
  }

  close(): Promise<void> {
    return this.#run(() => this.#database.closeAsync());
  }

  #storeWrites(writes: Write[]): Promise<void> {
    return this.#enqueue(async () => {
      // Locks out other connections, so none can change an entry between check and write.
      await this.#database.execAsync("BEGIN IMMEDIATE");
      try {
        for (const write of writes) await this.#storeWrite(write);
        await this.#prune(writes.at(-1)!.limits);
        await this.#database.execAsync("COMMIT");
      } catch (error) {
        // Some errors, such as a full disk, already ended the transaction.
        await this.#database.execAsync("ROLLBACK").catch(() => {});
        throw error;
      }
    });
  }

  async #storeWrite({ record, limits, onlyIfCurrent }: Write): Promise<void> {
    const { key, data, etag, updatedAt, expiresAt, usedAt, startedAt, version, size } = record;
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
      data,
    ]);
  }

  async #prune({ now, maxEntries, maxSize }: Limits): Promise<void> {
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

  /** Remembered before the entries go, so no outdated write fits in between. */
  async #remember(id: string, removedAt: number): Promise<void> {
    await this.#forgetRemovals(removedAt);
    await this.#database.runAsync(
      "INSERT OR REPLACE INTO devi_removals (id, removedAt) VALUES (?, ?)",
      [id, removedAt],
    );
  }

  async #forgetRemovals(now: number): Promise<void> {
    await this.#database.runAsync("DELETE FROM devi_removals WHERE removedAt <= ?", [
      now - REMOVAL_LIFETIME_MS,
    ]);
  }

  async #execute(sql: string, params: SqliteValue[]): Promise<void> {
    await this.#run(() => this.#database.runAsync(sql, params));
  }

  #run<R>(operation: () => Promise<R>): Promise<R> {
    this.#writes.flush();
    return this.#enqueue(operation);
  }

  /** An async statement has several steps; the queue keeps overlapping calls in order. */
  #enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const result = this.#lastOperation.then(operation);
    this.#lastOperation = result.catch(() => {});
    return result;
  }
}
