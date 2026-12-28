/**
 * - `closed`: the instance was closed.
 * - `unavailable`: this environment has no storage, for example during server rendering or because
 *   a security policy forbids it. Stays that way until the app starts again.
 * - `quota`: the device or browser has no space left for this app, or a value exceeds `maxSize`.
 * - `timeout`: the storage did not answer in time. A write may still take effect later.
 * - `storage`: anything else that went wrong while reading or writing.
 */
export type DeviErrorCode = "closed" | "unavailable" | "quota" | "timeout" | "storage";

export class DeviError extends Error {
  override readonly name = "DeviError";

  constructor(
    readonly code: DeviErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/**
 * Thrown by a store that can't be used any more, and has released everything. A new one may work.
 * Nobody knows whether the call that got this error was carried out.
 */
export class StoreLostError extends Error {
  override readonly name: string = "StoreLostError";
}

/** Give errors of the underlying storage one shape. */
export function toDeviError(error: unknown): DeviError {
  if (error instanceof DeviError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";
  const isQuota =
    name === "QuotaExceededError" || /database or disk is full/i.test(message);
  return new DeviError(isQuota ? "quota" : "storage", message, { cause: error });
}
