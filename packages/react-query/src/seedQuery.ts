import type { Devi } from "@devi/core";
import { toDeviError } from "@devi/core/internal";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Put the cached value into the query cache, unless the query already has data.
 *
 * It counts as real data with its true age, not as placeholder data. That way `staleTime`
 * also holds after a reload, and the value stays on screen if the network request fails.
 */
export async function seedQuery(
  queryClient: QueryClient,
  devi: Devi,
  queryKey: QueryKey,
  cacheKey: string,
): Promise<void> {
  if (hasData(queryClient, queryKey)) return;
  try {
    const entry = await devi.get(cacheKey);
    if (!entry || hasData(queryClient, queryKey)) return;
    queryClient.setQueryData(queryKey, entry.value, { updatedAt: entry.updatedAt });
  } catch (error) {
    // Without a cache the query simply starts empty.
    devi.reportCacheError(toDeviError(error));
  }
}

export function hasData(queryClient: QueryClient, queryKey: QueryKey): boolean {
  return queryClient.getQueryData(queryKey) !== undefined;
}
