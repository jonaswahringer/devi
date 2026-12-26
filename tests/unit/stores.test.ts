import { describe, expect, test } from "bun:test";
import { GroupedWrites } from "@devi-cache/core/internal";
import { MemoryStore } from "../../packages/core/dist/memoryStore.js";
import { storeContract } from "../support/storeContract.ts";

const platforms = {
  "memory (session entries)": async () => new MemoryStore(),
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

test("memory frees expired session entries without another call", async () => {
  const store = new MemoryStore();
  const now = Date.now();
  const write = (key: string, expiresAt: number | null) =>
    store.write(
      { key, data: key, etag: null, updatedAt: now, expiresAt, usedAt: now, startedAt: now, version: 1, size: 1 },
      { now, maxEntries: 10, maxSize: 1_000_000 },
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
