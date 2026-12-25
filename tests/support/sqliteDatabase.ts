import { Database } from "bun:sqlite";
import type { SqliteDatabase } from "../../packages/mobile/src/sqliteStore.ts";

/** Real SQLite behind the async interface of `expo-sqlite`, which only runs on a device. */
export function openSqliteDatabase(file: string): SqliteDatabase {
  const database = new Database(file, { create: true });
  const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve));
  return {
    async execAsync(sql) {
      await nextTurn();
      database.exec(sql);
    },
    async runAsync(sql, params) {
      await nextTurn();
      return { changes: database.query(sql).run(...params).changes };
    },
    async getFirstAsync<Row>(sql: string, params: never[]) {
      await nextTurn();
      return database.query(sql).get(...params) as Row | null;
    },
    async getAllAsync<Row>(sql: string, params: never[]) {
      await nextTurn();
      return database.query(sql).all(...params) as Row[];
    },
    async closeAsync() {
      await nextTurn();
      database.close();
    },
  };
}
