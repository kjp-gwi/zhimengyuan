// 执梦园集成路由：GET /api/insights（只读计算）与 POST /api/threads/:id/consult（用户主动的三角色复核）。
// 只有用户主动 POST 才会调用 consultRoles；不定时、不自动重试、不增加普通对话开销。
// 结果持久化在对应 thread.consultation（+ 短历史 thread.consultations），写盘只改这两个字段，绝不改 liveRun/turns/nativeSessions。
import { sendJson } from "./http-utils.mjs";

export const CONSULT_STATUSES = Object.freeze(["running", "complete", "failed", "unknown"]);
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BODY_KEYS = new Set(["requestId", "protectedTime"]);
const MAX_BODY_BYTES = 1024;
const HISTORY_LIMIT = 5; // 完整结果短历史
const SEEN_LIMIT = 50; // 已用 requestId（只存字符串），防止旧请求在被挤出历史后重放
const SIDES = ["office", "lab", "review"];
const SIDE_LABEL = { office: "办事台", lab: "实验室", review: "验收" };

/** 其他写线程的路径（saveThread / 运行中 persist）持有旧副本时，带上存储里最新的复核字段，避免覆盖丢失。 */
export function carryConsultation(from, to) {
  if (!from || !to || from === to) return;
  for (const k of ["consultation", "consultations", "consultSeen"]) {
    if (Object.hasOwn(from, k)) to[k] = from[k];
    else delete to[k];
  }
}

/** 摘要视图（列表/bootstrap）：不含正文。 */
export function summarizeConsultation(c) {
  if (!c || typeof c !== "object") return undefined;
  return {
    requestId: c.requestId,
    status: c.status,
    startedAt: c.startedAt,
    at: c.at,
    ...(c.error ? { error: c.error } : {}),
    ...(c.degraded?.length ? { degraded: c.degraded } : {}),
    ok: Object.fromEntries(SIDES.map((s) => [s, Boolean(c[s]?.ok)])),
  };
}

/** 启动时：上次进程里在途的复核结果未知，只读保留，不重发。 */
export function markInterruptedConsultations(threads, nowIso = new Date().toISOString()) {
  let changed = false;
  for (const t of threads || []) {
    const c = t?.consultation;
    if (c?.status === "running") {
      c.status = "unknown";
      c.error = "服务重启时复核仍在进行，结果未知；未自动重发，如需要请重新发起";
      c.at = nowIso;
      changed = true;
    }
  }
  return changed;
}

function headerOrigin(req) {
  const o = req.headers.origin;
  return typeof o === "string" ? o : null;
}

/** 来源检查：只接受同站浏览器请求或无 Origin 的本机可信请求；不改变实例原有登录保护。 */
export function checkSameOrigin(req, { publicBaseUrl = "" } = {}) {
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") return "跨站请求被拒绝";
  const origin = headerOrigin(req);
  if (origin === null) return null;
  let o;
  try { o = new URL(origin); } catch { return "来源无效"; }
  if (!["http:", "https:"].includes(o.protocol) || origin !== o.origin) return "来源无效";
  const host = String(req.headers.host || "").toLowerCase();
  // nginx `proxy_set_header Host $host` + 可选 X-Forwarded-Proto；有该头时协议必须一致。不信任 X-Forwarded-Host。
  const fwdProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const protoOk = !fwdProto || `${fwdProto}:` === o.protocol;
  if (host && protoOk && o.host.toLowerCase() === host) return null;
  if (publicBaseUrl) {
    try { if (new URL(publicBaseUrl).origin === o.origin) return null; } catch { /* ignore */ }
  }
  return "来源与本站不符";
}

function readSmallJson(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (c) => {
      if (over) return;
      size += c.length;
      if (size > limit) { over = true; return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (over) return resolve({ error: "请求体过大", status: 413 });
      try {
        resolve({ body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      } catch {
        resolve({ error: "请求体不是有效 JSON", status: 400 });
      }
    });
    req.on("error", () => resolve({ error: "读取请求失败", status: 400 }));
  });
}

/** 只允许 {requestId: UUIDv4, protectedTime?: boolean}，多一个字段都拒绝。 */
export function validateConsultBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "请求体须为对象" };
  const extra = Object.keys(body).filter((k) => !BODY_KEYS.has(k));
  if (extra.length) return { error: `不接受额外字段（${extra.length} 个）` };
  if (typeof body.requestId !== "string" || !UUID_V4_RE.test(body.requestId)) return { error: "requestId 须为随机 UUID" };
  if (Object.hasOwn(body, "protectedTime") && typeof body.protectedTime !== "boolean") return { error: "protectedTime 须为 true/false" };
  return { requestId: body.requestId.toLowerCase(), protectedTime: body.protectedTime === true };
}

function finishConsultation(base, result, nowIso) {
  if (!result || typeof result !== "object") {
    return { ...base, status: "failed", at: nowIso, error: "复核服务没有返回结果" };
  }
  const out = { ...base, status: "complete", at: result.at || nowIso, scope: String(result.scope || "") };
  const degraded = [];
  for (const s of SIDES) {
    const v = result[s];
    out[s] = v && typeof v === "object" ? { ok: v.ok === true, text: String(v.text ?? ""), ...(v.via ? { via: String(v.via) } : {}) }
      : { ok: false, text: `${SIDE_LABEL[s]}：无结果` };
    if (!out[s].ok) degraded.push(s);
  }
  if (degraded.length === SIDES.length) {
    out.status = "failed";
    out.error = "三个角色均未成功";
  } else if (degraded.length) {
    out.degraded = degraded;
    out.error = `部分降级：${degraded.map((s) => SIDE_LABEL[s]).join("、")} 未成功（见各自说明）`;
  }
  return out;
}

export function createGardenRoutes({
  readStore, writeStore, buildInsights, consultRoles,
  publicBaseUrl = "",
  maxConcurrent = Math.max(1, Number(process.env.GARDEN_CONSULT_MAX || 1)),
  cooldownMs = Math.max(0, Number(process.env.GARDEN_CONSULT_COOLDOWN_MS ?? 30_000)),
  now = () => Date.now(),
}) {
  const inFlight = new Map(); // requestId -> { threadId, protectedTime, promise }
  const lastStartAt = new Map(); // threadId -> ms

  /** 只写复核字段：读最新存储，线程已删除则不写（不复活）。 */
  function writeConsultation(threadId, mutate) {
    const store = readStore();
    const thread = store.threads.find((t) => t.id === threadId);
    if (!thread) return null;
    if (mutate(thread) === false) return thread;
    writeStore(store, { type: "thread.updated", payload: { thread } });
    return thread;
  }

  function findRequest(store, requestId) {
    for (const t of store.threads) {
      if (t.consultation?.requestId === requestId) return { thread: t, entry: t.consultation, current: true };
      const h = (t.consultations || []).find((c) => c?.requestId === requestId);
      if (h) return { thread: t, entry: h, current: false };
      if ((t.consultSeen || []).includes(requestId)) return { thread: t, entry: null, current: false };
    }
    return null;
  }

  async function runConsult(threadId, requestId, protectedTime) {
    const startedAt = new Date(now()).toISOString();
    const base = { requestId, protectedTime, startedAt };
    const started = writeConsultation(threadId, (t) => {
      const prev = t.consultation;
      if (prev) t.consultations = [prev, ...(t.consultations || [])].slice(0, HISTORY_LIMIT);
      t.consultSeen = [requestId, ...(t.consultSeen || []).filter((id) => id !== requestId)].slice(0, SEEN_LIMIT);
      t.consultation = { ...base, status: "running", office: null, lab: null, review: null, scope: "", at: startedAt };
    });
    if (!started) return { gone: true };
    let finished;
    try {
      const store = readStore();
      const thread = store.threads.find((t) => t.id === threadId);
      if (!thread) return { gone: true };
      const result = await consultRoles(thread, store.threads, { protectedTime });
      finished = finishConsultation(base, result, new Date(now()).toISOString());
    } catch (err) {
      finished = { ...base, status: "failed", at: new Date(now()).toISOString(), error: `复核失败：${String(err?.message || err).slice(0, 200)}（未重发）` };
    }
    let stale = false;
    const saved = writeConsultation(threadId, (t) => {
      // 只覆盖自己的在途记录；被删除/被替换/被标记未知的不复活。
      if (t.consultation?.requestId !== requestId || t.consultation.status !== "running") { stale = true; return false; }
      t.consultation = finished;
    });
    if (!saved) return { gone: true, consultation: finished };
    return { consultation: stale ? saved.consultation : finished, stale };
  }

  async function handleConsult(req, res, threadId) {
    const ctype = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (ctype !== "application/json") { req.resume(); return sendJson(res, 415, { error: "只接受 application/json" }); }
    const originError = checkSameOrigin(req, { publicBaseUrl });
    if (originError) { req.resume(); return sendJson(res, 403, { error: originError }); }
    const parsed = await readSmallJson(req);
    if (parsed.error) return sendJson(res, parsed.status, { error: parsed.error });
    const v = validateConsultBody(parsed.body);
    if (v.error) return sendJson(res, 400, { error: v.error });
    const { requestId, protectedTime } = v;

    const store = readStore();
    const thread = store.threads.find((t) => t.id === threadId);
    if (!thread) return sendJson(res, 404, { error: "会话不存在" });

    // 幂等：同一 requestId 只运行一次；在途则等同一个结果，已结束则只读返回，不重发。
    const known = findRequest(store, requestId);
    if (known) {
      if (known.thread.id !== threadId) return sendJson(res, 409, { error: "请求编号已用于其他会话" });
      const flight = inFlight.get(requestId);
      const entryProtected = known.entry ? known.entry.protectedTime === true : flight?.protectedTime;
      if (entryProtected !== undefined && entryProtected !== protectedTime) return sendJson(res, 409, { error: "请求编号已用于其他参数" });
      if (flight) {
        const r = await flight.promise;
        if (r.gone) return sendJson(res, 410, { error: "会话已删除，复核结果未保存" });
        return sendJson(res, 200, { consultation: r.consultation, replayed: true });
      }
      if (!known.entry) return sendJson(res, 409, { error: "请求编号已过期，请重新发起" });
      return sendJson(res, 200, { consultation: known.entry, replayed: true });
    }
    if (thread.archived) return sendJson(res, 409, { error: "已归档会话不能发起复核" });
    if (thread.consultation?.status === "running") {
      return sendJson(res, 409, { error: inFlight.has(thread.consultation.requestId) ? "本会话已有复核在进行" : "本会话上一次复核状态未知，请稍后查看", consultation: thread.consultation });
    }
    if (inFlight.size >= maxConcurrent) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { error: "复核服务正忙（全局并发已满），未排队、未重试，请稍后再发起" });
    }
    const last = lastStartAt.get(threadId) || 0;
    if (cooldownMs && now() - last < cooldownMs) {
      res.setHeader("Retry-After", String(Math.ceil((cooldownMs - (now() - last)) / 1000)));
      return sendJson(res, 429, { error: "同一会话复核过于频繁，请稍后再试" });
    }
    lastStartAt.set(threadId, now());
    const promise = runConsult(threadId, requestId, protectedTime);
    inFlight.set(requestId, { threadId, protectedTime, promise });
    let r;
    try { r = await promise; } finally { inFlight.delete(requestId); }
    if (r.gone) return sendJson(res, 410, { error: "会话已删除，复核结果未保存" });
    return sendJson(res, 200, { consultation: r.consultation, ...(r.stale ? { stale: true } : {}) });
  }

  /** 返回 true 表示已处理。 */
  async function handle(req, res, pathname) {
    if (pathname === "/api/insights") {
      if (req.method !== "GET") return false;
      sendJson(res, 200, buildInsights(readStore().threads));
      return true;
    }
    const m = pathname.match(/^\/api\/threads\/([^/]+)\/consult$/);
    if (!m) return false;
    if (req.method === "GET") {
      const thread = readStore().threads.find((t) => t.id === m[1]);
      if (!thread) sendJson(res, 404, { error: "会话不存在" });
      else sendJson(res, 200, { consultation: thread.consultation || null, history: thread.consultations || [] });
      return true;
    }
    if (req.method !== "POST") { sendJson(res, 405, { error: "只支持 GET/POST" }); return true; }
    await handleConsult(req, res, m[1]);
    return true;
  }

  function recoverOnBoot() {
    const store = readStore();
    if (markInterruptedConsultations(store.threads)) writeStore(store);
  }

  return { handle, recoverOnBoot, inFlightCount: () => inFlight.size };
}
