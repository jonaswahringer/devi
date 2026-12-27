import type { Limits, Renewal, Store, StoredRecord } from "@devi/core/internal";
import type { StoreMethod, WorkerReply, WorkerRequest } from "./protocol.ts";

/** The worker itself did not start or crashed, as opposed to an operation that failed inside it. */
export class WorkerFailure extends Error {
  override readonly name = "WorkerFailure";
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
  #lastId = 0;
  #failure: WorkerFailure | undefined;

  private constructor(worker: WorkerPort) {
    this.#worker = worker;
    worker.addEventListener("message", (event) =>
      this.#settle((event as MessageEvent<WorkerReply>).data),
    );
    worker.addEventListener("error", (event) => {
      event.preventDefault();
      this.#fail((event as ErrorEvent).message || "The worker could not be loaded.");
    });
    worker.addEventListener("messageerror", () => this.#fail("A worker message was unreadable."));
  }

  /**
   * Open the database in the worker.
   *
   * @throws {WorkerFailure} if the worker does not start within the time limit.
   */
  static async open(worker: WorkerPort, name: string, timeoutMs: number): Promise<WorkerStore> {
    const store = new WorkerStore(worker);
    const timer = setTimeout(() => store.#fail("The worker did not start in time."), timeoutMs);
    try {
      await store.#request("open", [name]);
      return store;
    } catch (error) {
      worker.terminate();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  read(key: string): Promise<StoredRecord | undefined> {
    return this.#call("read", key);
  }

  write(record: StoredRecord, limits: Limits): Promise<void> {
    return this.#call("write", record, limits);
  }

  renew(key: string, renewal: Renewal): Promise<boolean> {
    return this.#call("renew", key, renewal);
  }

  markUsed(key: string, now: number): Promise<void> {
    return this.#call("markUsed", key, now);
  }

  remove(key: string): Promise<void> {
    return this.#call("remove", key);
  }

  prune(limits: Limits): Promise<void> {
    return this.#call("prune", limits);
  }

  clear(): Promise<void> {
    return this.#call("clear");
  }

  keys(now: number): Promise<string[]> {
    return this.#call("keys", now);
  }

  async close(): Promise<void> {
    await this.#call("close");
    this.#worker.terminate();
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
    });
  }

  #settle(reply: WorkerReply): void {
    const call = this.#pending.get(reply.id);
    if (!call) return;
    this.#pending.delete(reply.id);
    if (reply.ok) return call.resolve(reply.result);
    const error = new Error(reply.error.message);
    error.name = reply.error.name;
    call.reject(error);
  }

  #fail(message: string): void {
    this.#failure = new WorkerFailure(message);
    for (const call of this.#pending.values()) call.reject(this.#failure);
    this.#pending.clear();
  }
}
