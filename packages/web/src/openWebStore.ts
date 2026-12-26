import { DeviError, type Store } from "@devi/core/internal";
import { IndexedDbStore } from "./indexedDbStore.ts";
import { WorkerFailure, WorkerStore } from "./workerStore.ts";

/** Loading the worker takes one request. Well below the time limit of a call, so the page can still take over. */
const WORKER_START_TIMEOUT_MS = 1500;

/**
 * Open the database in a worker, or in the page if workers can't be used:
 * some bundlers, content security policies and embedded browsers don't allow them.
 * Both use the same database, so the entries are the same either way.
 */
export async function openWebStore(name: string): Promise<Store> {
  if (typeof indexedDB === "undefined") {
    throw new DeviError("unavailable", "IndexedDB is not available in this environment.");
  }
  try {
    return await WorkerStore.open(startWorker(), name, WORKER_START_TIMEOUT_MS);
  } catch (error) {
    if (!(error instanceof WorkerFailure)) throw error;
    return IndexedDbStore.open(name);
  }
}

function startWorker(): Worker {
  try {
    // Bundlers look for exactly this expression to include the worker file.
    return new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  } catch (error) {
    throw new WorkerFailure("Workers are not available.", { cause: error });
  }
}
