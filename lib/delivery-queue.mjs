import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { evaluateDelivery, DEFER_DELIVERY } from "./delivery.mjs";

export function pendingVerification({ turnId, requestId }, reason) {
  return {
    id: "dlv-" + randomUUID(), status: "pending", summary: "待核验：" + reason,
    missing: [reason], evidence: [], updatedAt: new Date().toISOString(),
    ...(turnId ? { turnId } : {}), ...(requestId ? { requestId } : {}),
  };
}

function inWorker(input, identities) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./delivery-worker.mjs", import.meta.url), {
      workerData: { input, identities }, env: {}, execArgv: [],
    });
    // Keep the slot occupied until exit, even after a timeout.
    let result;
    const timer = setTimeout(() => { void worker.terminate(); }, 15000);
    worker.once("message", value => { result = value; });
    worker.once("error", () => { result = null; });
    worker.once("exit", code => {
      clearTimeout(timer);
      if (!code && result) resolve(result);
      else reject(new Error("Delivery worker stopped"));
    });
  });
}

// One worker at a time. Small checks and ordinary chat retain their synchronous path.
export function createDeliveryQueue(execute = inWorker) {
  let tail = Promise.resolve(), count = 0;
  return input => {
    const identities = new Map();
    input = { now: new Date(), ...input };
    const inline = evaluateDelivery(input, { inlineBytes: 4 * 1024 * 1024, identities });
    if (inline !== DEFER_DELIVERY) return inline;
    if (count >= 8) return pendingVerification(input, "核验队列已满，请人工核验");
    count++;
    const result = tail.then(() => execute(input, identities))
      .catch(() => pendingVerification(input, "后台核验中断，请人工核验"))
      .finally(() => { count--; });
    tail = result.then(() => {});
    return result;
  };
}
