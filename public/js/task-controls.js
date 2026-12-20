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
    if (!id || !["历史队列等待手动确认","任务未启动，后续队列等待手动确认"].includes(thread.queueBlockReason) || (thread.workflow && !run?.attemptId) || thread.goal?.status === "running" || needsCheck(run)) return null;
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
    : "原任务可能仍在写同一目录或处理外部操作。放行后，后续任务可能与它同时执行。原结果仍标为未知，不会重发原指令。普通对话会在新执行会话中继续，保留聊天记录。";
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

const stageLabels = {completed:"已完成", unused:"未采用", failed:"失败", interrupted:"已中断", unknown:"待核对"};
const queueHint = "执行位置可用后会自动开始，无需重复发送。";
const syncHint = "状态同步暂时中断，正在重新连接；任务不会重复提交";
const joinStatus = (...parts) => parts.filter(Boolean).join(" · ");

// The lead stays "starting" throughout delegation. Only its active stage
// can report the assistant's state. A stale stage must never mask a stop.
export function runProgress(thread) {
  const run = thread.liveRun;
  const {status, stages} = run;
  const fixed = (label, detail = label) => ({label, detail, hint:detail, queued:false, active:false});
  if (needsCheck(run)) return fixed("结果待核对");
  if (run.deliveryCheck || run.checkingDelivery) return fixed("核验中");
  if (status === "paused") return fixed("已暂停");
  if (status === "waiting") return fixed("等待输入");
  if (status === "completed") return fixed("工作步骤 · 已完成", "本轮已结束（未验收）");
  if (status === "failed") return run.startRejected ? fixed("任务未启动") : fixed("工作步骤 · 失败", "执行失败");
  if (status === "interrupted") return fixed("工作步骤 · 已中断", "已中断");
  if (!["starting","running","inProgress"].includes(status)) return fixed("正在核对任务状态");

  const last = stages?.at(-1);
  const stage = status === "starting" && !run.turnId && last?.status === "running" ? last : null;
  const phase = stage && (stage.phase || run.assistantRun?.status);
  const syncing = run.connectionError || phase === "syncing";
  const queued = !syncing && !!(run.waitingForSlot || stage?.phase === "queued");
  const history = stages?.filter(s => stageLabels[s.status]).map(s => joinStatus(s.label, stageLabels[s.status])) || [];
  const progress = (label, detail, hint) => ({
    label, detail, hint:[...history,hint].filter(Boolean).join("  /  "), queued, active:true,
    stage:stage?.label, stageStartedAt:stage?.startedAt
  });
  if (syncing) return progress(joinStatus(stage?.label,"正在同步状态"),syncHint,syncHint);
  if (queued) return progress(joinStatus(stage?.label,"等待执行"),joinStatus(stage?.label,stage?.model,"等待执行"),queueHint);
  if (stage) {
    const state = phase === "starting" ? "正在启动" : "执行中";
    const detail = joinStatus(stage.label,stage.model,state);
    return progress(joinStatus(stage.label,state),detail,detail);
  }
  if (status === "starting") {
    if (last && run.assistantRun) return progress("正在汇总分工结果","正在汇总分工结果","");
    if (last) return progress("正在启动主模型",joinStatus("正在启动主模型",thread.activeModel),"正在启动主模型");
    if (stages && !run.submittedAt) return progress("准备自动分工","准备自动分工","准备自动分工");
    return progress("正在连接执行器","","已发送，正在连接执行器…");
  }
  return progress("执行中",last ? joinStatus("主模型执行",thread.activeModel) : "","等待执行器返回步骤…");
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
  for (const stage of turn.execution.stages || []) {
    const line = document.createElement("div");
    line.textContent = [stage.label, stage.model, stageLabels[stage.status] || "待核对"].join(" · ");
    details.append(line);
  }
  details.append(ids);
  return details;
}
