/**
 * What a query library does on top of devi, in one file: copy it and change what your app needs.
 *
 * Shows the stored value at once and then the current one. If that fails, the stored value stays,
 * the error is reported, and the next try starts after a while or as soon as the device is online.
 * If the server rejects the request itself, such as with 404, there is no next try.
 */
import { type Devi, DeviHttpError, type Fetcher, refresh, type Schema } from "@devi-cache/core";

export interface LocalFirstState<T> {
  /** The stored value first, then the current one. Stays as it is if loading fails. */
  value: T | undefined;
  /** Why the last try failed. */
  error: unknown;
  isLoading: boolean;
}

export interface LocalFirstOptions<T> {
  /** What the value looks like, see `RefreshOptions` in `@devi-cache/core`. */
  schema: Schema<T>;
  onChange: (state: LocalFirstState<T>) => void;
  /**
   * After this long, the `signal` of the fetcher aborts. The fetcher has to pass it on to its
   * request, as `etagFetch` does. Then the request ends and counts as failed.
   */
  timeoutMs?: number;
  /** How long to wait after the first failure, the second one and so on. The last one repeats. Empty: no retries. */
  retryDelaysMs?: number[];
}

export interface LocalFirst {
  /** Load the current value now. Calls while a request is running share it. */
  reload(): Promise<void>;
  /**
   * No more requests, tries or `onChange` calls, for example when the user leaves the page.
   * A cache write that has already started can still finish. So on sign out, call
   * `await devi.clear()` after this. If that fails, the user's data may still be on the
   * device: tell them, and let them try again.
   */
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
  let cameOnlineWhileRunning = false;

  function change(changes: Partial<LocalFirstState<T>>): void {
    if (stopped.signal.aborted) return;
    state = { ...state, ...changes };
    onChange(state);
  }

  /** devi reads the stored value before the request, so it can be shown without a second read. */
  const showStoredValueFirst: Fetcher<T> = async (context) => {
    if (state.value === undefined && context.cached !== undefined) change({ value: context.cached });
    stopped.signal.throwIfAborted();
    // The time starts here, so a slow cache does not use it up.
    const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(timeoutMs)]);
    return fetcher({ ...context, signal });
  };

  async function load(): Promise<void> {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    cameOnlineWhileRunning = false;
    change({ isLoading: true });
    try {
      const value = await refresh(devi, key, showStoredValueFirst, {
        schema,
        signal: stopped.signal,
      });
      failures = 0;
      change({ value, error: undefined, isLoading: false });
    } catch (error) {
      change({ error, isLoading: false });
      if (stopped.signal.aborted || !isWorthAnotherTry(error)) return;
      const delay = retryDelaysMs[Math.min(failures, retryDelaysMs.length - 1)];
      if (delay === undefined) return;
      failures += 1;
      retryTimer = setTimeout(reload, cameOnlineWhileRunning ? 0 : delay);
    }
  }

  async function reload(): Promise<void> {
    if (stopped.signal.aborted) return;
    // `load` starts a moment later, so that `running` is set before it calls `onChange`.
    running ??= Promise.resolve()
      .then(load)
      .finally(() => {
        running = undefined;
      });
    return running;
  }

  /** Only a hint: the device has a network again, but the server may still be out of reach. */
  function onOnline(): void {
    if (running) cameOnlineWhileRunning = true;
    else if (retryTimer !== undefined) void reload();
  }

  stopped.signal.addEventListener("abort", () => clearTimeout(retryTimer));
  window.addEventListener("online", onOnline, { signal: stopped.signal });
  void reload();

  return { reload, stop: () => stopped.abort() };
}

/** Asking again does not help if the server rejects the request itself, such as 403 or 404. */
function isWorthAnotherTry(error: unknown): boolean {
  if (!(error instanceof DeviHttpError)) return true;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}
