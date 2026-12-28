import type { Devi, SetOptions } from "./devi.ts";
import { type DeviError, toDeviError } from "./errors.ts";
import { type FetchResult, isNotModified, toFetchResult } from "./fetchResult.ts";
import { notify } from "./problemReporter.ts";
import { timestamp } from "./timestamp.ts";

export interface FetchContext<T> {
  /** The cached value, if there is one. */
  cached: T | undefined;
  /** ETag of the cached value, to send as `If-None-Match`. */
  etag: string | undefined;
  signal: AbortSignal | undefined;
}

export type Fetcher<T> = (context: FetchContext<T>) => Promise<FetchResult<T>>;

export interface RefreshOptions extends Omit<SetOptions, "etag" | "startedAt"> {
  /** Passed to the fetcher. Once aborted, no write to the cache starts. */
  signal?: AbortSignal;
  /**
   * The cache failed, but the refresh goes on without it. Called for every failure of this refresh,
   * instead of the `onCacheError` of the devi instance.
   */
  onCacheError?: (error: DeviError) => void;
}

/**
 * Fetch the current value and store it. Resolves to the value.
 *
 * - A new value replaces the entry.
 * - {@link notModified} keeps the value and restarts its lifetime, also if it expired meanwhile.
 *   If it was cleaned up by then, the value is returned, and the next refresh loads it again.
 * - If the fetcher fails, the entry stays as it is and the error is thrown.
 * - If the entry was removed, or set by a later request, while this one was running,
 *   the value is returned but not stored.
 * - If the cache fails or does not answer in time, the fetched value is returned anyway.
 */
export async function refresh<T>(
  devi: Devi,
  key: string,
  fetcher: Fetcher<T>,
  options: RefreshOptions = {},
): Promise<T> {
  const { signal, ttl, onCacheError } = options;
  const startedAt = timestamp();

  async function ignoringCacheErrors<R>(operation: Promise<R>): Promise<R | undefined> {
    try {
      return await operation;
    } catch (error) {
      if (onCacheError) void notify(onCacheError, toDeviError(error));
      else devi.reportCacheError(toDeviError(error));
      return undefined;
    }
  }

  const entry = await ignoringCacheErrors(devi.get<T>(key));
  const result = toFetchResult(
    await fetcher({ cached: entry?.value, etag: entry?.etag, signal }),
  );

  if (isNotModified(result)) {
    if (!entry) {
      throw new Error(`The server answered "not modified" for "${key}", but nothing is cached.`);
    }
    if (!signal?.aborted) {
      await ignoringCacheErrors(devi.renew(key, { ttl, etag: entry.etag, startedAt }));
    }
    return entry.value;
  }

  if (!signal?.aborted) {
    const { value, etag } = result;
    await ignoringCacheErrors(devi.set(key, value, { ttl, etag, startedAt }));
  }
  return result.value;
}
