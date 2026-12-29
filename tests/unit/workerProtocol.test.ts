import { describe, expect, spyOn, test } from "bun:test";
import type { WorkerReply, WorkerRequest } from "../../packages/web/src/protocol.ts";
import type { Store } from "../../packages/core/src/store.ts";
import { MemoryStore } from "../support/memoryStore.ts";
import { createWorkerServer } from "../../packages/web/dist/workerServer.js";
import { WorkerStore } from "../../packages/web/dist/workerStore.js";
import { storeContract } from "../support/storeContract.ts";

/** Both ends of the protocol, connected like a real worker: asynchronously and with copies. */
class FakeWorker extends EventTarget {
  terminated = false;
  /** Neither works nor says so, like a worker the browser ended. */
  isDead = false;
  readonly #serve: (request: WorkerRequest) => Promise<void>;

  constructor(openStore: (name: string) => Promise<Store>) {
    super();
    this.#serve = createWorkerServer(openStore, (reply, transfer) => this.reply(reply, transfer));
  }

  postMessage(message: WorkerRequest): void {
    if (this.isDead) return;
    const copy = structuredClone(message);
    queueMicrotask(() => void this.#serve(copy));
  }

  reply(reply: WorkerReply, transfer: Transferable[] = []): void {
    const data = structuredClone(reply, { transfer });
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data })));
  }

  crash(): void {
    this.dispatchEvent(new ErrorEvent("error", { message: "crashed", cancelable: true }));
  }

  terminate(): void {
    this.terminated = true;
  }
}

function open(worker: FakeWorker, silenceLimitMs?: number, signal?: AbortSignal) {
  return WorkerStore.open(worker as unknown as Worker, "test", { silenceLimitMs, signal });
}

describe("a store behind the worker protocol", () => {
  for (const [name, check] of Object.entries(storeContract)) {
    test(name, async () => check(await open(new FakeWorker(async () => new MemoryStore()))));
  }
});

describe("worker protocol", () => {
  test("matches answers to calls, in any order", async () => {
    class SlowStore extends MemoryStore {
      override async read(key: string) {
        await Bun.sleep(key === "slow" ? 20 : 1);
        return { key, data: key, etag: null, updatedAt: 0, expiresAt: null, usedAt: 0, startedAt: 0, version: 1, size: 1 };
      }
    }
    const store = await open(new FakeWorker(async () => new SlowStore()));
    const finished: string[] = [];
    const read = async (key: string) => {
      expect((await store.read(key))?.data).toBe(key);
      finished.push(key);
    };
    await Promise.all([read("slow"), read("quick")]);
    expect(finished).toEqual(["quick", "slow"]);
  });

  test("keeps name and message of an error, and goes on afterwards", async () => {
    class FullStore extends MemoryStore {
      override async write(): Promise<void> {
        throw new DOMException("No space", "QuotaExceededError");
      }
    }
    const store = await open(new FakeWorker(async () => new FullStore()));
    const write = store.write(
      { key: "a", data: "1", etag: null, updatedAt: 0, expiresAt: null, usedAt: 0, startedAt: 0, version: 1, size: 1 },
      { now: 0, maxEntries: 1, maxSize: 1_000_000 },
    );
    await expect(write).rejects.toMatchObject({ name: "QuotaExceededError", message: "No space" });
    expect(await store.keys(0, 1)).toEqual([]);
  });

  test("hands over bytes without a copy", async () => {
    const memory = new MemoryStore();
    const record = { key: "a", etag: null, updatedAt: 0, expiresAt: null, usedAt: 0, startedAt: 0, version: 1, size: 1 };
    const inWorker = { ...record, data: new Uint8Array([1, 2, 3]) };
    memory.read = async () => inWorker;
    const store = await open(new FakeWorker(async () => memory));
    expect((await store.read("a"))?.data).toEqual(new Uint8Array([1, 2, 3]));
    expect(inWorker.data.byteLength).toBe(0);
  });

  test("a second answer to the same call is ignored", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    const store = await open(worker);
    worker.reply({ id: 1, ok: true, result: "again" });
    worker.reply({ id: 999, ok: true, result: "unknown" });
    expect(await store.keys(0, 1)).toEqual([]);
  });

  test("answers calls before open and unknown methods with an error", async () => {
    const replies: WorkerReply[] = [];
    const serve = createWorkerServer(async () => new MemoryStore(), (reply) => replies.push(reply));
    await serve({ id: 1, method: "keys", args: [0, 1] });
    await serve({ id: 2, method: "open", args: ["test"] });
    await serve({ id: 3, method: "nope" as "keys", args: [0, 1] });
    expect(replies.map((reply) => [reply.id, reply.ok])).toEqual([[1, false], [2, true], [3, false]]);
  });

  test("a worker that crashes rejects open calls and later ones", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    const store = await open(worker);
    const waiting = store.keys(0, 1);
    worker.crash();
    await expect(waiting).rejects.toMatchObject({ name: "WorkerFailure" });
    await expect(store.keys(0, 1)).rejects.toMatchObject({ name: "WorkerFailure" });
  });

  test("a worker that the browser does not start makes the storage unavailable", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    worker.isDead = true;
    const opening = open(worker);
    worker.crash();
    await expect(opening).rejects.toMatchObject({ name: "DeviError", code: "unavailable" });
    expect(worker.terminated).toBe(true);
  });

  for (const denied of [
    new DOMException("The user denied permission to access the database.", "UnknownError"),
    new DOMException("Access is denied in this context.", "SecurityError"),
  ]) {
    test(`a database that the browser denies makes the storage unavailable: ${denied.name}`, async () => {
      const worker = new FakeWorker(async () => Promise.reject(denied));
      await expect(open(worker)).rejects.toMatchObject({ name: "DeviError", code: "unavailable" });
      expect(worker.terminated).toBe(true);
    });
  }

  test("gives up on a worker that never answers, and stops it", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    worker.isDead = true;
    await expect(open(worker, 20)).rejects.toMatchObject({ name: "WorkerFailure" });
    expect(worker.terminated).toBe(true);
  });

  test("gives up on a worker that ended without a word, and stops it", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    const store = await open(worker, 20);
    worker.isDead = true;
    await expect(store.keys(0, 1)).rejects.toMatchObject({ name: "WorkerFailure" });
    expect(worker.terminated).toBe(true);
  });

  test("waits for a worker that is alive, but whose database is busy", async () => {
    class BusyStore extends MemoryStore {
      override async keys() {
        await Bun.sleep(400);
        return ["done"];
      }
    }
    const store = await open(new FakeWorker(async () => new BusyStore()), 100);
    expect(await store.keys(0, 1)).toEqual(["done"]);
  });

  test("close lets running calls finish first", async () => {
    const memory = new MemoryStore();
    const events: string[] = [];
    memory.keys = async () => (await Bun.sleep(20), events.push("keys"), []);
    memory.close = async () => void events.push("close");
    const worker = new FakeWorker(async () => memory);
    const store = await open(worker);
    const keys = store.keys(0, 1);
    await store.close();
    expect(await keys).toEqual([]);
    expect(events).toEqual(["keys", "close"]);
  });

  test("a worker can be ended while its database is still opening", async () => {
    const worker = new FakeWorker(() => new Promise(() => {}));
    const force = new AbortController();
    const opening = open(worker, undefined, force.signal);
    force.abort();
    await expect(opening).rejects.toMatchObject({ name: "WorkerFailure" });
    expect(worker.terminated).toBe(true);
  });

  test("a signal does not keep workers that are gone in memory", async () => {
    const { signal } = new AbortController();
    const added = spyOn(signal, "addEventListener");
    const removed = spyOn(signal, "removeEventListener");
    const [closed, crashed] = [1, 2].map(() => new FakeWorker(async () => new MemoryStore()));
    await (await open(closed!, undefined, signal)).close();
    await open(crashed!, undefined, signal);
    crashed!.crash();
    expect(added).toHaveBeenCalledTimes(2);
    expect(removed.mock.calls).toEqual(added.mock.calls);
  });

  test("close stops the worker", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    await (await open(worker)).close();
    expect(worker.terminated).toBe(true);
  });
});
