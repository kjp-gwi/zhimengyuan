// 决定投影、14 天结局账本与个人考卷：全部复用现有 thread.decisions / thread.delivery，零新表。
import fs from "node:fs/promises";
import path from "node:path";
import { redactSecrets } from "./delivery.mjs";

export const OUTCOME_STATUSES = ["held", "reverted", "reworked"];
const ALLOWED_TARGETS = new Set(["AGENTS.md", "CLAUDE.md"]);
const START_MARK = "<!-- zhimengyuan:decisions:start -->";
const END_MARK = "<!-- zhimengyuan:decisions:end -->";
const DAY_MS = 86_400_000;

/** 收集同工作区未归档对话中所有未被取代的有效固定决定。 */
export function collectActiveDecisions(threads, workspaceId) {
  const out = [];
  for (const t of threads || []) {
    if (t?.archived || !workspaceId || t.workspaceId !== workspaceId) continue;
    for (const d of t.decisions || []) {
      if (!d || d.next || !String(d.text || "").trim()) continue;
      out.push({
        id: d.id,
        threadId: t.id,
        title: String(t.title || "未命名对话").slice(0, 80),
        version: d.version || 1,
        text: String(d.text).trim(),
        createdAt: d.createdAt || t.updatedAt || "",
      });
    }
  }
  return out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

function formatManagedBlock(items) {
  const lines = [
    START_MARK,
    "## 执梦园固定决定（自动投影，请勿手工修改此区块）",
    "",
  ];
  if (!items.length) {
    lines.push("_当前工作区暂无有效固定决定。_");
  } else {
    for (const d of items) {
      const oneLine = d.text.replace(/\s+/g, " ").slice(0, 400);
      lines.push(`- **[${d.title} · v${d.version}]** ${oneLine}`);
    }
  }
  lines.push("", END_MARK);
  return lines.join("\n");
}

/** 将有效固定决定幂等投影到工作区根目录的 AGENTS.md / CLAUDE.md 受管区块，不动区块外内容。 */
export async function projectDecisionsToFile(workspaceRoot, targetName, items) {
  if (!ALLOWED_TARGETS.has(targetName)) {
    throw Object.assign(new Error(`仅支持投影到 AGENTS.md 或 CLAUDE.md，拒绝: ${targetName}`), { statusCode: 400 });
  }
  const realRoot = await fs.realpath(workspaceRoot);
  const fullPath = path.resolve(realRoot, targetName);
  if (path.dirname(fullPath) !== realRoot) {
    throw Object.assign(new Error("目标路径越界"), { statusCode: 400 });
  }
  let existing = "";
  try {
    const st = await fs.lstat(fullPath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`拒绝写入符号链接文件: ${targetName}`), { statusCode: 400 });
    }
    existing = await fs.readFile(fullPath, "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }

  const block = formatManagedBlock(items);
  const startIdx = existing.indexOf(START_MARK);
  const endIdx = existing.indexOf(END_MARK);
  let next;
  if (startIdx >= 0 && endIdx > startIdx) {
    next = existing.slice(0, startIdx) + block + existing.slice(endIdx + END_MARK.length);
  } else if (existing.trim()) {
    next = existing.replace(/\s*$/, "\n\n") + block + "\n";
  } else {
    next = block + "\n";
  }
  if (next !== existing) await fs.writeFile(fullPath, next, "utf8");
  return { file: targetName, count: items.length, changed: next !== existing };
}

/** 在现有交付上登记 14 天结局（held / reverted / reworked），零新表。 */
export function recordOutcome(thread, { deliveryId, status, note = "", addToExam }, now = new Date()) {
  if (!OUTCOME_STATUSES.includes(status)) {
    return { ok: false, statusCode: 400, error: "结局状态必须为 held、reverted 或 reworked" };
  }
  const targetId = deliveryId || thread?.delivery?.id;
  const targets = [];
  if (thread?.delivery && (!targetId || thread.delivery.id === targetId)) targets.push(thread.delivery);
  for (const turn of thread?.turns || []) {
    if (turn?.delivery && (!targetId || turn.delivery.id === targetId)) targets.push(turn.delivery);
  }
  if (!targets.length) {
    return { ok: false, statusCode: 404, error: "未找到对应的交付记录" };
  }
  const outcome = {
    status,
    note: String(note || "").trim().slice(0, 300),
    addToExam: addToExam === undefined ? status !== "held" : Boolean(addToExam),
    recordedAt: now.toISOString(),
  };
  for (const d of targets) d.outcome = { ...outcome };
  return { ok: true, deliveryId: targets[0].id, outcome };
}

function collectDeliveries(threads, workspaceId = "") {
  const rows = [];
  for (const t of threads || []) {
    if (t?.archived) continue;
    if (workspaceId && t.workspaceId !== workspaceId) continue;
    const seen = new Set();
    const list = [];
    if (t.delivery) list.push({ d: t.delivery, turn: (t.turns || []).find((x) => x.id === t.delivery.turnId) });
    for (const turn of t.turns || []) {
      if (turn?.role === "assistant" && turn.delivery) list.push({ d: turn.delivery, turn });
    }
    for (const { d, turn } of list) {
      const key = d.id || turn?.id || "latest";
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ thread: t, delivery: d, turn });
    }
  }
  return rows;
}

/** 汇总各执行端真实返工率与 14 天到期回看队列。 */
export function summarizeLedger(threads, now = Date.now(), { dueDays = 14, workspaceId = "" } = {}) {
  const byProvider = {};
  const dueReview = [];
  const rows = collectDeliveries(threads, workspaceId);
  for (const { thread, delivery, turn } of rows) {
    const provider = String(turn?.provider || thread.activeProvider || (thread.source === "hook" ? "hook" : "unknown"));
    const outcome = delivery.outcome;
    if (outcome?.status && OUTCOME_STATUSES.includes(outcome.status)) {
      const bucket = (byProvider[provider] ||= { total: 0, held: 0, reverted: 0, reworked: 0, reworkRate: 0 });
      bucket.total += 1;
      bucket[outcome.status] += 1;
    } else if (["confirmed", "verified", "pending"].includes(delivery.status)) {
      const ts = Date.parse(delivery.reviewedAt || delivery.updatedAt || thread.updatedAt || "");
      const ageDays = Number.isFinite(ts) ? Math.floor((now - ts) / DAY_MS) : 0;
      if (ageDays >= dueDays) {
        dueReview.push({
          threadId: thread.id,
          deliveryId: delivery.id,
          title: String(thread.title || "未命名对话").slice(0, 80),
          provider,
          ageDays,
          verdict: delivery.checks?.verdict || null,
          summary: String(delivery.summary || "").slice(0, 120),
        });
      }
    }
  }
  for (const b of Object.values(byProvider)) {
    b.reworkRate = b.total ? Number((((b.reverted + b.reworked) / b.total) * 100).toFixed(1)) : 0;
  }
  dueReview.sort((a, b) => b.ageDays - a.ageDays);
  return { byProvider, dueReview: dueReview.slice(0, 20), dueCount: dueReview.length };
}

/** 导出可机器重放的脱敏个人考卷（自动收录打回、返工、回退、tainted/failed 交付）。 */
export function buildPersonalExam(threads, workspaces = [], { workspaceId = "", now = new Date() } = {}) {
  const wsMap = new Map((workspaces || []).map((w) => [w.id, w]));
  const rows = collectDeliveries(threads, workspaceId);
  const cases = [];
  for (const { thread, delivery, turn } of rows) {
    const verdict = delivery.checks?.verdict || null;
    const outcome = delivery.outcome || null;
    const qualify = Boolean(
      outcome?.addToExam ||
      outcome?.status === "reverted" ||
      outcome?.status === "reworked" ||
      delivery.status === "rejected" ||
      verdict === "tainted" ||
      verdict === "failed"
    );
    if (!qualify) continue;
    const userTurn = (thread.turns || []).find((x) => x.role === "user" && (
      (delivery.requestId && x.clientRequestId === delivery.requestId) || true
    ));
    const ws = wsMap.get(thread.workspaceId);
    cases.push({
      examId: `exam-${thread.id}-${delivery.id || cases.length + 1}`,
      threadId: thread.id,
      deliveryId: delivery.id || null,
      title: redactSecrets(String(thread.title || "未命名对话").slice(0, 120)),
      workspaceId: thread.workspaceId || null,
      provider: String(turn?.provider || thread.activeProvider || "unknown"),
      recordedAt: outcome?.recordedAt || delivery.updatedAt || thread.updatedAt || "",
      prompt: redactSecrets(String(userTurn?.content || thread.title || "").slice(0, 1200)),
      baseTree: delivery.checks?.baseTree || null,
      headTree: delivery.checks?.headTree || null,
      changedFiles: (delivery.checks?.files || []).slice(0, 40),
      checkCommand: typeof ws?.checkCommand === "string" ? ws.checkCommand : "",
      verdict,
      deliveryStatus: delivery.status,
      outcome: outcome ? { status: outcome.status, note: redactSecrets(outcome.note || "") } : null,
      failureReason: redactSecrets(String(delivery.checks?.reason || (delivery.missing || []).join("；") || "").slice(0, 300)),
    });
  }
  const ledger = summarizeLedger(threads, now.getTime(), { workspaceId });
  return {
    version: 1,
    exportedAt: now.toISOString(),
    count: cases.length,
    byProvider: ledger.byProvider,
    cases,
  };
}
