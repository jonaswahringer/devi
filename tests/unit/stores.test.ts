import { describe, expect, test } from "bun:test";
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
