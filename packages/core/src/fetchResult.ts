const RESULT = Symbol.for("devi.fetchResult");

/** A new value together with the ETag the server gave it. Create it with {@link fresh}. */
export interface Fresh<T> {
  readonly [RESULT]: "fresh";
  readonly value: T;
  readonly etag: string | undefined;
}

/** The server confirmed the cached value. Create it with {@link notModified}. */
export interface NotModified {
  readonly [RESULT]: "not-modified";
}

/** What a fetcher may return. A plain value counts as new and has no ETag. */
export type FetchResult<T> = T | Fresh<T> | NotModified;

export function fresh<T>(value: T, options: { etag?: string } = {}): Fresh<T> {
  return { [RESULT]: "fresh", value, etag: options.etag };
}

export function notModified(): NotModified {
  return { [RESULT]: "not-modified" };
}

/**
 * Results are recognized by a symbol and not by their fields, so a server response
 * that happens to contain `value`, `data` or `notModified` is never mistaken for one.
 */
export function toFetchResult<T>(result: FetchResult<T>): Fresh<T> | NotModified {
  const isResult = typeof result === "object" && result !== null && RESULT in result;
  return isResult ? (result as Fresh<T> | NotModified) : fresh(result as T);
}

export function isNotModified<T>(result: Fresh<T> | NotModified): result is NotModified {
  return result[RESULT] === "not-modified";
}
