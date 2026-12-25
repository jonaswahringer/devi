import type { Store } from "@devi/core/internal";
import type { WorkerReply, WorkerRequest } from "./protocol.ts";

/** Answers requests with the store that the first `open` request creates. */
export function createWorkerServer(
  openStore: (name: string) => Promise<Store>,
  reply: (reply: WorkerReply) => void,
): (request: WorkerRequest) => Promise<void> {
  let store: Promise<Store> | undefined;

  async function call(request: WorkerRequest): Promise<unknown> {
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
    const method = target[request.method] as (...args: unknown[]) => Promise<unknown>;
    return method.apply(target, request.args);
  }

  return async (request) => {
    try {
      reply({ id: request.id, ok: true, result: await call(request) });
    } catch (error) {
      const { name, message } = error instanceof Error ? error : new Error(String(error));
      reply({ id: request.id, ok: false, error: { name, message } });
    }
  };
}
