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

export function initialThreadId(threads, workspaceId, requestedId, mobile) {
  if (requestedId && threads.some(t => t.id === requestedId)) return requestedId;
  if (mobile) return null;
  const pickMostRecent = (list) => {
    if (!list.length) return null;
    return [...list].sort((a, b) => {
      const ta = Date.parse(a.updatedAt || a.lastTurnAt || a.createdAt || "") || 0;
      const tb = Date.parse(b.updatedAt || b.lastTurnAt || b.createdAt || "") || 0;
      return tb - ta;
    })[0];
  };
  const activeWsUnarchived = threads.filter(
    (t) => !t.archived && (!workspaceId || t.workspaceId === workspaceId)
  );
  const chosen =
    pickMostRecent(activeWsUnarchived) ||
    pickMostRecent(threads.filter((t) => !t.archived)) ||
    pickMostRecent(threads);
  return chosen?.id || null;
}
