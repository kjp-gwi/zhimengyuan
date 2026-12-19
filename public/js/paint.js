// State and receipts are applied synchronously. Only coalesce redundant paints.
export function progressOnly(before, after) {
  const run = after?.liveRun;
  if (!before || run?.status !== "running" || !run.turnId || !Array.isArray(run.items)) return false;
  const prev = before.liveRun;
  if (!prev || prev.status !== run.status || prev.turnId !== run.turnId || prev.clientRequestId !== run.clientRequestId ||
      prev.provider !== run.provider || prev.threadId !== run.threadId || prev.attemptId !== run.attemptId ||
      run.stopRequestedAt || run.outcomeUnknown || run.error || run.connectionError || run.waitingForSlot ||
      run.deliveryCheck || run.checkingDelivery || after.queueBlockReason || after.queuedTurns?.length ||
      before.queuedTurns?.length || after.workflow || after.delivery || after.goal || after.consultation) return false;
  const old = prev.items?.at(-1), current = run.items.at(-1);
  return !!current?.id && current.id === old?.id && current.type === "agentMessage" && old.type === current.type &&
    prev.items.length === run.items.length && before.turns?.length === after.turns?.length &&
    before.turns?.at(-1)?.id === after.turns?.at(-1)?.id;
}

export function createPaintQueue({schedule, cancel, render}) {
  const dirty = new Set();
  let handle = null;
  function flush() {
    handle = null;
    const ids = new Set(dirty);
    dirty.clear();
    render(ids);
  }
  return (id, defer) => {
    dirty.add(id);
    if (defer) {
      if (handle === null) handle = schedule(flush);
    } else {
      if (handle !== null) cancel(handle);
      flush();
    }
  };
}
