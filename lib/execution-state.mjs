// Capacity release and cancellation acceptance are not execution evidence.
export function uncertain(run) {
  return !!run && (run.outcomeUnknown === true || run.status === "unknown" ||
    /lease_expired_reconciled|settled_after_restart|unfinished or unknown task|execution outcome unknown/i.test(
      [run.reason, run.error?.reason, run.error?.message || run.error].join(" ")));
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
