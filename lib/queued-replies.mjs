// Older clients handed requests to the agent without receiving its next turn ID.
// Require a known parent and an exact, contiguous sequence in the same session.
export function replyGroups(thread) {
  const groups = [];
  if (!thread || thread.archived) return groups;
  let pending = [];
  for (const turn of thread.turns || []) {
    if (turn.role === "user" && turn.executorQueued && turn.queueId) {
      pending.push(turn);
      continue;
    }
    // A later user request may have switched native sessions. Only the earlier
    // assistant receipt can identify the session that owned this queue.
    if (pending.length && turn.role === "assistant" && turn.id && turn.nativeThreadId &&
        ["claude", "agy"].includes(turn.provider) &&
        pending.every(t => t.provider === turn.provider && Date.parse(t.createdAt) <= Date.parse(turn.createdAt))) {
      const next = pending.find(t => t.followupStatus !== "completed");
      if (next && (!next.followupStatus || next.followupStatus === "inProgress")) {
        groups.push({ parentId: turn.id, provider: turn.provider, threadId: turn.nativeThreadId,
          until: Date.parse(turn.createdAt) + 86400000, pending });
      }
    }
    pending = [];
  }
  return groups;
}

export function reconcileReplies(thread, native, parentId) {
  const group = replyGroups(thread).find(g => g.parentId === parentId && g.threadId === native?.id);
  if (!group) return false;
  const { pending } = group;
  const turns = native.turns || [];
  const parent = turns.findIndex(t => t.id === parentId);
  if (parent < 0 || turns[parent].status !== "completed") return false;
  const insertAt = thread.turns.findIndex(t => t.id === parentId) + 1;
  let changed = false;
  for (const [index, message] of pending.entries()) {
    const turn = turns[parent + index + 1];
    if (!turn?.id || turn.id === parentId || message.quotedTurn || message.attachments?.length) break;
    const input = turn.items?.find(i => i.type === "userMessage")?.content;
    if (input?.length !== 1 || input[0].type !== "text" || input[0].text !== message.content ||
        !(turn.createdAt >= Math.floor(Date.parse(message.createdAt) / 1000))) break;
    if (message.followupId && message.followupId !== turn.id) break;
    const status = turn.outcomeUnknown ? "unknown" : turn.status;
    if (!["inProgress", "completed", "failed", "interrupted", "unknown"].includes(status)) break;
    if (message.followupStatus !== status) {
      message.followupId = turn.id;
      message.followupStatus = status;
      changed = true;
    }
    if (status !== "completed") break;
    if (!thread.turns.some(t => t.id === turn.id)) {
      const content = turn.items.filter(i => i.type === "agentMessage").map(i => i.text || "").join("\n").trim();
      thread.turns.splice(insertAt + index, 0, { id: turn.id, role: "assistant", provider: message.provider, model: message.model,
        nativeThreadId: native.id, content: content || "任务已结束，未返回文本回复。",
        createdAt: new Date((turn.updatedAt || turn.createdAt) * 1000).toISOString() });
      changed = true;
    }
  }
  return changed;
}

export function replyDeadline(thread) {
  return Math.max(...replyGroups(thread).map(g => g.until));
}
