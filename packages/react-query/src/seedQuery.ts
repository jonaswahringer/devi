import type { Devi, Schema } from "@devi-cache/core";
import { getMatching, toDeviError } from "@devi-cache/core/internal";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Put the cached value into the query cache, unless the query already has data.
 *
 * It counts as real data with its true age, not as placeholder data. That way `staleTime`
 * also holds after a reload, and the value stays on screen if the network request fails.
 *
 * Once `signal` is aborted, nothing changes any more: the component is gone, maybe after a sign out.
 */
export async function seedQuery(
  queryClient: QueryClient,
  devi: Devi,
  queryKey: QueryKey,
  cacheKey: string,
  schema: Schema | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (hasData(queryClient, queryKey)) return;
  try {
    const entry = await getMatching(devi, cacheKey, schema);
    if (!entry || signal.aborted || hasData(queryClient, queryKey)) return;
    queryClient.setQueryData(queryKey, entry.value, { updatedAt: entry.updatedAt });
  } catch (error) {
    // Without a cache the query simply starts empty.
    devi.reportCacheError(toDeviError(error));
  }
}

export function hasData(queryClient: QueryClient, queryKey: QueryKey): boolean {
  return queryClient.getQueryData(queryKey) !== undefined;
}
