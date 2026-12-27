import type { Devi, DeviEntry, SetOptions } from "./devi.ts";
import { type DeviError, toDeviError } from "./errors.ts";
import { type FetchResult, isNotModified, toFetchResult } from "./fetchResult.ts";

export interface FetchContext<T> {
  /** The cached value, if there is one. */
  cached: T | undefined;
  /** ETag of the cached value, to send as `If-None-Match`. */
  etag: string | undefined;
  signal: AbortSignal | undefined;
}

export type Fetcher<T> = (context: FetchContext<T>) => Promise<FetchResult<T>>;

export interface RefreshOptions extends Omit<SetOptions, "etag"> {
  /** Passed to the fetcher. Once aborted, nothing is written to the cache. */
  signal?: AbortSignal;
  /** The cache failed, but the refresh goes on without it. Default: `console.warn`. */
  onCacheError?: (error: DeviError) => void;
}

/**
 * Fetch the current value and store it. Resolves to the value.
 *
 * - A new value replaces the entry.
 * - {@link notModified} keeps the value and restarts its lifetime.
 * - If the fetcher fails, the entry stays as it is and the error is thrown.
 * - If the cache fails, the fetched value is returned anyway.
 */
export async function refresh<T>(
  devi: Devi,
  key: string,
  fetcher: Fetcher<T>,
  options: RefreshOptions = {},
): Promise<T> {
  const { signal, onCacheError = warn, ttl, retention } = options;

  async function ignoringCacheErrors<R>(operation: Promise<R>): Promise<R | undefined> {
    try {
      return await operation;
    } catch (error) {
      onCacheError(toDeviError(error));
      return undefined;
    }
  }

  const entry: DeviEntry<T> | undefined = await ignoringCacheErrors(devi.get<T>(key));
  const result = toFetchResult(
    await fetcher({ cached: entry?.value, etag: entry?.etag, signal }),
  );

  if (isNotModified(result)) {
    if (!entry) {
      throw new Error(`The server answered "not modified" for "${key}", but nothing is cached.`);
    }
    if (!signal?.aborted) {
      await ignoringCacheErrors(devi.renew(key, { ttl, etag: entry.etag }));
    }
    return entry.value;
  }

  if (!signal?.aborted) {
    await ignoringCacheErrors(devi.set(key, result.value, { ttl, retention, etag: result.etag }));
  }
  return result.value;
}

export function warn(error: DeviError): void {
  console.warn("[devi] The cache failed, continuing without it.", error);
}
