// Normal-mode → Hermes workflow handoff helpers (pure, no I/O).

const SEQ_WORDS = /然后|接着|之后|最后|并且|同时|分别|以及|第[一二三四五六七八九十\d]+步|另外|再把|再去|顺便/g;

/** Cheap zero-token check: does this message look like a multi-step task worth planning? */
export function looksLikeLargeTask(text) {
  const s = String(text || "").trim();
  if (s.length >= 400) return true;
  const listItems = s.split("\n").filter((l) => /^\s*(\d+[.、)）]|[-*•]|[一二三四五六七八九十]+[、.])\s*\S/.test(l)).length;
  if (listItems >= 3) return true;
  if (s.length < 40) return false;
  const seq = (s.match(SEQ_WORDS) || []).length;
  return s.length >= 50 && seq >= 2;
}

/** Decide whether a Hermes plan is worth suggesting over a single model. */
export function planWorthSuggesting(steps) {
  const list = Array.isArray(steps) ? steps : [];
  if (list.length >= 3) return true;
  const providers = new Set(list.map((s) => s?.providerId).filter(Boolean));
  return list.length >= 2 && providers.size >= 2;
}

/** Build the workflow task from a normal thread: user note + recent conversation context. */
export function buildWorkflowHandoffTask(thread, note, { maxTurns = 8, perTurn = 1500, total = 12000 } = {}) {
  const turns = (Array.isArray(thread?.turns) ? thread.turns : [])
    .filter((t) => (t.role === "user" || t.role === "assistant") && String(t.content || "").trim());
  const recent = turns.slice(-maxTurns);
  const label = (t) => (t.role === "user" ? "用户" : `${t.provider || "模型"}${t.model ? `/${t.model}` : ""}`);
  let ctx = recent.map((t) => {
    const c = String(t.content).trim();
    return `[${label(t)}]\n${c.length > perTurn ? `${c.slice(0, perTurn)}…（已截断）` : c}`;
  }).join("\n\n");
  if (ctx.length > total) ctx = `…（更早内容已省略）\n${ctx.slice(-total)}`;
  const head = String(note || "").trim() || "请接手并完成下面对话中尚未完成的任务。";
  const title = String(thread?.title || "").trim();
  return `${head}\n\n---\n以下是从普通对话「${title}」转交过来的上下文（最近 ${recent.length} 条）：\n\n${ctx}`;
}
