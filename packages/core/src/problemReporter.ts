import type { DeviError } from "./errors.ts";

interface Problem {
  /** What failed. The problem is over when the same succeeds: with a full disk, only `set` may fail. */
  operation: string;
  isReported: boolean;
}

/** Reports a problem that lasts only once, and again if it comes back after things worked. */
export class ProblemReporter {
  readonly #onCacheError: (error: DeviError) => void;
  readonly #problems = new Map<string, Problem>();

  constructor(onCacheError: (error: DeviError) => void = warn) {
    this.#onCacheError = onCacheError;
  }

  /** A call failed. The caller gets the error, so this alone reports nothing. */
  failed(error: DeviError, operation: string): void {
    const id = problemId(error);
    if (!this.#problems.has(id)) this.#problems.set(id, { operation, isReported: false });
  }

  succeeded(operation: string): void {
    for (const [id, problem] of this.#problems) {
      if (problem.operation === operation) this.#problems.delete(id);
    }
  }

  /** The app went on without the cache after this error, so nobody else will hear of it. */
  report(error: DeviError): void {
    const problem = this.#problems.get(problemId(error));
    if (problem?.isReported) return;
    if (problem) problem.isReported = true;
    void notify(this.#onCacheError, error);
  }
}

/** Reporting a problem must not cause the next one, so errors of the handler end here, also of an async one. */
export async function notify(
  onCacheError: (error: DeviError) => void | Promise<void>,
  error: DeviError,
): Promise<void> {
  try {
    await onCacheError(error);
  } catch (handlerError) {
    console.error("[devi] onCacheError failed.", handlerError);
  }
}

function problemId({ code, message }: DeviError): string {
  return `${code} ${message}`;
}

function warn(error: DeviError): void {
  console.warn("[devi] The cache failed, continuing without it.", error);
}
