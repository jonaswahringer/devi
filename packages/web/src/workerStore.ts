import {
  DeviError,
  type Limits,
  type Renewal,
  type Store,
  type StoredRecord,
  StoreLostError,
  Watchdog,
} from "@devi-cache/core/internal";
import type { StoreMethod, WorkerReply, WorkerRequest } from "./protocol.ts";

/** A waiting worker that says nothing for this long is asked for a sign of life, and given up after as long again. */
const SILENCE_LIMIT_MS = 2000;

/** Running calls may finish before the worker is stopped, but not for longer than this. */
const CLOSE_LIMIT_MS = 1000;

/** The worker itself ended or was given up, as opposed to an operation that failed inside it. */
export class WorkerFailure extends StoreLostError {
  override readonly name = "WorkerFailure";
}

const CSP_GUIDE =
  "https://github.com/jonaswahringer/devi/tree/main/packages/web#content-security-policy";

/** The code of the worker is always there, so if it does not even start, the browser does not allow it. */
export function blockedWorkerError(cause?: unknown): DeviError {
  const message =
    "Could not start the storage worker. If your site has a Content Security Policy, " +
    `it has to allow blob: workers. See ${CSP_GUIDE}`;
  return new DeviError("unavailable", message, { cause });
}

type WorkerPort = Pick<Worker, "postMessage" | "terminate" | "addEventListener">;

interface PendingCall {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

/** A store that lives in a worker. */
export class WorkerStore implements Store {
  readonly #worker: WorkerPort;
  readonly #pending = new Map<number, PendingCall>();
  readonly #watchdog: Watchdog;
  #isPinged = false;
  #lastId = 0;
  #hasAnswered = false;
  #failure: Error | undefined;

  private constructor(worker: WorkerPort, silenceLimitMs: number) {
    this.#worker = worker;
    this.#watchdog = new Watchdog(silenceLimitMs, () => this.#checkLife());
    worker.addEventListener("message", (event) =>
      this.#settle((event as MessageEvent<WorkerReply>).data),
    );
    worker.addEventListener("error", (event) => {
      event.preventDefault();
      if (!this.#hasAnswered) return this.#fail(blockedWorkerError());
      this.#fail(new WorkerFailure((event as ErrorEvent).message || "The worker crashed."));
    });
    worker.addEventListener("messageerror", () =>
      this.#fail(new WorkerFailure("A worker message was unreadable.")),
    );
  }

  /**
   * Open the database in the worker.
   *
   * @throws {DeviError} with the code `unavailable` if the browser does not allow the worker.
   */
  static async open(
    worker: WorkerPort,
    name: string,
    silenceLimitMs = SILENCE_LIMIT_MS,
  ): Promise<WorkerStore> {
    const store = new WorkerStore(worker, silenceLimitMs);
    try {
      await store.#request("open", [name]);
      return store;
    } catch (error) {
      store.#fail(new WorkerFailure("The worker could not open the database."));
      throw error;
    }
  }

  read(key: string): Promise<StoredRecord | undefined> {
    return this.#call("read", key);
  }

  write(record: StoredRecord, limits: Limits, onlyIfCurrent?: boolean): Promise<void> {
    return this.#call("write", record, limits, onlyIfCurrent);
  }

  renew(key: string, renewal: Renewal): Promise<boolean> {
    return this.#call("renew", key, renewal);
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#call("markUsed", key, now);
  }

  remove(key: string, removedAt?: number): Promise<void> {
    return this.#call("remove", key, removedAt);
  }

  prune(limits: Limits, version: number): Promise<void> {
    return this.#call("prune", limits, version);
  }

  clear(removedAt: number): Promise<void> {
    return this.#call("clear", removedAt);
  }

  keys(now: number, version: number): Promise<string[]> {
    return this.#call("keys", now, version);
  }

  async close(): Promise<void> {
    const giveUp = () => this.#fail(new WorkerFailure("The worker did not close in time."));
    const timer = setTimeout(giveUp, CLOSE_LIMIT_MS);
    try {
      await this.#call("close");
    } catch {
      // Ending the worker releases everything, whatever went wrong inside it.
    } finally {
      clearTimeout(timer);
      this.#fail(new WorkerFailure("The worker is closed."));
    }
  }

  #call<M extends StoreMethod>(method: M, ...args: Parameters<Store[M]>): ReturnType<Store[M]> {
    return this.#request(method, args) as ReturnType<Store[M]>;
  }

  #request(method: WorkerRequest["method"], args: unknown[]): Promise<unknown> {
    if (this.#failure) return Promise.reject(this.#failure);
    return new Promise((resolve, reject) => {
      const id = ++this.#lastId;
      this.#worker.postMessage({ id, method, args } as WorkerRequest);
      this.#pending.set(id, { resolve, reject });
      this.#watchdog.start();
    });
  }

  #settle(reply: WorkerReply): void {
    this.#hasAnswered = true;
    this.#isPinged = false;
    this.#watchdog.reset();
    const call = this.#pending.get(reply.id);
    if (!call) return;
    this.#pending.delete(reply.id);
    if (this.#pending.size === 0) this.#watchdog.stop();
    if (reply.ok) return call.resolve(reply.result);
    const error = new Error(reply.error.message);
    error.name = reply.error.name;
    call.reject(error);
  }

  /** A browser may end a worker without telling the page. A busy database still answers a ping. */
  #checkLife(): void {
    if (this.#isPinged) return this.#fail(new WorkerFailure("The worker does not answer any more."));
    this.#isPinged = true;
    this.#worker.postMessage({ id: 0, method: "ping", args: [] } satisfies WorkerRequest);
    this.#watchdog.start();
  }

  /** Give up the worker for good. Only the first reason counts. */
  #fail(reason: Error): void {
    if (this.#failure) return;
    this.#failure = reason;
    this.#watchdog.stop();
    this.#worker.terminate();
    for (const call of this.#pending.values()) call.reject(reason);
    this.#pending.clear();
  }
}
