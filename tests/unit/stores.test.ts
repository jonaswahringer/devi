import { describe, expect, test } from "bun:test";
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

test("memory frees expired session entries without another call", async () => {
  const store = new MemoryStore();
  const now = Date.now();
  const write = (key: string, expiresAt: number | null) =>
    store.write(
      { key, data: key, etag: null, updatedAt: now, expiresAt, usedAt: now, startedAt: now },
      { now, maxEntries: 10 },
    );
  await write("late", now + 60_000);
  await write("forever", null);
  await write("soon", now + 20);
  await Bun.sleep(1100);
  // `read` returns expired records, too, as long as they are in memory.
  expect(await store.read("soon")).toBeUndefined();
  expect(await store.read("late")).toBeDefined();
  expect(await store.read("forever")).toBeDefined();
});
