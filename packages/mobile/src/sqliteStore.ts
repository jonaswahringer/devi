import type { Limits, Renewal, Store, StoredRecord } from "@devi/core/internal";

/** The part of an `expo-sqlite` database that devi needs. */
export interface SqliteDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: SqliteValue[]): Promise<{ changes: number }>;
  getFirstAsync<Row>(sql: string, params: SqliteValue[]): Promise<Row | null>;
  getAllAsync<Row>(sql: string, params: SqliteValue[]): Promise<Row[]>;
  closeAsync(): Promise<void>;
}

type SqliteValue = string | number | null | Uint8Array;

// `data` has no declared type, so SQLite keeps text as text and bytes as bytes.
const SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS devi_entries (
    key       TEXT PRIMARY KEY NOT NULL,
    data      NOT NULL,
    etag      TEXT,
    updatedAt INTEGER NOT NULL,
    expiresAt INTEGER,
    usedAt    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS devi_entries_by_expiry ON devi_entries (expiresAt);
  CREATE INDEX IF NOT EXISTS devi_entries_by_use ON devi_entries (usedAt);
`;

/** One table in a SQLite database. */
export class SqliteStore implements Store {
  readonly #database: SqliteDatabase;
  #lastOperation: Promise<unknown> = Promise.resolve();

  private constructor(database: SqliteDatabase) {
    this.#database = database;
  }

  static async open(database: SqliteDatabase): Promise<SqliteStore> {
    await database.execAsync(SCHEMA);
    return new SqliteStore(database);
  }

  read(key: string): Promise<StoredRecord | undefined> {
    return this.#enqueue(async () => {
      const record = await this.#database.getFirstAsync<StoredRecord>(
        "SELECT key, data, etag, updatedAt, expiresAt, usedAt FROM devi_entries WHERE key = ?",
        [key],
      );
      return record ?? undefined;
    });
  }

  write(record: StoredRecord, limits: Limits): Promise<void> {
    return this.#enqueue(async () => {
      const { key, data, etag, updatedAt, expiresAt, usedAt } = record;
      await this.#database.runAsync(
        `INSERT OR REPLACE INTO devi_entries (key, data, etag, updatedAt, expiresAt, usedAt)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [key, data, etag, updatedAt, expiresAt, usedAt],
      );
      await this.#prune(limits);
    });
  }

  renew(key: string, { now, expiresAt, etag }: Renewal): Promise<boolean> {
    return this.#enqueue(async () => {
      const { changes } = await this.#database.runAsync(
        `UPDATE devi_entries SET updatedAt = ?, expiresAt = ?, usedAt = ?
         WHERE key = ? AND (expiresAt IS NULL OR expiresAt > ?) AND (? IS NULL OR etag = ?)`,
        [now, expiresAt, now, key, now, etag ?? null, etag ?? null],
      );
      return changes > 0;
    });
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#execute("UPDATE devi_entries SET usedAt = ? WHERE key = ?", [now, key]);
  }

  remove(key: string): Promise<void> {
    return this.#execute("DELETE FROM devi_entries WHERE key = ?", [key]);
  }

  prune(limits: Limits): Promise<void> {
    return this.#enqueue(() => this.#prune(limits));
  }

  clear(): Promise<void> {
    return this.#execute("DELETE FROM devi_entries", []);
  }

  keys(now: number): Promise<string[]> {
    return this.#enqueue(async () => {
      const rows = await this.#database.getAllAsync<{ key: string }>(
        "SELECT key FROM devi_entries WHERE expiresAt IS NULL OR expiresAt > ?",
        [now],
      );
      return rows.map((row) => row.key);
    });
  }

  close(): Promise<void> {
    return this.#enqueue(() => this.#database.closeAsync());
  }

  // Two statements without a transaction: each one leaves a valid cache behind,
  // and expo-sqlite transactions would also catch statements of other callers.
  async #prune({ now, maxEntries }: Limits): Promise<void> {
    await this.#database.runAsync("DELETE FROM devi_entries WHERE expiresAt <= ?", [now]);
    await this.#database.runAsync(
      `DELETE FROM devi_entries WHERE key IN (
         SELECT key FROM devi_entries ORDER BY usedAt DESC LIMIT -1 OFFSET ?
       )`,
      [maxEntries],
    );
  }

  async #execute(sql: string, params: SqliteValue[]): Promise<void> {
    await this.#enqueue(() => this.#database.runAsync(sql, params));
  }

  /** An async statement has several steps; the queue keeps overlapping calls in order. */
  #enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const result = this.#lastOperation.then(operation);
    this.#lastOperation = result.catch(() => {});
    return result;
  }
}
