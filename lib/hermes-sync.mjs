import crypto from "node:crypto";

const VALID_ROLES = new Set(["user", "assistant", "system"]);
const VALID_STATUSES = new Set(["starting", "running", "completed", "failed", "interrupted"]);

function shortHash(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 8);
}

function buildTitle(rawTitle, messages) {
  const firstUser = messages.find((m) => m.role === "user" && m.content);
  const base = String(rawTitle || firstUser?.content || "(Hermes 飞书任务)").trim().replace(/\s+/g, " ");
  if (!base) return "📨 (Hermes 飞书任务)";
  return base.startsWith("📨") ? base.slice(0, 32) : `📨 ${base.slice(0, 28)}`;
}

function normalizeMessages(payload, fallbackProvider, fallbackModel, now) {
  const rawList = Array.isArray(payload?.messages)
    ? payload.messages
    : payload?.message && typeof payload.message === "object"
      ? [payload.message]
      : [];
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const role = VALID_ROLES.has(item.role) ? item.role : "user";
    const content = String(item.content ?? "").trim();
    if (!content) continue;
    const externalId = item.id ? String(item.id).trim() : "";
    out.push({
      id: externalId || `turn-hm-${crypto.randomBytes(4).toString("hex")}`,
      externalMessageId: externalId || undefined,
      role,
      provider: String(item.provider || fallbackProvider || "hermes").trim(),
      model: item.model ? String(item.model).trim() : (fallbackModel || undefined),
      content,
      createdAt: item.createdAt ? String(item.createdAt) : now,
      update: Boolean(item.update),
    });
  }
  return out;
}

/**
 * Upserts a Hermes-initiated conversation (e.g. from the test Feishu channel) into WebUI store.
 * - New conversationKey -> creates a new thread at the top of store.threads.
 * - Existing conversationKey -> appends follow-up messages into the same thread (idempotent by message id)
 *   and bubbles the thread to the top of the conversation list.
 */
export function upsertHermesSyncThread(store, payload, { defaultProvider = "claude", defaultModel = "claude-sonnet-4-6" } = {}) {
  const conversationKey = String(payload?.conversationKey || payload?.threadKey || "").trim();
  if (!conversationKey) {
    return { error: "conversationKey is required", statusCode: 400 };
  }

  const now = new Date().toISOString();
  const source = String(payload?.source || "hermes-feishu").trim() || "hermes-feishu";
  const msgProvider = String(payload?.provider || "hermes").trim() || "hermes";
  const msgModel = payload?.model ? String(payload.model).trim() : undefined;
  const messages = normalizeMessages(payload, msgProvider, msgModel, now);

  store.threads ||= [];
  let thread = store.threads.find(
    (t) => t.externalSync?.conversationKey === conversationKey || t.workflow?.threadKey === conversationKey,
  );
  let created = false;

  if (!thread) {
    let id = `th-hm-${shortHash(conversationKey)}`;
    if (store.threads.some((t) => t.id === id)) {
      id = `th-hm-${crypto.randomBytes(4).toString("hex")}`;
    }
    const createdAt = messages[0]?.createdAt || now;
    thread = {
      id,
      workspaceId: payload?.workspaceId || store.workspaces?.[0]?.id,
      title: buildTitle(payload?.title, messages),
      activeProvider: defaultProvider,
      activeModel: defaultModel,
      createdAt,
      updatedAt: now,
      externalSync: {
        source,
        conversationKey,
        createdAt,
        updatedAt: now,
      },
      turns: [],
      liveRun: {
        status: "running",
        provider: "hermes",
        acceptedAt: createdAt,
        updatedAt: now,
        items: [],
      },
    };
    store.threads.unshift(thread);
    created = true;
  } else {
    if (thread.archived) {
      thread.archived = false;
    }
    thread.externalSync = {
      ...(thread.externalSync || {}),
      source,
      conversationKey,
      updatedAt: now,
    };
    if (payload?.title && (!thread.title || thread.title === "📨 (Hermes 飞书任务)")) {
      thread.title = buildTitle(payload.title, messages);
    }
    store.threads = [thread, ...store.threads.filter((t) => t !== thread)];
  }

  thread.turns ||= [];
  let appendedCount = 0;
  let updatedCount = 0;

  for (const msg of messages) {
    const existing = msg.externalMessageId
      ? thread.turns.find((t) => t.id === msg.externalMessageId || t.externalMessageId === msg.externalMessageId)
      : null;
    if (existing) {
      if (msg.update && existing.content !== msg.content) {
        existing.content = msg.content;
        existing.updatedAt = now;
        updatedCount += 1;
      }
      continue;
    }
    const turn = {
      id: msg.id,
      ...(msg.externalMessageId ? { externalMessageId: msg.externalMessageId } : {}),
      role: msg.role,
      provider: msg.provider,
      ...(msg.model ? { model: msg.model } : {}),
      content: msg.content,
      createdAt: msg.createdAt,
    };
    thread.turns.push(turn);
    appendedCount += 1;
  }

  let nextStatus = VALID_STATUSES.has(payload?.status) ? payload.status : null;
  if (!nextStatus && messages.length > 0) {
    const lastRole = messages[messages.length - 1].role;
    nextStatus = lastRole === "user" ? "running" : lastRole === "assistant" ? "completed" : null;
  }

  const prevItems = Array.isArray(thread.liveRun?.items) ? [...thread.liveRun.items] : [];
  let nextItems = prevItems;
  const incomingItems = Array.isArray(payload?.liveItems)
    ? payload.liveItems
    : payload?.liveItem && typeof payload.liveItem === "object"
      ? [payload.liveItem]
      : [];

  if (appendedCount > 0 && messages.some((m) => m.role === "user") && incomingItems.length === 0) {
    nextItems = [];
  }
  for (const rawItem of incomingItems) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const itemId = String(rawItem.id || `hm-item-${crypto.randomBytes(3).toString("hex")}`);
    const normalizedItem = {
      id: itemId,
      type: String(rawItem.type || "commandExecution"),
      status: String(rawItem.status || "inProgress"),
      ...(rawItem.command ? { command: String(rawItem.command) } : {}),
      ...(rawItem.text ? { text: String(rawItem.text) } : {}),
      ...(rawItem.title ? { title: String(rawItem.title) } : {}),
    };
    const idx = nextItems.findIndex((x) => x && x.id === itemId);
    if (idx >= 0) nextItems[idx] = { ...nextItems[idx], ...normalizedItem };
    else nextItems.push(normalizedItem);
  }
  if (nextItems.length > 20) {
    nextItems = nextItems.slice(-20);
  }
  if (nextStatus && ["completed", "failed", "interrupted"].includes(nextStatus)) {
    const finalItemStatus = nextStatus === "completed" ? "completed" : "failed";
    nextItems = nextItems.map((it) => (it && it.status === "inProgress" ? { ...it, status: finalItemStatus } : it));
  }

  thread.liveRun = {
    ...(thread.liveRun || { provider: "hermes", acceptedAt: thread.createdAt, items: [] }),
    provider: "hermes",
    ...(nextStatus ? { status: nextStatus } : {}),
    ...(payload?.error !== undefined ? { error: payload.error || null } : {}),
    items: nextItems,
    updatedAt: now,
    ...(nextStatus && ["completed", "failed", "interrupted"].includes(nextStatus) ? { completedAt: now } : {}),
  };
  thread.updatedAt = now;

  return { created, thread, appendedCount, updatedCount, conversationKey };
}
