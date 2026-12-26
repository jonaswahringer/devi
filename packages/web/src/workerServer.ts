import type { Store, StoredRecord } from "@devi-cache/core/internal";
import type { WorkerReply, WorkerRequest } from "./protocol.ts";

/** Answers requests with the store that the first `open` request creates. */
export function createWorkerServer(
  openStore: (name: string) => Promise<Store>,
  reply: (reply: WorkerReply, transfer: Transferable[]) => void,
): (request: WorkerRequest) => Promise<void> {
  let store: Promise<Store> | undefined;
  const running = new Set<Promise<unknown>>();

  async function call(request: WorkerRequest): Promise<unknown> {
    if (request.method === "ping") return undefined;
    if (request.method === "open") {
      store = openStore(...request.args);
      await store;
      return undefined;
    }
    if (!store) throw new Error(`"${request.method}" was called before "open".`);
    const target = await store;
    if (typeof target[request.method] !== "function") {
      throw new Error(`Unknown method "${request.method}".`);
    }
    // The page ends the worker after `close`, which would undo writes that are still running.
    if (request.method === "close") await Promise.allSettled(running);
    const method = target[request.method] as (...args: unknown[]) => Promise<unknown>;
    const result = method.apply(target, request.args);
    running.add(result);
    try {
      return await result;
    } finally {
      running.delete(result);
    }
  }

  return async (request) => {
    try {
      const result = await call(request);
      reply({ id: request.id, ok: true, result }, ownedBytes(result));
    } catch (error) {
      const { name, message } = error instanceof Error ? error : new Error(String(error));
      reply({ id: request.id, ok: false, error: { name, message } }, []);
    }
  };
}

/** The bytes of a record that was read. They are handed to the page without a copy: the worker is done with them. */
function ownedBytes(result: unknown): Transferable[] {
  const data = (result as Partial<StoredRecord> | undefined)?.data;
  return data instanceof Uint8Array ? [data.buffer as ArrayBuffer] : [];
}
