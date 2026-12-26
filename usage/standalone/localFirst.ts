/**
 * What a query library does on top of devi, in one file: copy it and change what your app needs.
 *
 * Shows the stored value at once and then the current one. If that fails, the stored value stays,
 * the error is reported, and the next try starts after a while or as soon as the device is online.
 */
import { type Devi, DeviHttpError, type Fetcher, refresh, type Schema } from "@devi/core";

export interface LocalFirstState<T> {
  /** The stored value first, then the current one. Stays as it is if loading fails. */
  value: T | undefined;
  /** Why the last try failed. */
  error: unknown;
  isLoading: boolean;
}

export interface LocalFirstOptions<T> {
  /** What the value looks like, see `RefreshOptions` in `@devi/core`. */
  schema: Schema<T>;
  onChange: (state: LocalFirstState<T>) => void;
  /** A request without an answer counts as failed after this long. */
  timeoutMs?: number;
  /** How long to wait after the first failure, the second one and so on. The last one repeats. */
  retryDelaysMs?: number[];
}

export interface LocalFirst {
  /** Load the current value now. Calls while a request is running share it. */
  reload(): Promise<void>;
  /** Cancel everything, for example when the user leaves the page or signs out. */
  stop(): void;
}

export function localFirst<T>(
  devi: Devi,
  key: string,
  fetcher: Fetcher<T>,
  {
    schema,
    onChange,
    timeoutMs = 10_000,
    retryDelaysMs = [1_000, 5_000, 30_000],
  }: LocalFirstOptions<T>,
): LocalFirst {
  const stopped = new AbortController();
  let state: LocalFirstState<T> = { value: undefined, error: undefined, isLoading: false };
  let running: Promise<void> | undefined;
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  function change(changes: Partial<LocalFirstState<T>>): void {
    if (stopped.signal.aborted) return;
    state = { ...state, ...changes };
    onChange(state);
  }

  /** devi reads the stored value before the request, so it can be shown without a second read. */
  const showStoredValueFirst: Fetcher<T> = (context) => {
    if (state.value === undefined && context.cached !== undefined) change({ value: context.cached });
    return fetcher(context);
  };

  async function load(): Promise<void> {
    clearTimeout(retryTimer);
    change({ isLoading: true });
    try {
      const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(timeoutMs)]);
      const value = await refresh(devi, key, showStoredValueFirst, { schema, signal });
      failures = 0;
      change({ value, error: undefined, isLoading: false });
    } catch (error) {
      change({ error, isLoading: false });
      if (stopped.signal.aborted || !isWorthAnotherTry(error)) return;
      const delay = retryDelaysMs[Math.min(failures, retryDelaysMs.length - 1)];
      failures += 1;
      retryTimer = setTimeout(reload, delay);
    }
  }

  function reload(): Promise<void> {
    running ??= load().finally(() => {
      running = undefined;
    });
    return running;
  }

  stopped.signal.addEventListener("abort", () => clearTimeout(retryTimer));
  // Only a hint: the device has a network again, which does not mean that the server can be reached.
  window.addEventListener("online", () => void reload(), { signal: stopped.signal });
  void reload();

  return { reload, stop: () => stopped.abort() };
}

/** Asking again does not help if the server rejects the request itself, such as 403 or 404. */
function isWorthAnotherTry(error: unknown): boolean {
  if (!(error instanceof DeviHttpError)) return true;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}
