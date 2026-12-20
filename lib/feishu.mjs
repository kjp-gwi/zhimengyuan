// Feishu card notifications. The card states exactly one truthful outcome; "done" is never claimed without verified delivery.
const OUTCOMES = {
  single: { title: "💬 单轮回复已结束", template: "blue", hint: "本轮执行已结束（未涉及需核验的交付物）" },
  pending_review: { title: "🟡 执行结束 · 交付待核验", template: "orange", hint: "产物未能全部程序核验，请在工作台确认或退回" },
  verified: { title: "✅ 交付已核验", template: "green", hint: "产物已独立读回并核验" },
  confirmed: { title: "✅ 已由用户确认", template: "green", hint: "" },
  rejected: { title: "↩️ 已由用户退回", template: "grey", hint: "" },
  max_rounds: { title: "⏹ 目标达到最大轮次 · 未完成", template: "orange", hint: "目标未被核验完成" },
  interrupted: { title: "⏸ 任务已中断", template: "grey", hint: "" },
  failed: { title: "❌ 任务执行失败", template: "red", hint: "" },
};

/** Map a thread snapshot to one outcome key. Execution state (liveRun) and delivery state (thread.delivery) are kept separate. */
export function describeOutcome(thread) {
  const live = thread?.liveRun;
  const run = live?.status;
  if (run === "failed") return "failed";
  if (run === "interrupted") return "interrupted";
  // A Hermes run keeps the previous local run's clientRequestId in liveRun (spread), so it is identified by runId only.
  const hermesRunId = live?.hermesRunId || "";
  const requestId = hermesRunId ? "" : String(live?.clientRequestId || "");
  // Goal verdicts only describe that goal's own rounds; a later ordinary reply never inherits them.
  // (Legacy goal objects without an id keep the old behaviour.)
  const goalRound = Boolean(thread?.goal && (!thread.goal.id || (requestId && requestId.startsWith(`goal-${thread.goal.id}-`))));
  if (goalRound && thread.goal.status === "max_rounds") return "max_rounds";
  if (goalRound && thread.goal.status === "pending_review") return "pending_review";
  const d = thread?.delivery;
  // Only a delivery belonging to this exact request/run describes this event (no stale cross-round conclusions).
  const current = d && (hermesRunId ? Boolean(d.runId) && d.runId === hermesRunId : Boolean(d.requestId) && d.requestId === requestId);
  if (current) return d.status === "verified" ? "verified" : d.status === "pending" ? "pending_review" : d.status;
  return "single";
}

export function buildFeishuCard(thread, outcome, summaryText = "", baseUrl = "") {
  const meta = OUTCOMES[outcome] || OUTCOMES.single;
  const d = thread?.delivery;
  const lines = [`**对话**：\`${thread.id}\``];
  if (meta.hint) lines.push(`**状态**：${meta.hint}`);
  if (d && ["pending_review", "verified", "confirmed", "rejected"].includes(outcome)) {
    lines.push(`**交付核验**：${d.summary}`);
    if (d.missing?.length) lines.push(`**待核验项**：\n${d.missing.slice(0, 5).map((m) => `- ${m}`).join("\n")}`);
  }
  const body = String(summaryText || "");
  lines.push(`**最近回复摘要**：\n${body ? body.slice(0, 2000) : (baseUrl ? "点击下方按钮查看完整执行记录" : "请在工作台查看完整执行记录")}${body.length > 2000 ? "…\n\n*(完整内容请在工作台查看)*" : ""}`);
  return {
    msg_type: "interactive",
    card: {
      header: { title: { tag: "plain_text", content: `${meta.title} · ${thread.title || thread.id}` }, template: meta.template },
      elements: [
        { tag: "markdown", content: lines.join("\n") },
        ...(baseUrl ? [{ tag: "action", actions: [{ tag: "button", text: { tag: "plain_text", content: "打开工作台查看详情" }, type: "primary", url: `${baseUrl}/?${new URLSearchParams({ thread: thread.id, from: "feishu" })}` }] }] : []),
      ],
    },
  };
}

export function createFeishuNotifier({ webhookUrl, publicBaseUrl, fetchImpl = globalThis.fetch }) {
  const baseUrl = String(publicBaseUrl || "").replace(/\/+$/, "");
  const sent = new Set();
  /** key dedupes one event (e.g. requestId/runId + outcome) so retries and refreshes never double-report. */
  return async function notifyFeishuTaskEvent(thread, outcome, summaryText = "", key = "") {
    if (!webhookUrl || !thread?.id) return false;
    const dedupe = `${thread.id}|${key || outcome}|${outcome}`;
    if (sent.has(dedupe)) return false;
    sent.add(dedupe);
    if (sent.size > 2000) sent.delete(sent.values().next().value);
    try {
      await fetchImpl(webhookUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildFeishuCard(thread, outcome, summaryText, baseUrl)) });
      return true;
    } catch {
      return false; // best effort
    }
  };
}
