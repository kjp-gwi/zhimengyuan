import {needsCheck} from "./task-controls.js";
/**
 * Pure thread attention/status classification helpers (ORCA-inspired fleet status).
 * Shared by public/app.js and unit tests.
 *
 * Status vocabulary (v2.23):
 *   running      — 正在执行
 *   failed       — 执行失败
 *   interrupted  — 已中断（不是成功）
 *   unknown      — 结果未知，待核对（不是成功）
 *   waiting      — 等待输入
 *   paused       — 已暂停，保留原任务
 *   checking     — 正在核验交付
 *   review       — 交付待核验 或 目标 pending_review
 *   rejected     — 交付被退回
 *   verified     — 交付核验通过
 *   confirmed    — 用户手动确认收件（不代表发布或验收）
 *   done         — 单轮已结束（尚未验收）
 *   idle         — 空对话
 *
 * Unread is an independent filter. Opening a thread cannot change its outcome.
 * "done" 只包含真正结束的对话（单轮结束、手动确认、验收通过），
 * 中断、未知、待核验、退回一律进入 attention。
 */

const RUNNING_RUN = new Set(["starting", "running", "inProgress"]);
const FAILED_RUN = new Set(["failed", "error"]);
const ATTENTION = new Set(["paused", "waiting", "failed", "interrupted", "unknown", "review", "rejected"]);
const DONE = new Set(["done", "verified", "confirmed"]);

/** Turn count that never lets a summary payload (turns: []) hide a real turnCount. */
export function effectiveTurnCount(thread) {
  const loaded = Array.isArray(thread?.turns) ? thread.turns.length : 0;
  const counted = Number(thread?.turnCount);
  return Number.isFinite(counted) && counted > loaded ? counted : loaded;
}

export function deliveryStatus(thread) {
  const s = thread?.delivery?.status;
  return s === "pending" || s === "verified" || s === "rejected" || s === "confirmed" ? s : "";
}

export function classifyThreadStatus(thread) {
  if (!thread || typeof thread !== "object") return "idle";
  const lr = thread.liveRun;
  const runStatus = lr && typeof lr.status === "string" ? lr.status : "";
  if (needsCheck(lr) || thread.workflow?.detailPending || thread.queueBlockReason === "历史队列等待手动确认" ||
      thread.queuedTurns?.[0]?.steerUncertain) return "unknown";
  if (lr?.deliveryCheck || lr?.checkingDelivery) return "checking";
  if (RUNNING_RUN.has(runStatus)) return "running";
  if (runStatus === "paused") return "paused";
  if (FAILED_RUN.has(runStatus)) return "failed";
  if (runStatus === "interrupted") return "interrupted";
  if (runStatus === "unknown") return "unknown";
  if (runStatus === "waiting") return "waiting";
  const delivery = deliveryStatus(thread);
  if (delivery === "pending") return "review";
  if (delivery === "rejected") return "rejected";
  if (thread.goal?.status === "pending_review") return "review";
  if (delivery === "verified") return "verified";
  if (delivery === "confirmed") return "confirmed";
  if (effectiveTurnCount(thread) > 0) return "done";
  return "idle";
}

export function isAttentionStatus(status) {
  return ATTENTION.has(status);
}

export function isDoneStatus(status) {
  return DONE.has(status);
}

export function matchesStatusFilter(thread, filter, unreadSet = null) {
  if (!filter || filter === "all") return true;
  const status = classifyThreadStatus(thread, unreadSet);
  if (filter === "unread") return !!unreadSet?.has(thread?.id);
  if (filter === "running") return status === "running" || status === "checking";
  if (filter === "attention") return ATTENTION.has(status);
  if (filter === "done") return DONE.has(status);
  if (filter === "verified") return status === "verified";
  return true;
}

export function countThreadStatuses(threads, unreadSet = null) {
  const counts = { all: 0, running: 0, attention: 0, done: 0 };
  for (const t of threads || []) {
    if (!t || t.archived) continue;
    counts.all += 1;
    const status = classifyThreadStatus(t, unreadSet);
    if (status === "running" || status === "checking") counts.running += 1;
    else if (ATTENTION.has(status)) counts.attention += 1;
    else if (DONE.has(status)) counts.done += 1;
  }
  return counts;
}

/** Subset of the "done" bucket that actually passed verification. */
export function countVerifiedThreads(threads, unreadSet = null) {
  let n = 0;
  for (const t of threads || []) {
    if (!t || t.archived) continue;
    if (classifyThreadStatus(t, unreadSet) === "verified") n += 1;
  }
  return n;
}

/**
 * Outcome of a run that just stopped being busy — used for the background
 * badge. Only a clean "completed" counts as ok; interrupted/unknown/missing are
 * never reported as success.
 */
export function runFinishOutcome(thread) {
  if (needsCheck(thread?.liveRun)) return "unknown";
  const s = thread?.liveRun?.status;
  if (s === "completed") return "completed";
  if (s === "failed" || s === "error") return "failed";
  if (s === "interrupted") return "interrupted";
  return "unknown";
}

export const FINISH_OUTCOME_LABELS = {
  completed: "本轮已结束（尚未验收）",
  failed: "任务执行失败",
  interrupted: "任务已中断",
  unknown: "结果未知，待核对",
};

export const STATUS_LABELS = {
  running: "运行中",
  failed: "执行失败",
  interrupted: "已中断",
  unknown: "结果未知",
  waiting: "等待输入",
  checking: "核验中",
  paused: "已暂停",
  review: "待核验",
  rejected: "已退回",
  verified: "验收通过",
  confirmed: "已手动确认",
  done: "单轮结束",
  idle: "空对话",
};

/**
 * Unread bookkeeping. Returns the next busy-id set and mutates `unread`:
 *  - a thread that was busy and now is not (and is not the active one) becomes unread;
 *  - a thread that is busy again, archived, or deleted is no longer unread;
 *  - the active thread is never unread.
 */
export function updateUnreadThreads({ threads, unread, prevBusy, activeId, isBusy }) {
  const nextBusy = new Set();
  const present = new Set();
  for (const t of threads || []) {
    if (!t || !t.id) continue;
    present.add(t.id);
    if (isBusy(t.liveRun)) {
      nextBusy.add(t.id);
      unread.delete(t.id);
    } else if (prevBusy.has(t.id) && t.id !== activeId && !t.archived) {
      unread.add(t.id);
    }
    if (t.archived) unread.delete(t.id);
  }
  for (const id of [...unread]) {
    if (!present.has(id)) unread.delete(id);
  }
  if (activeId) unread.delete(activeId);
  return nextBusy;
}
