import type { Devi, DeviOptions } from "@devi-cache/core";
import { createCache } from "@devi-cache/core/internal";
import { openWebStore } from "./openWebStore.ts";

/**
 * A devi instance for browsers, stored in IndexedDB.
 *
 * Nothing is opened before the first call, so this is safe at module level
 * and in code that is also rendered on a server.
 */
export function createDevi(options: DeviOptions = {}): Devi {
  const { name = "default", ...policy } = options;
  return createCache({ ...policy, openStore: (signal) => openWebStore(`devi/${name}`, signal) });
}
