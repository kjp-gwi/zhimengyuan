// The base belongs to one EventSource connection. Keep only the last window,
// apart from mutable UI state. No previous connection can supply missing data.
export function createWindowReader() {
  let base;
  return payload => {
    const { thread, windowKey, reuseWindow } = payload;
    if (!windowKey) return thread;
    if (reuseWindow) {
      if (!base || base.key !== windowKey || base.id !== thread.id)
        throw new Error("会话窗口已过期");
      return { ...thread, turns: structuredClone(base.turns) };
    }
    if (!Array.isArray(thread.turns)) throw new Error("缺少会话窗口");
    base = { key: windowKey, id: thread.id, turns: structuredClone(thread.turns) };
    return thread;
  };
}
