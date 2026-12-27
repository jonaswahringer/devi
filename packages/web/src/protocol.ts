import type { Store } from "@devi/core/internal";

/**
 * Messages between the page and the worker.
 *
 * The page sends `open` first. After that, every message is one call of a {@link Store} method.
 * The worker answers each request once, under the same id.
 */
export type StoreMethod = keyof Store;

export type WorkerRequest =
  | { id: number; method: "open"; args: [name: string] }
  | { [M in StoreMethod]: { id: number; method: M; args: Parameters<Store[M]> } }[StoreMethod];

export type WorkerReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { name: string; message: string } };
