import { fresh, notModified } from "./fetchResult.ts";
import type { Fetcher } from "./refresh.ts";

export interface EtagFetchOptions<T> extends RequestInit {
  /** Read the response. Default: `response.json()`. */
  parse?: (response: Response) => Promise<T>;
}

/** The server answered with a status other than 2xx or 304. */
export class DeviHttpError extends Error {
  override readonly name = "DeviHttpError";

  constructor(readonly response: Response) {
    super(`HTTP ${response.status} for ${response.url}`);
  }

  get status(): number {
    return this.response.status;
  }
}

/**
 * A fetcher that asks the server to answer 304 if the cached value is still current.
 *
 * For another origin, the server has to allow the `If-None-Match` request header and
 * expose the `ETag` response header (CORS).
 */
export function etagFetch<T>(
  input: string | URL,
  { parse = readJson, ...init }: EtagFetchOptions<T> = {},
): Fetcher<T> {
  return async ({ etag, signal }) => {
    const headers = new Headers(init.headers);
    if (etag !== undefined) headers.set("If-None-Match", etag);

    const response = await fetch(input, { ...init, headers, signal: signal ?? init.signal });
    if (response.status === 304) return notModified();
    if (!response.ok) throw new DeviHttpError(response);
    return fresh(await parse(response), { etag: response.headers.get("ETag") ?? undefined });
  };
}

function readJson<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}
