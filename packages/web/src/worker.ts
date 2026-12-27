/** Entry point of the worker. The build bundles it into one file without imports. */
import { IndexedDbStore } from "./indexedDbStore.ts";
import type { WorkerReply, WorkerRequest } from "./protocol.ts";
import { createWorkerServer } from "./workerServer.ts";

const serve = createWorkerServer(IndexedDbStore.open, (reply: WorkerReply) => postMessage(reply));

addEventListener("message", (event: MessageEvent<WorkerRequest>) => void serve(event.data));
