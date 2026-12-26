/** Entry point of the worker. The build turns it into the text in `workerCode.ts`. */
import { IndexedDbStore } from "./indexedDbStore.ts";
import type { WorkerReply, WorkerRequest } from "./protocol.ts";
import { createWorkerServer } from "./workerServer.ts";

const serve = createWorkerServer(IndexedDbStore.open, (reply: WorkerReply, transfer) =>
  postMessage(reply, { transfer }),
);

addEventListener("message", (event: MessageEvent<WorkerRequest>) => void serve(event.data));
