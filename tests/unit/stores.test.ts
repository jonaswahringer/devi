import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GroupedWrites } from "@devi-cache/core/internal";
import { MemoryStore } from "../support/memoryStore.ts";
import { SqliteStore } from "../../packages/mobile/dist/sqliteStore.js";
import { openSqliteDatabase } from "../support/sqliteDatabase.ts";
import { storeContract } from "../support/storeContract.ts";

const platforms = {
  "memory (tests)": async () => new MemoryStore(),
  "SQLite (mobile)": () => SqliteStore.open(openSqliteDatabase(":memory:")),
};

for (const [platform, openStore] of Object.entries(platforms)) {
  describe(platform, () => {
    for (const [name, check] of Object.entries(storeContract)) {
      test(name, async () => check(await openStore()));
    }
  });
}

describe("grouped writes", () => {
  test("one alone is stored at once, the next ones together", async () => {
    const groups: number[][] = [];
    const writes = new GroupedWrites<number>(async (group) => {
      groups.push(group);
      await Bun.sleep(1);
    });
    await Promise.all(Array.from({ length: 151 }, (_, i) => writes.add(i)));
    expect(groups.map((group) => group.length)).toEqual([1, 100, 50]);
    expect(groups.flat()).toEqual(Array.from({ length: 151 }, (_, i) => i));
  });

  test("a failure reaches its own group only", async () => {
    const writes = new GroupedWrites<string>(async (group) => {
      await Bun.sleep(1);
      if (group.includes("bad")) throw new Error("bad");
    });
    const first = writes.add("first");
    const group = [writes.add("bad"), writes.add("with it")];
    const outcomes = await Promise.allSettled([first, ...group]);
    expect(outcomes.map(({ status }) => status)).toEqual(["fulfilled", "rejected", "rejected"]);
    await writes.add("later");
  });
});

describe("SQLite", () => {
  const entry = (key: string, data: string, usedAt = 1) => ({
    ...{ key, data, usedAt, etag: null, updatedAt: 1, startedAt: 1, version: 1, size: 1 },
    expiresAt: key === "short" ? 10 : null,
  });

  test("no value stays behind without its entry", async () => {
    const database = openSqliteDatabase(":memory:");
    const store = await SqliteStore.open(database);
    const values = async () =>
      (await database.getAllAsync<{ key: string }>("SELECT key FROM devi_values ORDER BY key", []))
        .map(({ key }) => JSON.parse(key));
    for (const [i, key] of ["a", "b", "c", "short"].entries()) {
      await store.write(entry(key, key, i), { now: 1, maxEntries: 10, maxSize: 1_000_000 });
    }
    await store.remove("b", 5, 5);
    expect(await values()).toEqual(["a", "c", "short"]);
    await store.cleanUp({ now: 10, maxEntries: 1, maxSize: 1_000_000 }, 1);
    expect(await values()).toEqual(["c"]);
    await store.clear(10, 10);
    expect(await values()).toEqual([]);
  });

  test("two connections can write to the same file at once", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "devi-sqlite-"));
    try {
      const file = path.join(folder, "devi.db");
      const stores = await Promise.all([1, 2].map(() => SqliteStore.open(openSqliteDatabase(file))));
      const limits = { now: 1, maxEntries: 100, maxSize: 1_000_000 };
      await Promise.all(
        stores.flatMap((store, i) =>
          Array.from({ length: 10 }, async (_, n) => {
            const key = `${i}-${n}`;
            await store.write(entry(key, key), limits);
            await store.markUsed(key, 2);
          }),
        ),
      );
      expect(await stores[0]!.keys(1, 1)).toHaveLength(20);
      await Promise.all(stores.map((store) => store.close()));
    } finally {
      await rm(folder, { recursive: true });
    }
  });

  test("closes the database if it can't be set up", async () => {
    const database = openSqliteDatabase(":memory:");
    let isClosed = false;
    database.execAsync = async () => Promise.reject(new Error("file is not a database"));
    database.closeAsync = async () => void (isClosed = true);
    await expect(SqliteStore.open(database)).rejects.toThrow("not a database");
    expect(isClosed).toBe(true);
  });

  for (const [name, removal] of [
    ["remove", (store: SqliteStore) => store.remove("a", 5, 5)],
    ["clear", (store: SqliteStore) => store.clear(5, 5)],
    ["clean-up", (store: SqliteStore) => store.cleanUp({ now: 5, maxEntries: 0, maxSize: 0 }, 2)],
  ] as const) {
    test(`a ${name} that fails halfway changes nothing`, async () => {
      const database = openSqliteDatabase(":memory:");
      const store = await SqliteStore.open(database);
      const limits = { now: 5, maxEntries: 10, maxSize: 1_000_000 };
      await store.write(entry("a", "old"), limits);
      const { runAsync } = database;
      let statements = 0;
      database.runAsync = async (sql, params) => {
        statements += 1;
        if (statements === 3) throw new Error("disk I/O error");
        return runAsync(sql, params);
      };
      await expect(removal(store)).rejects.toThrow("disk");
      database.runAsync = runAsync;
      expect((await store.read("a"))?.data).toBe("old");
      // Neither is the removal remembered, which would keep out this value.
      await store.write({ ...entry("a", "new"), startedAt: 4 }, limits, true);
      expect((await store.read("a"))?.data).toBe("new");
    });
  }

  test("a write that fails halfway leaves the old entry in place", async () => {
    const database = openSqliteDatabase(":memory:");
    const store = await SqliteStore.open(database);
    const limits = { now: 1, maxEntries: 10, maxSize: 1_000_000 };
    await store.write(entry("a", "old"), limits);
    const { runAsync } = database;
    database.runAsync = async (sql, params) => {
      if (sql.includes("INTO devi_values")) throw new Error("database or disk is full");
      return runAsync(sql, params);
    };
    await expect(store.write(entry("a", "new"), limits)).rejects.toThrow("full");
    database.runAsync = runAsync;
    expect((await store.read("a"))?.data).toBe("old");
    await store.write(entry("a", "newer"), limits);
    expect((await store.read("a"))?.data).toBe("newer");
  });
});
