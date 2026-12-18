// Absence in a partial snapshot is never evidence of rejection.
export function receiptState(thread, requestId) {
  if (!requestId) return "unknown";
  const matches = item => item.clientRequestId === requestId;
  if (thread.deletedQueuedTurns?.some(matches)) return "deleted";
  if (thread.turns?.some(item => item.role === "user" && matches(item))) return "accepted";
  if (thread.queuedTurns?.some(matches)) return "queued";
  return "unknown";
}

// Tab-scoped, surviving reloads without persisting prompts or uploads.
export function createReceipts(key, storage = () => window.sessionStorage) {
  const entries = new Map();
  try {
    for (const [threadId, requestId] of JSON.parse(storage().getItem(key) || "[]")) {
      if (typeof threadId === "string" && typeof requestId === "string" && requestId)
        entries.set(threadId, { threadId, requestId, uncertain: true });
    }
  } catch { /* Storage can be unavailable in private browsing. */ }
  function save() {
    try {
      if (!entries.size) storage().removeItem(key);
      else storage().setItem(key, JSON.stringify([...entries].map(([id, p]) => [id, p.requestId])));
    } catch { /* Keep the in-memory lock. */ }
  }
  return {
    get: id => entries.get(id),
    begin(pending) {
      if (entries.has(pending.threadId)) throw new Error("上一条消息仍待核对");
      entries.set(pending.threadId, pending);
      save();
    },
    finish(pending) {
      if (entries.get(pending.threadId) !== pending) return false;
      entries.delete(pending.threadId);
      save();
      return true;
    },
  };
}

// A restored lock has no snapshot and must never clear the current composer.
export function draftUnchanged(pending, draft, files) {
  return Boolean(pending.attachments && draft === pending.rawDraft &&
    files.length === pending.attachments.length &&
    files.every((file, i) => file === pending.attachments[i]));
}
