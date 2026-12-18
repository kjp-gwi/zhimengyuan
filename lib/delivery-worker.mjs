import { parentPort, workerData } from "node:worker_threads";
import { evaluateDelivery } from "./delivery.mjs";

// No server imports, store access, notification or task execution in this worker.
parentPort.postMessage(evaluateDelivery(workerData.input, { identities: workerData.identities }));
