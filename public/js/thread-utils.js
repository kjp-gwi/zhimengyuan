export function threadTurns(t) {
  return Array.isArray(t?.turns) ? t.turns : [];
}

export function threadTurnCount(t) {
  const loaded = Array.isArray(t?.turns) ? t.turns.length : 0;
  return typeof t?.turnCount === "number" ? Math.max(loaded, t.turnCount) : loaded;
}

export function lastTaskCompletedAt(thread) {
  if (!thread) return null;
  const turns = threadTurns(thread);
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role === "assistant" && turns[i]?.createdAt) {
      return turns[i].createdAt;
    }
  }
  return thread.lastAssistantAt || thread.updatedAt || thread.createdAt || null;
}

export function compactQuotePreview(content) {
  return String(content || "").replace(/\s+/g, " ").trim().slice(0, 120);
}
