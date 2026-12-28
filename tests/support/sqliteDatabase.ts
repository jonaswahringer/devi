import { Database } from "bun:sqlite";
import type { SqliteDatabase } from "../../packages/mobile/src/sqliteStore.ts";

type Param = string | number | null | Uint8Array;

/** Older versions of `expo-sqlite` on iOS cut text off at a NUL character, and turn empty bytes into NULL. */
function asOnIos(param: Param): Param {
  if (typeof param === "string") return param.split("\0", 1)[0]!;
  return param instanceof Uint8Array && param.length === 0 ? null : param;
}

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
      return { changes: database.query(sql).run(...params.map(asOnIos)).changes };
    },
    async getFirstAsync<Row>(sql: string, params: Param[]) {
      await nextTurn();
      return database.query(sql).get(...params.map(asOnIos)) as Row | null;
    },
    async getAllAsync<Row>(sql: string, params: Param[]) {
      await nextTurn();
      return database.query(sql).all(...params.map(asOnIos)) as Row[];
    },
    async closeAsync() {
      await nextTurn();
      database.close();
    },
  };
}
