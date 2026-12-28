/**
 * For the other devi packages only. Not part of the public API:
 * anything in here can change in any release.
 */
export { createCache } from "./cache.ts";
export type { CacheConfig } from "./cache.ts";
export { DeviError, StoreLostError, toDeviError } from "./errors.ts";
export { GroupedWrites } from "./groupedWrites.ts";
export { getMatching } from "./schema.ts";
export { isExpired, isLater, isOutdated, REMOVAL_LIFETIME_MS, removalId } from "./store.ts";
export type { Limits, Renewal, Store, StoredRecord } from "./store.ts";
export { latestPlausible } from "./timestamp.ts";
export { Watchdog } from "./watchdog.ts";
