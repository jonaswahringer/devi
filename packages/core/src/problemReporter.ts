import type { DeviError } from "./errors.ts";

/** Reading may work while writing does not, for example on a full disk. */
export type CallKind = "read" | "write";

interface Problem {
  /** The problem is over when a call of this kind succeeds. `undefined`: it does not go away. */
  kind: CallKind | undefined;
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
  failed(error: DeviError, kind: CallKind | undefined): void {
    const id = problemId(error);
    if (!this.#problems.has(id)) this.#problems.set(id, { kind, isReported: false });
  }

  succeeded(kind: CallKind): void {
    for (const [id, problem] of this.#problems) {
      if (problem.kind === kind) this.#problems.delete(id);
    }
  }

  /** The app went on without the cache after this error, so nobody else will hear of it. */
  report(error: DeviError): void {
    const problem = this.#problems.get(problemId(error));
    if (problem?.isReported) return;
    if (problem) problem.isReported = true;
    try {
      this.#onCacheError(error);
    } catch (handlerError) {
      // Reporting a problem must not cause the next one.
      console.error("[devi] onCacheError failed.", handlerError);
    }
  }
}

function problemId({ code, message }: DeviError): string {
  return `${code} ${message}`;
}

function warn(error: DeviError): void {
  console.warn("[devi] The cache failed, continuing without it.", error);
}
