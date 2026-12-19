/**
 * 执梦园 v2.23 — 交付结果 / 工作复盘 / 三方复核 客户端。
 *
 * 纯函数部分（无 DOM）可在 node 中直接测试；createGarden() 只在浏览器调用。
 * 所有动态文本一律 textContent，不拼接 innerHTML，不使用内联事件。
 */

/* ───────────────────────── 纯函数 ───────────────────────── */

import { buildPaymentSection, buildEffortSection } from "./garden-local.js";

export const DELIVERY_META = {
  pending: { label: "待核验", tone: "warn", hint: "结果已交付，还有未能程序确认的项（中断、未知或需人工判断的条件都算）。查看证据与缺口后再确认收件或退回。" },
  verified: { label: "验收通过（机器核验）", tone: "ok", hint: "机器已读回本地文件，核对了存在、基本结构与 SHA-256；不代表主观质量、外部平台等所有条件都已满足，也不代表已上线。" },
  rejected: { label: "已退回", tone: "bad", hint: "已退回，需要继续修改。" },
  confirmed: { label: "已手动确认收件", tone: "info", hint: "你已手动确认收件——这不代表机器核验、验收通过或已发布上线。" },
};

const FILE_EVIDENCE_RE = /sha256:[0-9a-f]{16,}/i;
export const MACHINE_CHECK_LABELS = {
  passed: "机器核验：本地文件已读回（存在、基本结构、SHA-256）",
  partial: "机器核验：部分文件已读回，仍有缺口",
  none: "机器核验：无",
};

/** 与 lib/insights.mjs machineCheck 同口径：只认读回本地文件的证据，手动确认不算。 */
export function machineCheckLevel(delivery) {
  const d = delivery && typeof delivery === "object" ? delivery : {};
  const ev = Array.isArray(d.evidence) ? d.evidence.filter((x) => typeof x === "string") : [];
  const missing = Array.isArray(d.missing) ? d.missing.filter((x) => typeof x === "string" && x.trim()) : [];
  const files = ev.filter((e) => FILE_EVIDENCE_RE.test(e)).length;
  if (d.status === "verified" || (files && !missing.length)) return "passed";
  return files ? "partial" : "none";
}

export function deliveryView(delivery) {
  if (!delivery || typeof delivery !== "object") return null;
  const status = DELIVERY_META[delivery.status] ? delivery.status : "unknown";
  const meta = DELIVERY_META[status] || { label: "状态未知", tone: "warn", hint: "交付状态无法识别，请以证据为准。" };
  const evidence = Array.isArray(delivery.evidence) ? delivery.evidence.filter((x) => typeof x === "string" && x.trim()) : [];
  const missing = Array.isArray(delivery.missing) ? delivery.missing.filter((x) => typeof x === "string" && x.trim()) : [];
  const machine = machineCheckLevel(delivery);
  return {
    machine,
    machineLabel: MACHINE_CHECK_LABELS[machine],
    manualLabel: status === "confirmed" ? "人工：已手动确认收件" : "人工：未确认",
    id: String(delivery.id || ""),
    status,
    label: meta.label,
    tone: meta.tone,
    hint: meta.hint,
    summary: typeof delivery.summary === "string" ? delivery.summary : "",
    evidence,
    missing,
    updatedAt: delivery.updatedAt || null,
    canAct: status === "pending" && Boolean(delivery.id),
  };
}

export function deliverySignature(delivery) {
  if (!delivery) return "";
  const v = deliveryView(delivery);
  return [v.id, v.status, v.updatedAt || "", v.summary.length, v.evidence.join("\u0001").length, v.evidence.length, v.missing.join("\u0001").length, v.missing.length].join(":");
}

export function consultationSignature(c) {
  if (!c || typeof c !== "object") return "";
  const part = (r) => (r ? `${r.ok ? 1 : 0}${String(r.text || "").length}` : "-");
  return [c.requestId || "", c.status || "", c.at || "", part(c.office), part(c.lab), part(c.review), String(c.error || "").length].join(":");
}

export function buildDeliveryActionRequest(threadId, delivery, action) {
  if (!threadId || !delivery?.id) throw new Error("缺少交付信息");
  if (action !== "confirm" && action !== "reject") throw new Error("未知操作");
  return {
    url: `/api/threads/${encodeURIComponent(threadId)}/delivery`,
    body: JSON.stringify({ id: delivery.id, action }),
  };
}

function isDeliveryReceipt(thread, threadId, deliveryId, action) {
  const d = thread?.delivery;
  return thread?.id === threadId && d?.id === deliveryId &&
    d.status === (action === "confirm" ? "confirmed" : "rejected") &&
    d.reviewedBy === "user" && d.independentlyVerified === false && d.releaseAuthorized === false &&
    typeof d.reviewedAt === "string" && Number.isFinite(Date.parse(d.reviewedAt));
}

export const CONSULT_TIMEOUT_MS = 280000;

/** Body carries only requestId + protectedTime — never transcript/draft text. */
export function buildConsultRequest(threadId, { requestId, protectedTime = false } = {}) {
  if (!threadId) throw new Error("缺少对话");
  if (!requestId) throw new Error("缺少 requestId");
  return {
    url: `/zhimengyuan/api/threads/${encodeURIComponent(threadId)}/consult`,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, protectedTime: Boolean(protectedTime) }),
      signal: AbortSignal.timeout(CONSULT_TIMEOUT_MS),
    },
  };
}

/** Classify a consult failure. `keep` = previous result stays (request never ran). */
export function describeConsultFailure({ status = 0, message = "", name = "" } = {}) {
  if (name === "TimeoutError" || name === "AbortError") {
    return { kind: "unknown", keep: false, message: "等待超时：远端可能仍在运行，结果未知。不会自动重试，稍后可刷新对话查看。" };
  }
  if (status === 409 || status === 429) return { kind: "busy", keep: true, message: "三方复核正忙（已有复核在运行或额度受限），请稍后再试。" };
  if (status === 401 || status === 403) return { kind: "forbidden", keep: true, message: "没有权限运行三方复核。" };
  if (status === 404) return { kind: "unavailable", keep: true, message: "当前服务未提供三方复核，或对话不存在。" };
  if (status === 400 || status === 422) return { kind: "invalid", keep: true, message: `请求被拒绝：${message || "参数无效"}` };
  if (status >= 500) return { kind: "failed", keep: false, message: `服务端出错：${message || `HTTP ${status}`}` };
  return { kind: "unknown", keep: false, message: `网络中断，结果未知：${message || "无法连接"}。不会自动重试。` };
}

export const CONSULT_ROLES = [
  { key: "office", name: "办公视角 · 本地子进程规则引擎", duty: "把匿名待办数量按固定估算分钟（紧急 45、待验收 20、其他 30）交给 office.py 算今日容量；不看正文，不调用模型，不是实测时长。" },
  { key: "lab", name: "实验室视角 · 本机规则", duty: "在本机按本对话类型、证据缺口和已有成果给检查清单；无模型调用，结果只在本服务返回。" },
  { key: "review", name: "独立复核 · 远端 Claude（单次）", duty: "只收到预定义类型和有限计数，看不到正文和证据内容；给出验收检查与反方质疑，属未经验证的模型建议。" },
];

export const CONSULT_STATUS_LABELS = {
  running: "运行中",
  complete: "已完成",
  failed: "失败",
  unknown: "结果未知",
};

export function consultationView(c) {
  if (!c || typeof c !== "object") return null;
  const status = CONSULT_STATUS_LABELS[c.status] ? c.status : "unknown";
  const roles = CONSULT_ROLES.map((r) => {
    const v = c[r.key];
    const has = v && typeof v === "object";
    return {
      ...r,
      ok: Boolean(has && v.ok),
      text: has && typeof v.text === "string" ? v.text : "",
      present: Boolean(has),
    };
  });
  const okCount = roles.filter((r) => r.ok).length;
  let diff;
  if (status === "running") diff = "三方正在独立运行，完成前不显示结论。";
  else if (okCount === 0) diff = "没有任何角色返回有效意见。";
  else if (okCount < roles.length) diff = `只有 ${okCount}/3 方返回有效意见：${roles.filter((r) => !r.ok).map((r) => r.name).join("、")} 未返回，不能视为三方一致。`;
  else diff = "三方均已独立返回。下方保留各自全文，未合并改写；请对照差异自行判断。";
  return {
    requestId: String(c.requestId || ""),
    status,
    statusLabel: CONSULT_STATUS_LABELS[status],
    roles,
    okCount,
    diff,
    scope: formatScope(c.scope),
    at: c.at || null,
    error: typeof c.error === "string" ? c.error : c.error ? String(c.error) : "",
  };
}

function formatScope(scope) {
  if (scope == null || scope === "") return "";
  if (typeof scope === "string") return scope;
  if (Array.isArray(scope)) return scope.map(String).join("、");
  if (typeof scope === "object") {
    return Object.entries(scope)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join("、") : typeof v === "object" ? JSON.stringify(v) : String(v)}`)
      .join("；");
  }
  return String(scope);
}

export function formatDuration(ms) {
  if (ms == null || ms === "") return "未知";
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return "未知";
  const sec = Math.round(n / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const strs = (v) => arr(v).map(str).filter((s) => s.trim());

export function normalizeInsights(raw) {
  const data = raw && typeof raw === "object" ? raw : {};
  const s = data.stats && typeof data.stats === "object" ? data.stats : {};
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const basisRaw = s.basis ?? data.basis;
  let basis = [];
  if (typeof basisRaw === "string") basis = [basisRaw];
  else if (Array.isArray(basisRaw)) basis = strs(basisRaw);
  else if (basisRaw && typeof basisRaw === "object") basis = Object.entries(basisRaw).map(([k, v]) => `${k}：${str(v)}`);
  return {
    stats: {
      threads: num(s.threads),
      active: num(s.active),
      pending: num(s.pending),
      failed: num(s.failed),
      verified: num(s.verified),
      elapsedMs: num(s.elapsedMs),
      timedRuns: num(s.timedRuns),
      interventions: num(s.interventions),
      handoffs: num(s.handoffs),
      netMinutes: num(s.netMinutes),
      basis,
    },
    focus: arr(data.focus).filter((f) => f && typeof f === "object").slice(0, 3).map((f) => ({
      threadId: str(f.threadId), title: str(f.title) || "未命名对话", reason: str(f.reason),
    })),
    patterns: arr(data.patterns).filter((p) => p && typeof p === "object").map((p) => ({
      label: str(p.label), count: num(p.count) ?? 0, suggestion: str(p.suggestion), threadIds: strs(p.threadIds),
    })),
    assets: arr(data.assets).filter((a) => a && typeof a === "object").map((a) => {
      const v = a.verification && typeof a.verification === "object" ? a.verification : {};
      const src = a.source && typeof a.source === "object" ? a.source : {};
      const machine = ["passed", "partial", "none"].includes(v.machine) ? v.machine : machineCheckLevel(a);
      return {
        threadId: str(a.threadId), title: str(a.title) || "未命名成果", summary: str(a.summary),
        evidence: strs(a.evidence), steps: strs(a.steps), evidenceGap: formatGap(a.evidenceGap), updatedAt: a.updatedAt || null,
        status: str(a.status),
        stepsDetail: arr(a.stepsDetail).filter((s) => s && typeof s === "object" && str(s.text).trim()).map((s) => ({
          text: str(s.text), kind: str(s.kind), kindLabel: str(s.kindLabel), turnId: str(s.turnId),
        })),
        stepsBasis: str(a.stepsBasis),
        checklist: strs(a.checklist),
        gaps: strs(a.gaps),
        source: { turnId: str(src.turnId), deliveryId: str(src.deliveryId) },
        requestId: str(a.requestId),
        skipped: a.skipped && typeof a.skipped === "object" ? {
          quoted: num(a.skipped.quoted) ?? 0, long: num(a.skipped.long) ?? 0, redacted: num(a.skipped.redacted) ?? 0,
          repeat: num(a.skipped.repeat) ?? 0, earlier: num(a.skipped.earlier) ?? 0,
        } : null,
        machine,
        manual: v.manual === true || a.status === "confirmed",
        laterRejected: a.laterRejected === true,
      };
    }),
    opportunities: arr(data.opportunities).filter((o) => o && typeof o === "object").map((o) => ({
      title: str(o.title), reason: str(o.reason), action: str(o.action), threadId: o.threadId ? str(o.threadId) : "",
    })),
    outcomes: data.outcomes && typeof data.outcomes === "object" ? {
      machineVerified: num(data.outcomes.machineVerified), manualConfirmed: num(data.outcomes.manualConfirmed), manualOnly: num(data.outcomes.manualOnly),
    } : null,
    at: str(data.at),
  };
}

function formatGap(gap) {
  if (gap == null || gap === false || gap === "") return "";
  if (Array.isArray(gap)) return gap.map(str).filter(Boolean).join("；");
  if (gap === true) return "证据不完整";
  if (typeof gap === "object") return Object.values(gap).map(str).filter(Boolean).join("；");
  return str(gap);
}

/** Text placed into the composer when reusing an accepted asset. Never sent automatically. */
export function composeAssetDraft(asset) {
  const a = asset || {};
  const how = a.machine === "passed" ? "机器核验通过" : a.manual ? "仅手动确认收件，未经机器核验" : "";
  const lines = [`参考已有成果「${str(a.title) || "未命名成果"}」的做法${how ? `（${how}）` : ""}：`];
  if (a.summary) lines.push(str(a.summary));
  const detail = arr(a.stepsDetail).filter((s) => s && str(s.text).trim());
  const steps = strs(a.steps);
  if (detail.length) {
    lines.push("当时的要求与修正（来自原对话，供参考，不代表已解决）：");
    detail.forEach((s, i) => lines.push(`${i + 1}. ${s.kindLabel ? `[${str(s.kindLabel)}] ` : ""}${str(s.text)}`));
  } else if (steps.length) {
    lines.push("步骤：");
    steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  }
  const checklist = strs(a.checklist);
  if (checklist.length) lines.push(`验收清单：${checklist.join("；")}`);
  if (a.evidenceGap) lines.push(`注意证据缺口：${str(a.evidenceGap)}`);
  const gaps = strs(a.gaps);
  if (gaps.length) lines.push(`当时未能程序确认：${gaps.join("；")}`);
  if (detail.length || how) lines.push("请按本次要求重新核对，不直接沿用上次结论。");
  return lines.join("\n");
}

/** Append without ever overwriting what the user already typed. */
export function mergeIntoDraft(existing, addition) {
  const cur = str(existing);
  const add = str(addition).trim();
  if (!add) return cur;
  if (!cur.trim()) return add;
  if (cur.includes(add)) return cur;
  return `${cur.replace(/\s+$/, "")}\n\n${add}`;
}

export const QUOTE_INLINE_LIMIT = 1200;

/** Quote payload: the server resolves long quotes by id, so long bodies are not re-sent. */
export function quotedTurnPayload(quoted, limit = QUOTE_INLINE_LIMIT) {
  if (!quoted) return null;
  const payload = { id: quoted.id, role: quoted.role, roleLabel: quoted.roleLabel, preview: quoted.preview };
  if (quoted.sha256) payload.sha256 = quoted.sha256;
  const content = str(quoted.content);
  if (!quoted.id || content.length <= limit) payload.content = content;
  return payload;
}

/** Detect and strip ?insights=1 so a refresh doesn't reopen the dialog. */
export function consumeInsightsParam(href) {
  try {
    const url = new URL(href);
    const v = url.searchParams.get("insights");
    if (v !== "1" && v !== "true") return { open: false, cleanUrl: null };
    url.searchParams.delete("insights");
    return { open: true, cleanUrl: url.toString() };
  } catch {
    return { open: false, cleanUrl: null };
  }
}

/* ───────────────────────── DOM 部分 ───────────────────────── */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function btn(text, { className = "garden-btn", act = "", title = "" } = {}) {
  const b = el("button", className, text);
  b.type = "button";
  if (act) b.dataset.gardenAct = act;
  if (title) b.dataset.tooltip = title;
  return b;
}

function listBlock(items, className) {
  const ul = el("ul", className);
  for (const it of items) ul.appendChild(el("li", "", it));
  return ul;
}

/**
 * deps: {
 *   api, showToast, copyText(text):Promise, confirm(opts):Promise<boolean>, formatDateTime,
 *   getThread(id), listThreads(), getActiveThreadId(), applyThread(thread),
 *   patchThread(id, patch), selectThread(id), insertIntoDraft(text),
 *   quoteLatestAssistant(threadId), reloadThread(id)
 * }
 */
export function createGarden(deps) {
  const deliveryNodes = new Map(); // threadId -> article
  const consultNodes = new Map(); // threadId -> article
  const detailsOpen = new Map(); // key -> bool
  const deliveryBusy = new Map(); // threadId -> action
  const consultInFlight = new Map(); // threadId -> { requestId, at, protectedTime }
  const announced = new Map(); // threadId -> status
  let insightsToken = 0;
  let consultDialogThreadId = null;
  const effortDrafts = new Map(); // threadId -> 未保存的工时对照输入（仅内存）
  const localStore = () => {
    if (deps.storage) return deps.storage;
    try { return globalThis.localStorage || null; } catch { return null; }
  };

  const live = () => document.getElementById("garden-live");
  function announce(msg) {
    const region = live();
    if (!region || !msg) return;
    region.textContent = "";
    // A tick lets screen readers notice identical consecutive messages.
    setTimeout(() => { region.textContent = msg; }, 30);
  }

  function rememberDetails(details, key) {
    details.open = Boolean(detailsOpen.get(key));
    details.addEventListener("toggle", () => detailsOpen.set(key, details.open));
  }

  function rebuildPreservingFocus(host, build) {
    const active = document.activeElement;
    const focusAct = active && host.contains(active) ? active.dataset?.gardenAct || "" : "";
    host.replaceChildren(...build());
    if (focusAct) host.querySelector(`[data-garden-act="${focusAct}"]`)?.focus({ preventScroll: true });
  }

  /* ── 交付卡片 ── */
  function renderDeliveryCard(thread) {
    if (!thread?.id) return null;
    const view = deliveryView(thread.delivery);
    if (!view) {
      deliveryNodes.delete(thread.id);
      return null;
    }
    const busy = deliveryBusy.get(thread.id) || "";
    const sig = `${deliverySignature(thread.delivery)}|${busy}|${consultInFlight.has(thread.id) ? 1 : 0}`;
    let host = deliveryNodes.get(thread.id);
    if (!host) {
      host = el("article", "garden-card delivery-card");
      host.setAttribute("aria-label", "交付结果");
      host.addEventListener("click", (e) => onDeliveryClick(e, host));
      deliveryNodes.set(thread.id, host);
    }
    host.dataset.threadId = thread.id;
    host.dataset.deliveryId = view.id;
    const prevStatus = announced.get(thread.id);
    if (prevStatus && prevStatus !== view.status) announce(`交付状态：${view.label}`);
    announced.set(thread.id, view.status);
    if (host.dataset.sig === sig) return host;
    host.dataset.sig = sig;
    host.dataset.tone = view.tone;
    rebuildPreservingFocus(host, () => buildDeliveryBody(thread, view, busy));
    return host;
  }

  function buildDeliveryBody(thread, view, busy) {
    const head = el("div", "garden-card-head");
    head.append(el("span", `garden-badge tone-${view.tone}`, view.label), el("span", "garden-card-title", "交付结果"));
    if (view.updatedAt) head.appendChild(el("time", "garden-card-time", deps.formatDateTime(view.updatedAt)));
    const nodes = [head];
    if (view.summary) nodes.push(el("p", "garden-card-summary", view.summary));
    nodes.push(el("p", "garden-card-hint", view.hint));
    nodes.push(el("p", "garden-card-note", `${view.machineLabel}　·　${view.manualLabel}`));
    if (view.evidence.length || view.missing.length) {
      const details = el("details", "garden-details");
      const summary = el("summary", "", `证据 ${view.evidence.length} 项 · 缺口 ${view.missing.length} 项`);
      details.appendChild(summary);
      if (view.evidence.length) {
        details.append(el("h4", "garden-sub", "证据"), listBlock(view.evidence, "garden-list"));
      }
      if (view.missing.length) {
        details.append(el("h4", "garden-sub is-gap", "缺口"), listBlock(view.missing, "garden-list is-gap"));
      }
      rememberDetails(details, `delivery:${view.id}`);
      nodes.push(details);
    }
    const actions = el("div", "garden-actions");
    if (view.canAct) {
      const ok = btn(busy === "confirm" ? "确认中…" : "确认收件", { className: "garden-btn is-primary", act: "delivery-confirm", title: "只表示你已查看收件，不代表机器核验、验收或发布" });
      const no = btn(busy === "reject" ? "退回中…" : "退回修改", { className: "garden-btn is-danger", act: "delivery-reject" });
      ok.disabled = Boolean(busy);
      no.disabled = Boolean(busy);
      actions.append(ok, no);
    }
    actions.appendChild(btn("引用追问", { act: "delivery-quote", title: "引用最后一条回复，在输入框里继续追问" }));
    const consultBtn = btn(consultInFlight.has(thread.id) ? "三方复核运行中…" : "三方复核", { act: "consult-open", title: "按需运行：本地子进程规则引擎、本机规则、远端单次 Claude 各给一份意见" });
    actions.appendChild(consultBtn);
    nodes.push(actions);
    if (view.canAct) nodes.push(el("p", "garden-card-note", "手动确认收件 ≠ 机器核验 ≠ 已发布上线。"));
    return nodes;
  }

  async function onDeliveryClick(e, host) {
    const b = e.target.closest("[data-garden-act]");
    if (!b || b.disabled) return;
    const threadId = host.dataset.threadId;
    const act = b.dataset.gardenAct;
    if (act === "delivery-quote") { deps.quoteLatestAssistant(threadId); return; }
    if (act === "consult-open") { openConsult(threadId, b); return; }
    if (act !== "delivery-confirm" && act !== "delivery-reject") return;
    const thread = deps.getThread(threadId);
    const delivery = thread?.delivery;
    if (!delivery?.id || delivery.id !== host.dataset.deliveryId || delivery.status !== "pending") return;
    const deliveryId = delivery.id;
    const action = act === "delivery-confirm" ? "confirm" : "reject";
    const ok = await deps.confirm(action === "confirm"
      ? { title: "确认收件", message: "确认你已查看这次交付？", detail: "手动确认收件只记录你已收到，不会触发机器核验，不代表已验收，也不代表已发布上线。", confirmText: "确认收件", tone: "primary" }
      : { title: "退回修改", message: "把这次交付标记为退回？", detail: "退回后对话会显示为待处理，可在输入框补充退回原因继续推进。", confirmText: "退回", tone: "warning" });
    if (!ok || deliveryBusy.has(threadId)) return;
    const current = () => deps.getThread(threadId);
    const sameItem = t => t?.id === threadId && t.delivery?.id === deliveryId;
    const matches = t => isDeliveryReceipt(t, threadId, deliveryId, action);
    const changed = "交付内容已更新，请重新查看";
    const before = current();
    if (!sameItem(before) || before.delivery.status !== "pending") return deps.showToast(changed);
    const previousUpdate = before.updatedAt;
    const { url, body } = buildDeliveryActionRequest(threadId, before.delivery, action);
    deliveryBusy.set(threadId, action);
    deps.applyThread(null, threadId);
    let response, failure;
    try {
      try {
        response = (await deps.api(url, { method: "POST", body }))?.thread;
      } catch (error) {
        if (error?.status >= 400 && error.status < 500 && ![408, 409].includes(error.status)) {
          failure = "操作未提交：" + error.message;
        }
      }
      // A lost or incomplete response is not a rejection. Read once, never repost.
      if (!failure && !matches(response) && sameItem(current()) && !matches(current())) {
        response = (await deps.api("/api/threads/" + encodeURIComponent(threadId)))?.thread;
      }
    } catch {
      response = null;
    } finally {
      deliveryBusy.delete(threadId);
    }
    const latest = current();
    // Never overwrite a newer conversation snapshot with an older POST or GET.
    const canApply = latest === before && latest.updatedAt === previousUpdate &&
      sameItem(latest) && latest.delivery.status === "pending";
    const opposite = isDeliveryReceipt(response, threadId, deliveryId, action === "confirm" ? "reject" : "confirm");
    const apply = canApply && (matches(response) || opposite);
    deps.applyThread(apply ? response : null, threadId);
    if (!sameItem(latest)) return deps.showToast(changed);
    if (!matches(latest) && !(apply && matches(response))) {
      if (failure) return deps.showToast(failure);
      if (opposite || latest.delivery.status !== "pending" ||
          (response?.id === threadId && response.delivery?.id !== deliveryId)) return deps.showToast(changed);
      return deps.showToast("尚未核对到本次操作的回执，请刷新查看交付状态");
    }
    deps.showToast(action === "confirm" ? "已确认收件（未验收、未发布）" : "已退回，可在输入框补充原因");
  }

  /* ── 对话内三方复核卡片（刷新后从 thread.consultation 恢复） ── */
  function effectiveConsultation(thread) {
    const inflight = consultInFlight.get(thread?.id);
    const c = thread?.consultation;
    if (inflight && (!c || c.requestId !== inflight.requestId || c.status === "running")) {
      return { requestId: inflight.requestId, status: "running", at: inflight.at };
    }
    return c && typeof c === "object" ? c : null;
  }

  function renderConsultCard(thread) {
    if (!thread?.id) return null;
    const c = effectiveConsultation(thread);
    if (!c) { consultNodes.delete(thread.id); return null; }
    const view = consultationView(c);
    const sig = consultationSignature(c);
    let host = consultNodes.get(thread.id);
    if (!host) {
      host = el("article", "garden-card consult-card");
      host.setAttribute("aria-label", "三方复核");
      host.addEventListener("click", (e) => {
        const b = e.target.closest("[data-garden-act='consult-open']");
        if (b) openConsult(host.dataset.threadId, b);
      });
      consultNodes.set(thread.id, host);
    }
    host.dataset.threadId = thread.id;
    if (host.dataset.sig === sig) return host;
    host.dataset.sig = sig;
    host.dataset.status = view.status;
    rebuildPreservingFocus(host, () => {
      const head = el("div", "garden-card-head");
      head.append(el("span", `garden-badge tone-${consultTone(view.status)}`, view.statusLabel), el("span", "garden-card-title", "三方复核"));
      if (view.at) head.appendChild(el("time", "garden-card-time", deps.formatDateTime(view.at)));
      const line = el("p", "garden-card-summary", view.status === "running" ? "三方复核运行中：办公规则引擎、本机规则与远端单次 Claude 各自独立给出意见…" : `${view.okCount}/3 方返回有效意见。${view.error ? `错误：${view.error}` : ""}`);
      const actions = el("div", "garden-actions");
      actions.appendChild(btn(view.status === "running" ? "查看进度" : "查看三方全文", { act: "consult-open" }));
      return [head, line, actions];
    });
    return host;
  }

  function consultTone(status) {
    return status === "complete" ? "ok" : status === "failed" ? "bad" : status === "running" ? "info" : "warn";
  }

  /* ── 原生 dialog 通用 ── */
  function openDialog(dialog, opener) {
    if (!dialog) return false;
    dialog._opener = opener || document.activeElement;
    if (!dialog._bound) {
      dialog._bound = true;
      dialog.addEventListener("close", () => {
        const o = dialog._opener;
        dialog._opener = null;
        const onDismiss = dialog._onDismiss;
        dialog._onDismiss = null;
        const navigating = dialog.returnValue === "navigate";
        dialog.returnValue = "";
        if (navigating) return;
        if (onDismiss) { onDismiss(); return; }
        const a = document.activeElement;
        if (o && o.isConnected && (!a || a === document.body || dialog.contains(a))) o.focus({ preventScroll: true });
      });
      dialog.addEventListener("click", (e) => {
        if (e.target === dialog) dialog.close(); // backdrop click
        if (e.target.closest("[data-garden-act='dialog-close']")) dialog.close();
      });
    }
    if (!dialog.open) dialog.showModal();
    return true;
  }

  function dialogShell(dialog, title, subtitle) {
    const head = el("div", "garden-dialog-head");
    const titles = el("div", "garden-dialog-titles");
    const h = el("h2", "garden-dialog-title", title);
    h.id = `${dialog.id}-title`;
    titles.appendChild(h);
    if (subtitle) titles.appendChild(el("p", "garden-dialog-sub", subtitle));
    const close = btn("关闭", { className: "garden-btn garden-dialog-close", act: "dialog-close" });
    head.append(titles, close);
    const status = el("p", "garden-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const body = el("div", "garden-dialog-body");
    dialog.setAttribute("aria-labelledby", h.id);
    dialog.replaceChildren(head, status, body);
    return { status, body, close };
  }

  function jumpTo(dialog, threadId) {
    if (!threadId) return;
    if (!deps.getThread(threadId)) { deps.showToast("该对话已不在列表中（可能已删除）"); return; }
    dialog.close("navigate");
    deps.selectThread(threadId);
  }

  function jumpBtn(dialog, threadId, text = "跳回对话") {
    const b = btn(text, { className: "garden-btn is-link" });
    b.addEventListener("click", () => jumpTo(dialog, threadId));
    return b;
  }

  /* ── 工作复盘 ── */
  async function openInsights(opener, onDismiss) {
    const dialog = document.getElementById("insights-dialog");
    if (!openDialog(dialog, opener)) return;
    if (onDismiss) dialog._onDismiss = onDismiss;
    const { status, body, close } = dialogShell(dialog, "工作复盘", "每次打开按需统计，不调用模型；只读，不上传草稿。下方回款核对与工时对照只在本浏览器内计算。");
    const token = ++insightsToken;
    status.textContent = "正在统计…";
    body.replaceChildren(el("div", "garden-skeleton"));
    close.focus({ preventScroll: true });
    let data;
    try {
      data = normalizeInsights(await deps.api("/api/insights"));
    } catch (err) {
      if (token !== insightsToken || !dialog.open) return;
      status.textContent = err?.status === 403 ? "没有权限查看工作复盘。" : `统计失败：${err?.message || "网络错误"}`;
      const retry = btn("重试", { className: "garden-btn is-primary" });
      retry.addEventListener("click", () => void openInsights(dialog._opener));
      body.replaceChildren(retry);
      return;
    }
    if (token !== insightsToken || !dialog.open) return;
    status.textContent = "";
    body.replaceChildren(...buildInsights(dialog, data));
  }

  function statTile(label, value, note = "") {
    const tile = el("div", "garden-stat");
    tile.append(el("span", "garden-stat-value", value), el("span", "garden-stat-label", label));
    if (note) tile.appendChild(el("span", "garden-stat-note", note));
    return tile;
  }

  function section(title, hint) {
    const s = el("section", "garden-section");
    s.appendChild(el("h3", "garden-section-title", title));
    if (hint) s.appendChild(el("p", "garden-section-hint", hint));
    return s;
  }

  function buildInsights(dialog, d) {
    const out = [];
    const st = d.stats;
    const n = (v) => (v == null ? "—" : String(v));
    const stats = el("div", "garden-stats");
    stats.append(
      statTile("对话", n(st.threads)),
      statTile("进行中", n(st.active)),
      statTile("待核验", n(st.pending)),
      statTile("失败", n(st.failed)),
      statTile("已通过/确认", n(st.verified), d.outcomes
        ? `机器核验 ${n(d.outcomes.machineVerified)} · 仅手动确认 ${n(d.outcomes.manualOnly)}`
        : "含手动确认收件，不等于机器核验"),
      statTile("回复等待时长", st.elapsedMs == null ? "—" : formatDuration(st.elapsedMs), st.timedRuns == null ? "墙钟，含排队" : `墙钟，含排队 · ${st.timedRuns} 次有计时`),
      statTile("介入信号", n(st.interventions), "估算，非人工耗时"),
      statTile("交接", n(st.handoffs)),
      statTile("净节省", st.netMinutes == null ? "未知" : `${st.netMinutes} 分钟`, st.netMinutes == null ? "缺少人工基线，不估算" : ""),
    );
    const overview = section("概览", "回复等待时长 = 每条用户消息到下一条助手回复的时间差（含排队与等待），既不是机器执行时间，也不是你花的时间。介入、修正、重复都是按文本规则估算的信号，不是实测。");
    overview.appendChild(stats);
    if (st.basis.length) {
      const det = el("details", "garden-details");
      det.append(el("summary", "", "统计口径"), listBlock(st.basis, "garden-list"));
      overview.appendChild(det);
    }
    const activeId = deps.getActiveThreadId?.() || "";
    const activeThread = activeId ? deps.getThread(activeId) : null;
    overview.appendChild(buildEffortSection({
      threadId: activeThread?.id || "", threadTitle: activeThread?.title || "", storage: localStore(), drafts: effortDrafts,
    }));
    out.push(overview);

    const focus = section("值得你决定的三件事");
    if (!d.focus.length) focus.appendChild(el("p", "garden-empty", "暂时没有需要你拍板的事。"));
    for (const f of d.focus) {
      const row = el("div", "garden-row");
      const text = el("div", "garden-row-text");
      text.append(el("strong", "", f.title), el("span", "garden-row-reason", f.reason));
      row.append(text, jumpBtn(dialog, f.threadId));
      focus.appendChild(row);
    }
    out.push(focus);

    out.push(buildOutcomeSection(dialog));

    const patterns = section("重复劳动", "出现多次的同类工作，可考虑固化为模板或脚本。");
    if (!d.patterns.length) patterns.appendChild(el("p", "garden-empty", "没有发现明显的重复劳动。"));
    for (const p of d.patterns) {
      const row = el("div", "garden-row is-stack");
      const text = el("div", "garden-row-text");
      text.append(el("strong", "", `${p.label} × ${p.count}`), el("span", "garden-row-reason", p.suggestion));
      row.appendChild(text);
      if (p.threadIds.length) {
        const links = el("div", "garden-actions");
        p.threadIds.slice(0, 4).forEach((id, i) => {
          const t = deps.getThread(id);
          links.appendChild(jumpBtn(dialog, id, t?.title ? `↗ ${t.title.slice(0, 16)}` : `↗ 对话 ${i + 1}`));
        });
        row.appendChild(links);
      }
      patterns.appendChild(row);
    }
    out.push(patterns);

    const assets = section("可复用经验", "每项分开标出「机器核验」与「手动确认收件」，并列出当时的要求来源。放入草稿只会追加到输入框末尾，不会覆盖、不会自动发送。");
    if (!d.assets.length) assets.appendChild(el("p", "garden-empty", "还没有机器核验通过或手动确认收件的成果。"));
    for (const a of d.assets) assets.appendChild(buildAsset(dialog, a));
    out.push(assets);

    const opp = section("探索与注意力保护");
    if (!d.opportunities.length) opp.appendChild(el("p", "garden-empty", "暂无建议。"));
    for (const o of d.opportunities) {
      const row = el("div", "garden-row");
      const text = el("div", "garden-row-text");
      text.append(el("strong", "", o.title), el("span", "garden-row-reason", o.reason));
      if (o.action) text.appendChild(el("span", "garden-row-action", `建议：${o.action}`));
      row.appendChild(text);
      if (o.threadId) row.appendChild(jumpBtn(dialog, o.threadId));
      opp.appendChild(row);
    }
    out.push(opp);

    const local = section("本地核对", "只在本浏览器内计算，不上传、不发给 AI、不写入对话历史。");
    local.appendChild(buildPaymentSection(deps.paymentDeps || {}));
    out.push(local);
    return out;
  }

  function buildOutcomeSection(dialog) {
    const s = section("成果核对", "「已手动确认收件」只代表你已收到；「机器核验」只核对本地文件存在、基本结构与哈希。两者分开显示，都不代表已上线。");
    const threads = (deps.listThreads() || []).filter((t) => t && !t.archived && (t.delivery?.status === "verified" || t.delivery?.status === "confirmed"));
    if (!threads.length) { s.appendChild(el("p", "garden-empty", "当前列表里还没有机器核验通过或手动确认的交付。")); return s; }
    threads.sort((a, b) => String(b.delivery?.updatedAt || "").localeCompare(String(a.delivery?.updatedAt || "")));
    for (const t of threads.slice(0, 10)) {
      const v = deliveryView(t.delivery);
      const row = el("div", "garden-row");
      const text = el("div", "garden-row-text");
      const title = el("strong", "", t.title || "未命名对话");
      text.append(title, el("span", `garden-badge tone-${v.tone}`, v.label));
      text.appendChild(el("span", "garden-row-reason", `${v.machineLabel}；${v.manualLabel}`));
      if (v.summary) text.appendChild(el("span", "garden-row-reason", v.summary));
      row.append(text, jumpBtn(dialog, t.id));
      s.appendChild(row);
    }
    return s;
  }

  function buildAsset(dialog, a) {
    const card = el("div", "garden-asset");
    const head = el("div", "garden-row-text");
    head.appendChild(el("strong", "", a.title));
    // 以资产自身记录的状态为准（历史 turn.delivery），不借用对话当前的新一轮状态
    const ds = a.status || deps.getThread(a.threadId)?.delivery?.status;
    if (ds === "verified" || ds === "confirmed") head.appendChild(el("span", `garden-badge tone-${DELIVERY_META[ds].tone}`, DELIVERY_META[ds].label));
    head.appendChild(el("span", "garden-row-reason", `${MACHINE_CHECK_LABELS[a.machine] || MACHINE_CHECK_LABELS.none}；${a.manual ? "人工：已手动确认收件" : "人工：未手动确认"}`));
    if (a.laterRejected) head.appendChild(el("span", "garden-row-gap", "同一对话之后的交付被退回，复用前请重新核对"));
    if (a.summary) head.appendChild(el("span", "garden-row-reason", a.summary));
    if (a.evidenceGap) head.appendChild(el("span", "garden-row-gap", `证据缺口：${a.evidenceGap}`));
    card.appendChild(head);
    const detail = a.stepsDetail || [];
    if (a.steps.length || a.evidence.length || (a.gaps || []).length || (a.checklist || []).length) {
      const det = el("details", "garden-details");
      det.appendChild(el("summary", "", `要求 ${detail.length || a.steps.length} · 证据 ${a.evidence.length}${a.gaps?.length ? ` · 缺口 ${a.gaps.length}` : ""}`));
      if (detail.length) {
        const ol = el("ol", "garden-list");
        for (const [index, s] of detail.entries()) {
          const li = el("li", "", `${s.kindLabel ? `［${s.kindLabel}］` : ""}${s.text}`);
          if (s.turnId && deps.showSource) {
            const source = btn("查看原文", {className:"garden-btn is-link"});
            source.setAttribute("aria-label", `查看原文 · 第 ${index+1} 条要求`);
            source.addEventListener("click", () => deps.showSource(a.threadId,s.turnId));
            li.append(source);
          }
          ol.append(li);
        }
        det.append(el("h4", "garden-sub", "本次交付对应的要求与修正（来源：原对话，不代表已解决）"), ol);
      } else if (a.steps.length) {
        const ol = el("ol", "garden-list");
        a.steps.forEach((s) => ol.appendChild(el("li", "", s)));
        det.append(el("h4", "garden-sub", "步骤"), ol);
      }
      if (a.stepsBasis) det.appendChild(el("p", "garden-section-hint", a.stepsBasis));
      const sk = a.skipped;
      if (sk && (sk.quoted || sk.long || sk.redacted || sk.earlier)) {
        det.appendChild(el("p", "garden-section-hint",
          `未作为指令：引用 ${sk.quoted} 条、长文 ${sk.long} 条、脱敏 ${sk.redacted} 条；更早的 ${sk.earlier} 条消息不属于本次交付。`));
      }
      if (a.checklist?.length) det.append(el("h4", "garden-sub", "验收清单（来自目标，需人工确认）"), listBlock(a.checklist, "garden-list"));
      if (a.evidence.length) det.append(el("h4", "garden-sub", "证据"), listBlock(a.evidence, "garden-list"));
      if (a.gaps?.length) det.append(el("h4", "garden-sub is-gap", "当时未能程序确认"), listBlock(a.gaps, "garden-list is-gap"));
      card.appendChild(det);
    }
    const actions = el("div", "garden-actions");
    const toDraft = btn("放入草稿", { className: "garden-btn is-primary", title: "追加到输入框末尾，不覆盖、不发送" });
    toDraft.addEventListener("click", () => {
      dialog.close("navigate");
      deps.insertIntoDraft(composeAssetDraft(a));
    });
    const copy = btn("复制");
    copy.addEventListener("click", async () => {
      await deps.copyText(composeAssetDraft(a));
      copy.textContent = "已复制";
      setTimeout(() => { copy.textContent = "复制"; }, 1400);
    });
    actions.append(toDraft, copy);
    if (a.source?.turnId && deps.showSource) {
      const source = btn("核对交付原文", {className:"garden-btn is-link"});
      source.addEventListener("click", () => deps.showSource(a.threadId,a.source.turnId));
      actions.append(source);
    }
    if (a.threadId) actions.appendChild(jumpBtn(dialog, a.threadId));
    card.appendChild(actions);
    return card;
  }

  /* ── 三方复核对话框 ── */
  function openConsult(threadId, opener) {
    const dialog = document.getElementById("consult-dialog");
    const thread = deps.getThread(threadId);
    if (!thread) { deps.showToast("请先选择一个对话"); return; }
    if (!openDialog(dialog, opener)) return;
    consultDialogThreadId = threadId;
    if (!dialog._consultBound) {
      dialog._consultBound = true;
      dialog.addEventListener("close", () => { consultDialogThreadId = null; });
    }
    renderConsultDialog(dialog, threadId, { focusClose: true });
  }

  function renderConsultDialog(dialog, threadId, { focusClose = false } = {}) {
    const thread = deps.getThread(threadId);
    const { status, body, close } = dialogShell(dialog, "三方复核", `对话：${thread?.title || threadId}`);
    dialog.dataset.threadId = threadId;
    const c = effectiveConsultation(thread);
    dialog.dataset.sig = consultationSignature(c);
    const view = consultationView(c);
    const nodes = [];

    const roles = el("div", "garden-roles");
    for (const r of CONSULT_ROLES) {
      const tile = el("div", "garden-role");
      tile.append(el("strong", "", r.name), el("span", "", r.duty));
      roles.appendChild(tile);
    }
    nodes.push(roles);

    if (view?.status !== "running") {
      const box = el("div", "garden-boundary");
      box.append(
        el("h3", "garden-section-title", "运行前请确认"),
        listBlock([
          "脱敏边界：办公视角和远端只收到预定义类型与有限计数（如证据条数、缺口数、重复/修正次数），看不到对话原文、标题、证据内容、附件、输入框草稿，也看不到本地回款核对和工时对照。",
          "远端消耗：远端只运行一次 Claude（工具全关），占用远端额度，整体最长约 3 分钟；办公视角在本地子进程用 office.py 规则计算，实验室视角是本机规则。失败不会自动重试。",
          "介入、修正等计数是文本估算信号；结果只作参考，不会自动改变交付状态。",
        ], "garden-list"),
      );
      const label = el("label", "garden-check");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.id = "consult-protected-time";
      label.append(cb, el("span", "", "保护半天：本次容量估算预留 240 分钟留白（只影响这次估算，不改日程、通知或运行优先级）"));
      box.appendChild(label);
      const start = btn(view ? "重新运行三方复核" : "开始三方复核", { className: "garden-btn is-primary", act: "consult-start" });
      start.addEventListener("click", () => void startConsult(threadId, cb.checked));
      const actions = el("div", "garden-actions");
      actions.appendChild(start);
      box.appendChild(actions);
      nodes.push(box);
    }

    if (!view) {
      nodes.push(el("p", "garden-empty", "这个对话还没有三方复核结果。"));
    } else {
      const meta = el("div", "garden-consult-meta");
      meta.append(el("span", `garden-badge tone-${consultTone(view.status)}`, view.statusLabel));
      if (view.at) meta.appendChild(el("time", "garden-card-time", deps.formatDateTime(view.at)));
      if (view.scope) meta.appendChild(el("span", "garden-row-reason", `范围：${view.scope}`));
      nodes.push(meta);
      if (view.error) nodes.push(el("p", "garden-row-gap", `错误：${view.error}`));
      nodes.push(el("p", "garden-diff", view.diff));
      if (view.status !== "running") {
        for (const r of view.roles) {
          const op = el("section", `garden-opinion${r.ok ? "" : " is-failed"}`);
          const h = el("h3", "garden-section-title", `${r.name}${r.ok ? "" : r.present ? " · 失败" : " · 未返回"}`);
          op.append(h, el("p", "garden-section-hint", r.duty));
          op.appendChild(el("div", "garden-opinion-text", r.text || (r.ok ? "（空）" : "没有返回内容。")));
          nodes.push(op);
        }
      }
    }
    body.replaceChildren(...nodes);
    status.textContent = view?.status === "running" ? "三方复核运行中，可以关闭此窗口或切换对话，结果会保存在本对话。" : "";
    if (focusClose) close.focus({ preventScroll: true });
  }

  async function startConsult(threadId, protectedTime) {
    if (consultInFlight.has(threadId)) { deps.showToast("这个对话已有三方复核在运行"); return; }
    const requestId = crypto.randomUUID();
    const at = new Date().toISOString();
    const previous = deps.getThread(threadId)?.consultation || null;
    consultInFlight.set(threadId, { requestId, at, protectedTime });
    refreshConsultViews(threadId);
    announce("三方复核已开始");
    let consultation = null;
    let failure = null;
    try {
      const { url, init } = buildConsultRequest(threadId, { requestId, protectedTime });
      const res = await fetch(url, init);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) failure = describeConsultFailure({ status: res.status, message: data?.error || "" });
      else consultation = data?.consultation && typeof data.consultation === "object" ? data.consultation : null;
      if (res.ok && !consultation) failure = { kind: "unknown", keep: false, message: "服务端未返回复核结果，状态未知。" };
    } catch (err) {
      failure = describeConsultFailure({ name: err?.name, message: err?.message });
    } finally {
      consultInFlight.delete(threadId);
    }
    if (failure) {
      if (failure.keep) {
        deps.patchThread(threadId, { consultation: previous });
      } else {
        deps.patchThread(threadId, { consultation: { requestId, status: failure.kind === "failed" ? "failed" : "unknown", at, error: failure.message } });
      }
      deps.showToast(failure.message, 4200);
    } else {
      deps.patchThread(threadId, { consultation });
      const v = consultationView(consultation);
      announce(`三方复核${v.statusLabel}`);
    }
    refreshConsultViews(threadId);
  }

  function refreshConsultViews(threadId) {
    deps.applyThread(null, threadId);
    const dialog = document.getElementById("consult-dialog");
    if (dialog?.open && consultDialogThreadId === threadId) renderConsultDialog(dialog, threadId);
  }

  /** Called by app.js when a thread object is replaced (SSE/poll). */
  function onThreadUpdated(thread) {
    const dialog = document.getElementById("consult-dialog");
    if (!thread?.id || !dialog?.open || consultDialogThreadId !== thread.id) return;
    const sig = consultationSignature(effectiveConsultation(thread));
    if (dialog.dataset.sig === sig) return;
    dialog.dataset.sig = sig;
    // Don't yank focus out of the confirmation form while the user is choosing.
    if (dialog.contains(document.activeElement) && document.activeElement?.id === "consult-protected-time") return;
    renderConsultDialog(dialog, thread.id);
  }

  return {
    renderDeliveryCard,
    renderConsultCard,
    openInsights,
    openConsult,
    onThreadUpdated,
    isConsultRunning: (id) => consultInFlight.has(id),
  };
}
