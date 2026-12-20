// Capacity release and cancellation acceptance are not execution evidence.
export function uncertain(run) {
  return !!run && (run.outcomeUnknown === true || run.status === "unknown" ||
    /lease_expired_reconciled|settled_after_restart|unfinished or unknown task|execution outcome unknown/i.test(
      [run.reason, run.error?.reason, run.error?.message || run.error].join(" ")));
}
// Only errors known to precede prompt submission can settle a new attempt.
const blockedStarts = new Set([
  "This conversation already has an unfinished or unknown task",
  "AGY conversation has an unfinished or unknown task",
  "Another admitted task is unfinished or unknown",
]);
export function startRefusal(message) {
  if (blockedStarts.has(message)) return "上一条任务尚未确认结束，请先核对";
  if (["Task admission is retired","Service is retiring","Executor is draining for restart; retry shortly",
       "Workbench is shutting down"].includes(message)) return "执行器正在重启，请稍后再试";
}

// Releasing a native attempt never cancels it. Keep the original binding on
// the receipt and use the existing handoff path for the next new instruction.
export function detachReleasedSession(thread, run) {
  if (!run?.threadId || !run.submittedAt || !run.releasedAt || !run.attemptId ||
      run.workspaceId !== thread.workspaceId || thread.compareGroupId || run.hermesRunId ||
      !["codex","claude","agy"].includes(run.provider) ||
      thread.nativeSessions?.[run.provider] !== run.threadId) return;
  delete thread.nativeSessions[run.provider];
  if (thread.providerThreads?.[run.provider] === run.threadId) delete thread.providerThreads[run.provider];
  if (thread.tierOverrides?.[run.provider] === run.threadId) delete thread.tierOverrides[run.provider];
}

// Only repair explicit refusals in previously released conversations. Never
// infer a refusal from empty timings, a missing receipt, or a timed-out lease.
export function repairReleasedStarts(thread) {
  const live = thread.liveRun;
  if (!thread.releasedAttempts?.length || thread.workflow || thread.compareGroupId ||
      thread.queuedTurns?.length || thread.goal?.status === "running" ||
      (live && live.status !== "unknown")) return false;
  const receipts = thread.releasedAttempts.filter(r => r.workspaceId === thread.workspaceId &&
    r.releasedAt && r.submittedAt && r.attemptId && r.threadId);
  let changed = false;
  for (const r of live ? [...receipts,live] : receipts) {
    if (!r.clientRequestId || !r.attemptId || !r.submittedAt || r.turnId || r.startedAt ||
        r.items?.length || r.assistantRun || r.hermesRunId || !blockedStarts.has(r.error)) continue;
    const t = thread.turns.findLast(t=>t.role==="user" && t.clientRequestId===r.clientRequestId &&
      t.execution?.attemptId===r.attemptId);
    if (t?.execution.status !== "unknown") continue;
    const prior = receipts.findLast(a=>a.provider===r.provider && a.threadId===r.threadId);
    if (r === live) {
      if (!prior || t !== thread.turns.at(-1) || thread.nativeSessions?.[r.provider] !== r.threadId ||
          !(Date.parse(prior.releasedAt) <= Date.parse(r.submittedAt))) continue;
      Object.assign(r,{status:"failed",startRejected:true,outcomeUnknown:false,
        rejectedThreadId:r.threadId,rejection:r.error,error:startRefusal(r.error),
        finalizedFor:r.clientRequestId,completedAt:r.updatedAt || r.submittedAt});
      delete r.threadId;
      delete r.unknownSince;
      delete r.manualReview;
    }
    Object.assign(t.execution,{status:"failed",reason:"startRejected"});
    if (t === thread.turns.at(-1)) detachReleasedSession(thread,prior);
    changed = true;
  }
  return changed;
}

export function settled(run) {
  return !run || (!uncertain(run) && ["interrupted", "failed", "completed"].includes(run.status));
}
export function blockReason(thread) {
  const run = thread.liveRun;
  if (run?.deliveryCheck) return "正在核验交付";
  if (thread.workflow?.detailPending) return thread.workflow.detailPending.exhausted ? "飞书详情缺失，请人工核对" : "正在补读飞书详情";
  if (!settled(run)) {
    if (run.status === "paused") return "任务已暂停";
    if (uncertain(run)) return run.manualReview ? "结果未确认，请人工核对" : "正在核对原任务结果";
    if (run.stopRequestedAt) return "等待原执行器确认停止";
    if (thread.queuedTurns?.length) return "等待上一条任务结束";
  }
  const head = thread.queuedTurns?.[0];
  if (head?.quoteInvalid) return "队首引用已变化，请编辑后重新选择";
  if (head?.steerUncertain) return "正在核对引导结果";
  if (head && run?.admissionBlocked) return "任务未启动，后续队列等待手动确认";
  if (head && head.protocol !== 2) return "历史队列等待手动确认";
}
export function recordState(thread) {
  const run = thread.liveRun;
  if (uncertain(run)) {
    run.status = "unknown";
    run.outcomeUnknown = true;
    run.unknownSince ||= new Date().toISOString();
  }
  if (run?.attemptId && (settled(run) || uncertain(run))) {
    const user = thread.turns?.findLast(t => t.role === "user" && t.clientRequestId === run.clientRequestId);
    if (user) user.execution = executionMetrics(run);
  }
  thread.queueBlockReason = blockReason(thread);
  thread.dispatchPending = !!thread.queuedTurns?.length && !thread.queueBlockReason && settled(run);
}
export function nextCheck(age, attempt) {
  if (age >= 7200000) return null;
  if (age >= 1800000) return 900000;
  return [1000,5000,15000,30000,60000][attempt] ?? 300000;
}

// Missing observations (including a restart before the first progress event) are not zeroes.
export function executionMetrics(run) {
  const elapsed = (start,end) => {
    const ms = Date.parse(end) - Date.parse(start);
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
  };
  return {attemptId:run.attemptId,status:run.status,
    ...(run.stages ? {stages:run.stages} : {}),
    reason:run.startRejected ? "startRejected" : uncertain(run) ? "unknown" : run.stopRequestedAt ? "stopRequested" : run.status,
    queueMs:elapsed(run.queuedAt,run.acceptedAt), startMs:elapsed(run.acceptedAt,run.startedAt),
    firstProgressMs:elapsed(run.startedAt,run.firstProgressAt), executionMs:elapsed(run.startedAt,run.completedAt),
    verificationMs:elapsed(run.completedAt,run.deliveryCheckedAt)};
}
