/** The real `expo-sqlite` offers what `@devi-cache/mobile` declares for itself. */
import { openDatabaseAsync } from "expo-sqlite";
import type { SqliteDatabase } from "./node_modules/@devi-cache/mobile/dist/sqliteStore.js";

type OpenOptions = NonNullable<Parameters<typeof openDatabaseAsync>[1]>;

export const useNewConnection: OpenOptions["useNewConnection"] = true;
export const directory: Parameters<typeof openDatabaseAsync>[2] = "/cache";
export const database: Promise<SqliteDatabase> = openDatabaseAsync("a.db", {}, "/cache");
