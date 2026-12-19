// Viewing or accepting an idea never starts a trial. Only the user's sent draft is evidence.
export function canTry(item, decision, threads, workspace) {
  return !!workspace && decision?.choice === "accept" && !!decision.fingerprint &&
    decision.id === item.id && decision.fingerprint === item.fingerprint &&
    !!decision.threadIds?.length && decision.threadIds.every(id =>
      threads.some(t => t.id === id && !t.archived && t.workspaceId === workspace));
}

function marker(decision) {
  return "【执梦园试用 " + decision.fingerprint + " · " + decision.at + "】";
}
export function trialDraft(decision) {
  return [marker(decision), "仅在当前对话做一次只读回放，不执行外部操作，不改共享技能或规则。",
    "试用步骤 · " + decision.trial, "反例 · " + decision.against, "停止条件 · " + decision.stop,
    "分别给出正例、反例、能否减少重复说明及对应依据。证据不足就停在草稿。"].join("\n");
}

export function trialUses(decision, threads, workspace) {
  if (!canTry(decision,decision,threads,workspace)) return [];
  const uses = [], seen = new Set();
  const stamp = new Date(decision.at).getTime();
  if (!Number.isFinite(stamp)) return [];
  for (const thread of threads) {
    if (thread.workspaceId !== workspace || thread.archived) continue;
    const turns = thread.turns || [];
    for (const turn of turns) {
      const id = turn.clientRequestId;
      if (turn.role !== "user" || !id || !turn.id || seen.has(id) || turn.quotedTurn || turn.attachments?.length ||
          !(new Date(turn.createdAt).getTime() >= stamp) || turn.content !== trialDraft(decision)) continue;
      seen.add(id);
      const run = thread.liveRun?.clientRequestId === id ? thread.liveRun : turn.execution;
      const interrupted = run?.status === "interrupted";
      const answer = turns.find(t => t.role === "assistant" && t.id && t.delivery?.turnId === t.id &&
        t.delivery.requestId === id && t.delivery.id);
      const delivery = answer?.delivery;
      const status = interrupted ? "interrupted" : run && (run.status !== "completed" || run.outcomeUnknown) ? "unknown"
        : delivery?.status || "unknown";
      uses.push({status, threadId:thread.id, requestId:id, turnId:turn.id, answerId:answer?.id, deliveryId:delivery?.id});
    }
  }
  return uses;
}
