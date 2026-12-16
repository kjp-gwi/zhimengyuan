function normalizeSnippetText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

export function buildSnippet(text, query, radius = 32) {
  const clean = normalizeSnippetText(text);
  if (!clean) return "";
  const lower = clean.toLowerCase();
  const qLower = String(query || "").trim().toLowerCase();
  if (!qLower) return clean.slice(0, radius * 2);
  const idx = lower.indexOf(qLower);
  if (idx < 0) return "";
  const start = Math.max(0, idx - radius);
  const end = Math.min(clean.length, idx + qLower.length + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

export function searchThreads(threads, rawQuery, options = {}) {
  const query = String(rawQuery || "").trim();
  const workspaceId = options.workspaceId ? String(options.workspaceId) : "";
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.min(options.limit, 200) : 80;
  if (!query) {
    return { query: "", results: [] };
  }
  const qLower = query.toLowerCase();
  const titleHits = [];
  const contentHits = [];

  for (const thread of Array.isArray(threads) ? threads : []) {
    if (!thread || !thread.id) continue;
    if (workspaceId && thread.workspaceId !== workspaceId) continue;

    const title = String(thread.title || "");
    const provider = String(thread.activeProvider || "");
    const titleMatched = title.toLowerCase().includes(qLower) || provider.toLowerCase().includes(qLower);

    let snippet = "";
    let matchCount = 0;
    const matchedTurnIds = [];
    const turns = Array.isArray(thread.turns) ? thread.turns : [];
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (!turn || typeof turn.content !== "string" || !turn.content) continue;
      if (turn.content.toLowerCase().includes(qLower)) {
        matchCount += 1;
        if (turn.id && matchedTurnIds.length < 50) {
          matchedTurnIds.push(turn.id);
        }
        if (!snippet) {
          snippet = buildSnippet(turn.content, query);
        }
      }
    }
    matchedTurnIds.reverse();

    if (!titleMatched && matchCount === 0) continue;

    const entry = {
      threadId: thread.id,
      matchType: titleMatched ? "title" : "content",
      snippet,
      matchCount,
      matchedTurnIds,
      pinned: Boolean(thread.pinned),
      updatedAt: String(thread.updatedAt || thread.createdAt || ""),
    };
    if (titleMatched) titleHits.push(entry);
    else contentHits.push(entry);
  }

  const sortByRecency = (a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  };
  titleHits.sort(sortByRecency);
  contentHits.sort(sortByRecency);

  const results = [...titleHits, ...contentHits].slice(0, limit).map(({ pinned, updatedAt, ...rest }) => rest);
  return { query, results };
}
