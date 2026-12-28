import { DeviError, type Store } from "@devi-cache/core/internal";
import { workerCode } from "./workerCode.ts";
import { blockedWorkerError, WorkerStore } from "./workerStore.ts";

/**
 * Open the database in a worker, so storage never blocks the page.
 *
 * The code of the worker is part of this package instead of a file of its own. That way it is there
 * whenever devi is, also without a network, and always has the same version.
 *
 * Aborting the signal ends the worker, whatever it is doing.
 */
export async function openWebStore(name: string, signal?: AbortSignal): Promise<Store> {
  if (typeof indexedDB === "undefined" || typeof Worker === "undefined") {
    throw new DeviError("unavailable", "IndexedDB or Web Workers are not available in this environment.");
  }
  const url = URL.createObjectURL(new Blob([workerCode], { type: "text/javascript" }));
  try {
    return await WorkerStore.open(startWorker(url), name, { signal });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function startWorker(url: string): Worker {
  try {
    return new Worker(url, { type: "module", name: "devi" });
  } catch (error) {
    throw blockedWorkerError(error);
  }
}
