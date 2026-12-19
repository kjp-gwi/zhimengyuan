// An explicitly partial response must never replace a client's complete collection.
export function activeSnapshot(rows, selected, cursor = "", limit = 30) {
  const pinned = [], archived = [];
  for (const row of rows) {
    const run = row.liveRun;
    if (!row.archived || row.id === selected || row.queueBlockReason || row.queuedTurns?.length ||
        row.workflow?.detailPending || row.goal?.status === "running" || row.goal?.status === "pending_review" ||
        row.consultation?.status === "unknown" || row.delivery?.status === "pending" ||
        run?.checkingDelivery || run?.outcomeUnknown || (run && run.status !== "completed")) pinned.push(row);
    else archived.push(row);
  }
  const offset = cursor ? archived.findIndex(t => t.id === cursor) + 1 : 0;
  if (cursor && !offset) return null;
  const page = archived.slice(offset,offset + limit);
  return {partial:true, threads:cursor ? page : pinned.concat(page), archivedRemaining:archived.length-offset-page.length,
    cursor:offset+page.length < archived.length ? page.at(-1)?.id || null : null};
}
