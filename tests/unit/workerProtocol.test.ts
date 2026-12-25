import { describe, expect, test } from "bun:test";
import type { WorkerReply, WorkerRequest } from "../../packages/web/src/protocol.ts";
import type { Store } from "../../packages/core/src/store.ts";
import { MemoryStore } from "../../packages/core/dist/memoryStore.js";
import { createWorkerServer } from "../../packages/web/dist/workerServer.js";
import { WorkerStore } from "../../packages/web/dist/workerStore.js";
import { storeContract } from "../support/storeContract.ts";

/** Both ends of the protocol, connected like a real worker: asynchronously and with copies. */
class FakeWorker extends EventTarget {
  terminated = false;
  readonly #serve: (request: WorkerRequest) => Promise<void>;

  constructor(openStore: (name: string) => Promise<Store>) {
    super();
    this.#serve = createWorkerServer(openStore, (reply) => this.reply(reply));
  }

  postMessage(message: WorkerRequest): void {
    const copy = structuredClone(message);
    queueMicrotask(() => void this.#serve(copy));
  }

  reply(reply: WorkerReply): void {
    const data = structuredClone(reply);
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data })));
  }

  crash(): void {
    this.dispatchEvent(new ErrorEvent("error", { message: "crashed", cancelable: true }));
  }

  terminate(): void {
    this.terminated = true;
  }
}

function open(worker: FakeWorker, timeoutMs = 1000) {
  return WorkerStore.open(worker as unknown as Worker, "test", timeoutMs);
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
        return { key, data: key, etag: null, updatedAt: 0, expiresAt: null, usedAt: 0 };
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
      { key: "a", data: "1", etag: null, updatedAt: 0, expiresAt: null, usedAt: 0 },
      { now: 0, maxEntries: 1 },
    );
    await expect(write).rejects.toMatchObject({ name: "QuotaExceededError", message: "No space" });
    expect(await store.keys(0)).toEqual([]);
  });

  test("a second answer to the same call is ignored", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    const store = await open(worker);
    worker.reply({ id: 1, ok: true, result: "again" });
    worker.reply({ id: 999, ok: true, result: "unknown" });
    expect(await store.keys(0)).toEqual([]);
  });

  test("answers calls before open and unknown methods with an error", async () => {
    const replies: WorkerReply[] = [];
    const serve = createWorkerServer(async () => new MemoryStore(), (reply) => replies.push(reply));
    await serve({ id: 1, method: "clear", args: [] });
    await serve({ id: 2, method: "open", args: ["test"] });
    await serve({ id: 3, method: "nope" as "clear", args: [] });
    expect(replies.map((reply) => [reply.id, reply.ok])).toEqual([[1, false], [2, true], [3, false]]);
  });

  test("a worker that crashes rejects open calls and later ones", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    const store = await open(worker);
    const waiting = store.keys(0);
    worker.crash();
    await expect(waiting).rejects.toMatchObject({ name: "WorkerFailure" });
    await expect(store.keys(0)).rejects.toMatchObject({ name: "WorkerFailure" });
  });

  test("gives up on a worker that never starts, and stops it", async () => {
    const worker = new FakeWorker(() => new Promise(() => {}));
    await expect(open(worker, 10)).rejects.toMatchObject({ name: "WorkerFailure" });
    expect(worker.terminated).toBe(true);
  });

  test("close stops the worker", async () => {
    const worker = new FakeWorker(async () => new MemoryStore());
    await (await open(worker)).close();
    expect(worker.terminated).toBe(true);
  });
});
