// A stop request and its acknowledgement are different observations.
export function needsCheck(run) {
  return !!run && (run.outcomeUnknown === true || run.status === "unknown" ||
    !!run.stopRequestedAt && !["completed", "failed", "interrupted"].includes(run.status));
}

export function stopMessage({thread, stopped, pending, remoteCanceled} = {}) {
  const run = thread?.liveRun;
  if (pending || needsCheck(run)) return "停止结果待核对，后续任务暂缓";
  if (run?.status === "completed") return "收到停止请求前任务已完成，请查看结果";
  if (run?.status === "failed") return run.startRejected ? "任务未启动" : "执行失败，请查看结果";
  if (stopped === true && remoteCanceled !== false && run?.status === "interrupted") return "已停止当前任务";
  return "尚未确认停止，请核对原任务";
}

export function actionKey(thread) {
  const run = thread?.liveRun;
  return JSON.stringify([thread?.workspaceId, thread?.id, run?.turnId, run?.clientRequestId,
    run?.attemptId, run?.acceptedAt, run?.status, run?.outcomeUnknown, run?.stopRequestedAt,
    thread?.goal?.id, thread?.goal?.status, thread?.queueBlockReason, thread?.queuedTurns?.[0]?.id]);
}

export function checkBody(thread, action) {
  const run = thread?.liveRun;
  const scope = {workspaceId:thread?.workspaceId,worktreePath:thread?.worktreePath || "",
    queueIds:thread?.queuedTurns?.map(q=>q.id) || [],attemptId:run?.attemptId};
  if (action === "resume") {
    const id = thread?.queuedTurns?.[0]?.id;
    if (!id || thread.queueBlockReason !== "历史队列等待手动确认" || (thread.workflow && !run?.attemptId) || thread.goal?.status === "running" || needsCheck(run)) return null;
    return {...scope,resumeQueueId: id};
  }
  if (action === "check") return {check: true};
  const id = run?.turnId || run?.clientRequestId;
  if (!id || action !== "release" || (thread.workflow && !run?.attemptId) || thread.goal?.status === "running" || run.deliveryCheck || run.checkingDelivery || !(run.outcomeUnknown || run.status === "unknown")) return null;
  return {...scope, releaseTurnId: id, acceptRisk: true, acceptedAt: run.acceptedAt, clientRequestId: run.clientRequestId};
}

export function taskNotice(thread, formatTime) {
  const run = thread?.liveRun;
  const blocked = thread?.queueBlockReason;
  const count = thread?.queuedTurns?.length || 0;
  const unresolved = needsCheck(run);
  if (!unresolved && !blocked) return "";
  const when = run?.checkedAt || run?.lastCheckedAt;
  return [
    unresolved && (run.stopRequestedAt ? "正在停止，原端尚未确认" : "执行结果待核对"),
    blocked && !(unresolved && blocked === "等待原执行器确认停止") ? blocked : "后续任务暂缓",
    count && "本对话待执行 " + count + " 条",
    when && "最近核对 " + formatTime(when),
  ].filter(Boolean).join(" · ");
}

export function confirmRelease(thread, resume) {
  const dialog = document.createElement("dialog");
  dialog.className = "garden-dialog task-release";
  dialog.setAttribute("aria-labelledby", "release-heading");
  const form = document.createElement("form");
  form.method = "dialog";
  const heading = document.createElement("h2");
  heading.id = "release-heading";
  heading.textContent = resume ? "恢复此对话的历史队列？" : "放行此对话的后续任务？";
  const explanation = document.createElement("p");
  explanation.textContent = resume
    ? "队首将按原顺序进入执行。请先核对历史任务是否仍需执行。"
    : "原任务可能仍在写同一目录或处理外部操作。放行后，后续任务可能与它同时执行。原结果仍标为未知，不会重发原指令。";
  const scope = document.createElement("p");
  scope.dataset.i18nIgnore = "";
  scope.textContent = [thread.title, resume ? thread.queuedTurns[0].id : thread.liveRun.turnId || thread.liveRun.clientRequestId,
    thread.worktreePath, "排队 " + (thread.queuedTurns?.length || 0) + " 条"].filter(Boolean).join(" · ");
  const cancel = document.createElement("button");
  cancel.className = "garden-btn";
  cancel.autofocus = true;
  cancel.value = "cancel";
  cancel.textContent = "继续等待";
  const accept = document.createElement("button");
  accept.value = "accept";
  accept.className = "garden-btn is-danger";
  accept.textContent = resume ? "确认恢复队列" : "了解风险并放行";
  form.append(heading, explanation, scope, cancel, accept);
  dialog.append(form);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "accept");
    }, {once: true});
    dialog.showModal();
  });
}

export function addTaskActions(host, thread, request) {
  const add = (action, label) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "run-recover-btn";
    button.dataset.recover = action;
    button.textContent = label;
    button.addEventListener("click", () => request(action, thread));
    host.append(button);
  };
  if (needsCheck(thread?.liveRun) || thread?.workflow?.detailPending || thread?.queueBlockReason?.includes("飞书详情")) {
    add("check", "核对原任务");
    if (checkBody(thread, "release")) add("release", "人工放行");
  } else if (checkBody(thread, "resume")) {
    add("resume", "恢复历史队列");
  }
}

export function executionSummary(metrics) {
  const state = metrics.reason === "startRejected" ? "任务未启动" :
    ({unknown:"执行结果待核对",completed:"本轮已结束（未验收）",interrupted:"已中断",failed:"执行失败"})[metrics.status] || "执行结果待核对";
  const periods = [["排队",metrics.queueMs],["启动",metrics.startMs],["首次进度",metrics.firstProgressMs],
    ["执行",metrics.executionMs],["交付核验",metrics.verificationMs]];
  return {state, durations: periods.map(([label,ms]) => label + " " +
    (Number.isFinite(ms) && ms >= 0 ? (ms >= 1000 ? (ms/1000).toFixed(1) + " s" : ms + " ms") : "—")).join(" · ")};
}

export function executionDetails(turn) {
  const details = document.createElement("details");
  details.className = "source-execution";
  const summary = document.createElement("summary");
  const {state,durations} = executionSummary(turn.execution);
  summary.textContent = "执行记录 · " + state;
  const ids = document.createElement("div");
  ids.dataset.i18nIgnore = "";
  ids.textContent = [turn.clientRequestId,turn.execution.attemptId].filter(Boolean).join(" · ");
  details.append(summary,durations);
  const labels = {completed:"已完成", unused:"未采用", failed:"失败", interrupted:"已中断", unknown:"待核对"};
  for (const stage of turn.execution.stages || []) {
    const line = document.createElement("div");
    line.textContent = [stage.label, stage.model, labels[stage.status] || "待核对"].join(" · ");
    details.append(line);
  }
  details.append(ids);
  return details;
}
