import { describe, test } from "bun:test";
import { MemoryStore } from "../../packages/core/dist/memoryStore.js";
import { SqliteStore } from "../../packages/mobile/dist/sqliteStore.js";
import { openSqliteDatabase } from "../support/sqliteDatabase.ts";
import { storeContract } from "../support/storeContract.ts";

const platforms = {
  "memory (session entries)": async () => new MemoryStore(),
  "SQLite (mobile)": () => SqliteStore.open(openSqliteDatabase(":memory:")),
};

for (const [platform, openStore] of Object.entries(platforms)) {
  describe(platform, () => {
    for (const [name, check] of Object.entries(storeContract)) {
      test(name, async () => check(await openStore()));
    }
  });
}
