import { describe, expect, test } from "bun:test";
import { GroupedWrites } from "@devi-cache/core/internal";
import { MemoryStore } from "../support/memoryStore.ts";
import { storeContract } from "../support/storeContract.ts";

const platforms = {
  "memory (tests)": async () => new MemoryStore(),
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
