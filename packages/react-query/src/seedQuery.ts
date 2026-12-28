import type { Devi, Schema } from "@devi-cache/core";
import { getMatching, toDeviError } from "@devi-cache/core/internal";
import type { Query, QueryCache } from "@tanstack/react-query";

/**
 * Put the cached value into a query, unless the query already has data.
 *
 * It counts as real data with its true age, not as placeholder data. That way the value stays on
 * screen if the network request fails.
 *
 * Reading takes a moment, and the app can go on meanwhile. The value is dropped if the query was
 * reset or removed, maybe because of a sign out, or if `signal` was aborted because the component
 * is gone.
 */
export async function seedQuery(
  queryCache: QueryCache,
  queryHash: string,
  devi: Devi,
  schema: Schema | undefined,
  signal: AbortSignal,
): Promise<void> {
  const query = queryCache.get(queryHash);
  if (!query || hasData(query)) return;
  const discarded = watchDiscard(queryCache, query);
  try {
    const entry = await getMatching(devi, queryHash, schema);
    if (!entry || signal.aborted || discarded.isDiscarded || hasData(query)) return;
    // React Query takes a value from the future for a fresh one, and would not ask the server.
    const updatedAt = Math.min(entry.updatedAt, Date.now());
    query.setData(entry.value, { updatedAt, manual: true });
  } catch (error) {
    // Without a cache the query simply starts empty.
    devi.reportCacheError(toDeviError(error));
  } finally {
    discarded.stop();
  }
}

export function hasData(query: Query | undefined): boolean {
  return query?.state.data !== undefined;
}

/** Notices when the app resets or removes the query. */
function watchDiscard(queryCache: QueryCache, query: Query) {
  const watch = {
    isDiscarded: false,
    stop: queryCache.subscribe((event) => {
      if (event.query !== query) return;
      const isReset = event.type === "updated" && event.action.type === "setState";
      if (isReset || event.type === "removed") watch.isDiscarded = true;
    }),
  };
  return watch;
}
