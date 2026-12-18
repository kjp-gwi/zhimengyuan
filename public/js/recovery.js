// Capture the displayed attempt, never derive the expected run from a later click.
export function recoveryKey(thread) {
  const run = thread?.liveRun;
  if (!thread?.id || !["failed", "interrupted"].includes(run?.status) ||
      run.deliveryCheck || run.checkingDelivery || thread.queuedTurns?.length ||
      thread.goal?.status === "running" ||
      (run.hermesRunId && !thread.workflow)) return null;
  if (thread.workflow) {
    if (run.status !== "failed" || !thread.workflow.runId || thread.workflow.status !== "failed" ||
        run.hermesRunId !== thread.workflow.runId) return null;
  } else if (run.turnId || run.threadId || run.status === "interrupted") {
    if (!run.threadId || !run.turnId || !["codex", "claude", "agy"].includes(run.provider)) return null;
  } else if (run.startRejected !== true) return null;
  const ids = [run.clientRequestId, run.turnId, run.hermesRunId];
  if (!ids.some(id => typeof id === "string" && id.trim())) return null;
  return JSON.stringify([thread.id, run.status, ...ids, run.provider || thread.activeProvider,
    run.threadId, run.acceptedAt, run.completedAt, thread.updatedAt, thread.workflow?.runId]);
}

export function recoveryText(thread) {
  const run = thread?.liveRun;
  if (run?.status !== "failed" || !run.clientRequestId) return "";
  const user = thread.turns?.findLast(turn => turn.role === "user");
  return user?.clientRequestId === run.clientRequestId ? user.content || "" : "";
}

export function acceptsRecovery(current, unlocked, expected) {
  if (!expected || !current || current.id !== unlocked?.id || unlocked.liveRun !== null) return false;
  // The SSE frame for this exact unlock can beat its HTTP response.
  if (!current.liveRun) return Boolean(unlocked.updatedAt && current.updatedAt === unlocked.updatedAt);
  return recoveryKey(current) === expected;
}

// Check both ends of the request, including edits erased before the reply.
export function canRefillRecovery(before, after) {
  return before.threadId === after.threadId && before.revision === after.revision &&
    before.input === after.input && before.empty && after.empty;
}
