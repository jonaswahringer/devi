import { describe, test } from "bun:test";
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
