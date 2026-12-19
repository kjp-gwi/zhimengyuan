import { createHash } from "node:crypto";

// Old clients and readers of expanded history require complete snapshots.
// Keep queues, approvals, errors and delivery records intact in either view.
export function eventFrames(type, payload, recentOnly = false) {
  const encode = data => "event: " + type + "\ndata: " + JSON.stringify(data) + "\n\n";

  const t = payload?.thread;
  if (type !== "thread.updated" || !Array.isArray(t?.turns) || t.turns.length <= 30)
    { const full = encode(payload); return { full, recent: full }; }
  const full = recentOnly ? undefined : encode(payload);
  const turns = t.turns.slice(-30);
  const windowKey = createHash("sha256").update(JSON.stringify([t.id, turns])).digest("hex");
  const thread = { ...t, turns, turnCount: t.turns.length, hasMoreTurns: true, turnsLoaded: true };
  const recent = encode({ ...payload, thread, windowKey });
  const reuse = encode({ ...payload, thread: { ...thread, turns: undefined }, windowKey, reuseWindow: true });
  return { full, recent, reuse, windowKey };
}

export function selectFrame(view, frames) {
  if (!view.recent) return frames.full;
  if (!frames.windowKey || !view.reuse) return frames.recent;
  if (view.key === frames.windowKey) return frames.reuse;
  view.key = frames.windowKey;
  return frames.recent;
}

// Never queue an unbounded sequence of snapshots behind a stalled reader.
// A disconnected client re-reads the authoritative state on reconnect.
export function sendFrame(client, frame) {
  if (client.destroyed || client.writableEnded) return false;
  if (client.writableLength > 0 && client.writableLength + Buffer.byteLength(frame) > 1024 * 1024) {
    client.destroy();
    return false;
  }
  client.write(frame);
  return true;
}
