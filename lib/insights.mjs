// 执梦园洞察：纯函数、仅内存计算，不写盘、不外发、不修改入参。
// 口径说明见 docs/insights.md。

export const TOPICS = Object.freeze([
  "dev", "drive_delivery", "business_payment", "design_demo", "mobile_assistant", "research", "creative", "general",
]);

export const TOPIC_LABELS = Object.freeze({
  dev: "开发交付",
  drive_delivery: "网盘交付",
  business_payment: "业务回款",
  design_demo: "设计演示",
  mobile_assistant: "手机助手",
  research: "研究",
  creative: "创作",
  general: "通用事务",
});

const TOPIC_RULES = [
  ["dev", /代码|开发|bug|修复|部署|发布|上线|测试|接口|\bapi\b|前端|后端|server|release|重构|脚本|\bgit\b|npm|node|python|报错|编译/gi],
  ["drive_delivery", /网盘|云盘|百度盘|阿里云盘|onedrive|dropbox|google ?drive|上传|分享链接|提取码|交付文件|同步文件夹/gi],
  ["business_payment", /回款|收款|到账|发票|对账|订单|报价|合同|应收|付款|流水/gi],
  ["design_demo", /设计稿|演示|\bppt\b|幻灯片|keynote|原型|figma|海报|视觉|\bdemo\b|排版/gi],
  ["mobile_assistant", /手机|iphone|\bios\b|android|安卓|快捷指令|shortcuts?|小程序|移动端|手机助手/gi],
  ["research", /研究|调研|论文|文献|分析报告|行业|竞品|数据分析|综述|research/gi],
  ["creative", /小说|写作|文案|剧本|诗歌|故事|创作|作曲|视频脚本|插画|绘画/gi],
];

const ACTIVE_RUN = new Set(["starting", "running", "queued", "planning"]);
const PASSED = new Set(["verified", "confirmed"]);
const DAY = 86400000;
const HOUR = 3600000;
const SIM_THRESHOLD = 0.5;
const MAX_CLUSTER_UNITS = 400;
const MAX_FEATURE_CHARS = 200;
const CORRECTIVE_CUE = /不对|不是这|错了|还是不|还是没|仍然|依然|没有?(?:生效|解决|改|变化)|重新|再试|再来一|回退|撤回|不行|又报错|又失败|wrong|still|again|doesn'?t work|not working|revert/i;
const STALL_MARK = />\s*⚠️/;

const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const ms = (v) => {
  const t = Date.parse(str(v));
  return Number.isFinite(t) ? t : null;
};
const clip = (s, n) => {
  const t = str(s).replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 目标自动推进的 r2+ 轮是系统代发，不是人工输入。 */
function isAutoTurn(turn) {
  const rid = str(turn?.clientRequestId);
  const m = /^goal-.+-r(\d+)$/.exec(rid);
  if (m && Number(m[1]) > 1) return true;
  return turn?.provider === "hermes" && turn?.role === "user" && /^turn-.+-user$/.test(str(turn?.id));
}

/** 取出用于聚类的意图文本：目标提示只保留“最终目标”行。 */
function intentText(content) {
  const s = str(content);
  if (s.startsWith("[🎯")) {
    const m = /最终目标：([^\n]*)/.exec(s);
    return m ? m[1] : "";
  }
  return s;
}

export function normalizeText(text) {
  return str(text)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/(?:~|\.{1,2})?\/[\w.\-/]+/g, " ")
    .replace(/\b[0-9a-f]{8,}\b/gi, " ")
    .replace(/\d+/g, "#")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}#]+/gu, " ")
    .trim()
    .slice(0, MAX_FEATURE_CHARS);
}

/** 中文按字二元组、拉丁按词，得到集合特征。 */
export function features(text) {
  const out = new Set();
  const norm = normalizeText(text);
  for (const run of norm.match(/[\p{Script=Han}]+/gu) || []) {
    for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2));
  }
  for (const w of norm.replace(/[\p{Script=Han}]+/gu, " ").split(/\s+/)) {
    if (w.length >= 2 && w !== "##") out.add(w);
  }
  return out;
}

export function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size / big.size < SIM_THRESHOLD) return 0; // Jaccard 上界不足阈值，直接判不相似
  let inter = 0;
  for (const x of small) if (big.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

export function classifyThread(thread) {
  const human = (thread?.turns || []).filter((t) => t?.role === "user" && !isAutoTurn(t)).slice(0, 3);
  const parts = [[str(thread?.title), 2], [str(thread?.goal?.text), 2], ...human.map((t) => [intentText(t.content).slice(0, 2000), 1])];
  let best = "general";
  let bestScore = 0;
  for (const [topic, re] of TOPIC_RULES) {
    let score = 0;
    for (const [text, w] of parts) {
      const hits = new Set((text.match(re) || []).map((h) => h.toLowerCase()));
      score += hits.size * w;
    }
    if (score > bestScore) { best = topic; bestScore = score; }
  }
  return best;
}

/**
 * 线程有效交付：优先 thread.delivery；否则取最后一个带 delivery 的助手回合，
 * 但其后若已有新的人工消息（系统在新任务开始时会删除 thread.delivery），上次核验不算本轮。
 */
function effectiveDelivery(thread) {
  if (thread?.delivery && typeof thread.delivery === "object") return { d: thread.delivery, turnId: null };
  const turns = thread?.turns || [];
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const t = turns[i];
    if (t?.role === "user" && !isAutoTurn(t)) return { d: null, turnId: null };
    if (t?.role === "assistant" && t.delivery && typeof t.delivery === "object") return { d: t.delivery, turnId: t.id ?? null };
  }
  return { d: null, turnId: null };
}

const FILE_EVIDENCE = /sha256:[0-9a-f]{16,}/i;

/**
 * 机器核验口径：只认服务端读回本地文件的证据（存在、基本结构、SHA-256）。
 * passed = 状态 verified，或确认收件前已核验通过（无缺口且有读回证据）；手动确认本身不算机器核验。
 */
export function machineCheck(d) {
  const ev = Array.isArray(d?.evidence) ? d.evidence.filter((e) => typeof e === "string") : [];
  const missing = Array.isArray(d?.missing) ? d.missing.filter((e) => typeof e === "string" && e.trim()) : [];
  const files = ev.filter((e) => FILE_EVIDENCE.test(e)).length;
  if (str(d?.status) === "verified") return { level: "passed", files, missing: missing.length };
  if (files && !missing.length) return { level: "passed", files, missing: 0 };
  if (files) return { level: "partial", files, missing: missing.length };
  return { level: "none", files: 0, missing: missing.length };
}

export const MACHINE_LABELS = Object.freeze({
  passed: "机器核验通过（本地文件已读回，基本结构与哈希已核对）",
  partial: "部分文件已机器读回，仍有缺口",
  none: "无机器核验证据",
});

const QUOTE_BLOCK = /<<<引用[\s\S]*?<<<引用结束>>>/g;
const LONG_INPUT = 600;
const PRIVATE_RULES = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[邮箱]"],
  [/https?:\/\/\S+/gi, "[链接]"],
  [/\b(?:sk|pk|ghp|gho|xox[bp]|AKIA)[-_A-Za-z0-9]{12,}\b/g, "[密钥]"],
  [/(?:密码|口令|password|passwd|token|提取码)\s*[:：=]?\s*\S+/gi, "[凭据]"],
  [/\b\d{17}[\dXx]\b/g, "[证件号]"],
  [/\b\d{15,19}\b/g, "[卡号]"],
  [/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[手机号]"],
  [/(?:~|\.{1,2})?\/(?:[\w.-]+\/)+[\w.-]*/g, "[路径]"],
  [/\b[0-9a-f]{24,}\b/gi, "[长串]"],
];

/** 把一条人工消息清洗为可复用的“要求”：去掉引用与长文，脱去隐私片段；不把引用内容当指令。 */
function cleanInstruction(content) {
  let s = intentText(content);
  let quoted = false;
  if (QUOTE_BLOCK.test(s)) {
    quoted = true;
    s = s.replace(QUOTE_BLOCK, " ").replace(/当前回复\/指令：/g, " ");
  }
  QUOTE_BLOCK.lastIndex = 0;
  const lines = s.split("\n");
  const kept = lines.filter((l) => !/^\s*>/.test(l));
  if (kept.length < lines.length) quoted = true;
  s = kept.join("\n").replace(/```[\s\S]*?```/g, " ").trim();
  const long = s.length > LONG_INPUT;
  let redacted = false;
  for (const [re, mark] of PRIVATE_RULES) {
    const next = s.replace(re, mark);
    if (next !== s) redacted = true;
    s = next;
  }
  return { text: clip(s, 80), quoted, long, redacted, empty: !s.trim() };
}

const isHuman = (t) => t?.role === "user" && !isAutoTurn(t);
const isCorrective = (raw) => CORRECTIVE_CUE.test(raw) && raw.length <= 300;

/**
 * 围绕本次交付（turnId / requestId）提炼要求与修正：
 * - requestId 对应的用户消息是本轮请求；其后到交付前的人工消息是插话补充；
 * - 向前只追溯修正链（“还是不对”等短修正），遇到第一条非修正消息即为原始要求并停止；
 * - 跨过已通过/待核验的上一轮交付即停止，不混入无关早期任务。
 */
function deliveryRound(turns, d, turnId) {
  let end = turnId ? turns.findIndex((t) => t?.id === turnId) : -1;
  if (end < 0 && d?.turnId) end = turns.findIndex((t) => t?.id === d.turnId);
  if (end < 0) end = turns.length;
  let anchor = d?.requestId ? turns.findIndex((t) => isHuman(t) && str(t.clientRequestId) === str(d.requestId)) : -1;
  if (anchor >= end) anchor = -1;
  const picked = [];
  if (anchor >= 0) {
    for (let i = anchor + 1; i < end; i += 1) if (isHuman(turns[i])) picked.push({ i, kind: "supplement" });
  }
  let base = -1;
  for (let i = anchor >= 0 ? anchor : end - 1; i >= 0; i -= 1) {
    const t = turns[i];
    if (t?.role === "assistant" && t.delivery && typeof t.delivery === "object" && t.delivery.id !== d?.id) {
      if (str(t.delivery.status) !== "rejected") break; // 上一轮已结束的交付：边界
      continue; // 被退回的上一轮：同一任务返工，继续追溯
    }
    if (!isHuman(t)) continue;
    const raw = str(t.content);
    const prevA = turns.slice(0, i).reverse().find((x) => x?.role === "assistant");
    const corrective = isCorrective(raw) || str(prevA?.delivery?.status) === "rejected";
    if (corrective && i > 0) { picked.unshift({ i, kind: "correction" }); continue; }
    picked.unshift({ i, kind: "request" });
    base = i;
    break;
  }
  const earlier = base > 0 ? turns.slice(0, base).filter(isHuman).length : 0;
  return { picked: picked.sort((x, y) => x.i - y.i), earlier, anchored: anchor >= 0 };
}

const STEP_KIND_LABELS = Object.freeze({ request: "原始要求", correction: "修正/验收缺口", supplement: "插话补充" });

/** 逐回合结构分析：计时、人工介入分类、切模型、同线程重复。 */
export function analyzeThread(thread) {
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  const res = {
    elapsedMs: 0, timedRuns: 0,
    steers: 0, retries: 0, corrections: 0, recoveries: 0, handoffs: 0, sameThreadRepeats: 0,
    units: [], lastActivity: null,
  };
  let pendingUserAt = null;
  let prevMain = null; // 上一个 user/assistant 回合
  let lastUserProvider = null;
  const humanFeats = [];
  for (const t of turns) {
    if (!t || typeof t !== "object") continue;
    const at = ms(t.createdAt);
    if (at != null && (res.lastActivity == null || at > res.lastActivity)) res.lastActivity = at;
    if (t.role === "user") {
      pendingUserAt = at;
      const prov = str(t.provider);
      if (prov && prov !== "hermes" && prov !== "system") {
        if (lastUserProvider && lastUserProvider !== prov) res.handoffs += 1;
        lastUserProvider = prov;
      }
      if (isAutoTurn(t)) { prevMain = t; continue; }
      const text = intentText(t.content);
      const f = features(text);
      const prevUserFeat = humanFeats.length ? humanFeats[humanFeats.length - 1] : null;
      const simPrev = prevUserFeat ? similarity(f, prevUserFeat) : 0;
      if (t.steered === true) res.steers += 1;
      else if (prevMain?.role === "user" && !isAutoTurn(prevMain) && simPrev >= SIM_THRESHOLD) res.retries += 1;
      else if (prevMain?.role === "assistant") {
        if (STALL_MARK.test(str(prevMain.content))) res.recoveries += 1;
        else if (prevMain.delivery?.status === "rejected" || simPrev >= SIM_THRESHOLD
          || (CORRECTIVE_CUE.test(str(t.content)) && str(t.content).length <= 300)) res.corrections += 1;
      }
      if (f.size >= 3 && humanFeats.some((g) => similarity(f, g) >= SIM_THRESHOLD)) res.sameThreadRepeats += 1;
      if (f.size >= 3) {
        humanFeats.push(f);
        res.units.push({ feat: f, text, at });
      }
      prevMain = t;
    } else if (t.role === "assistant") {
      if (pendingUserAt != null && at != null && at >= pendingUserAt) {
        res.elapsedMs += at - pendingUserAt;
        res.timedRuns += 1;
      }
      pendingUserAt = null;
      prevMain = t;
    }
  }
  return res;
}

function clusterUnits(units) {
  const parent = units.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < units.length; i += 1) {
    for (let j = i + 1; j < units.length; j += 1) {
      if (units[i].threadId === units[j].threadId) continue; // 同线程重复单独统计
      if (similarity(units[i].feat, units[j].feat) >= SIM_THRESHOLD) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  units.forEach((u, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(u);
  });
  return [...groups.values()]
    .map((g) => ({ members: g, threadIds: [...new Set(g.map((u) => u.threadId))] }))
    .filter((g) => g.threadIds.length >= 2)
    .sort((a, b) => b.threadIds.length - a.threadIds.length);
}

function splitLines(s) {
  return str(s).split(/[\n；;]+/).map((x) => clip(x.replace(/^\s*(?:\d+[.、)）]|[-*•])\s*/, ""), 120)).filter(Boolean);
}

function buildAsset(thread, d, turnId) {
  const turns = Array.isArray(thread.turns) ? thread.turns : [];
  const round = deliveryRound(turns, d, turnId);
  const steps = [];
  const stepsDetail = [];
  const skipped = { quoted: 0, long: 0, redacted: 0, repeat: 0, earlier: round.earlier };
  const seen = [];
  for (const { i, kind } of round.picked) {
    const t = turns[i];
    const c = cleanInstruction(t.content);
    if (c.quoted) skipped.quoted += 1;
    if (c.redacted) skipped.redacted += 1;
    if (c.long) { skipped.long += 1; continue; }
    if (c.empty) continue;
    const f = features(c.text);
    if (seen.some((g) => similarity(f, g) >= SIM_THRESHOLD)) { skipped.repeat += 1; continue; }
    seen.push(f);
    steps.push(c.text);
    stepsDetail.push({ text: c.text, kind, kindLabel: STEP_KIND_LABELS[kind], turnId: t.id ?? null, at: str(t.createdAt) || null });
    if (steps.length >= 6) break;
  }
  const evidence = (Array.isArray(d.evidence) ? d.evidence : []).filter((e) => typeof e === "string" && e.trim()).slice(0, 10).map((e) => clip(e, 300));
  const gaps = (Array.isArray(d.missing) ? d.missing : []).filter((e) => typeof e === "string" && e.trim()).slice(0, 8).map((e) => clip(e, 160));
  const mc = machineCheck(d);
  const status = str(d.status);
  // 同一对话之后若有被退回的交付，旧成果复用前需重新核对
  const idx = turnId ? turns.findIndex((t) => t?.id === turnId) : -1;
  const laterRejected = (idx >= 0 ? turns.slice(idx + 1) : []).some((t) => t?.role === "assistant" && str(t.delivery?.status) === "rejected")
    || (thread.delivery && thread.delivery.id !== d.id && str(thread.delivery.status) === "rejected");
  return {
    threadId: thread.id,
    title: str(thread.title) || "未命名对话",
    summary: clip(d.summary, 300) || clip(thread.title, 300),
    evidence,
    updatedAt: str(d.updatedAt) || str(thread.updatedAt) || null,
    status: d.status,
    source: { threadId: thread.id, turnId: turnId ?? null, deliveryId: d.id ?? null },
    requestId: d.requestId ? str(d.requestId) : null,
    topic: classifyThread(thread),
    steps,
    stepsDetail,
    stepsBasis: round.anchored
      ? "按本次交付的 requestId 定位请求，只取本轮要求、其后修正与插话；引用、长文、隐私片段不作为指令"
      : "无 requestId，按交付前的修正链向前追溯到第一条原始要求为止；引用、长文、隐私片段不作为指令",
    skipped,
    checklist: splitLines(thread.goal?.criteria).slice(0, 8),
    gaps,
    verification: {
      machine: mc.level,
      machineLabel: MACHINE_LABELS[mc.level],
      machineFiles: mc.files,
      manual: status === "confirmed",
      manualLabel: status === "confirmed" ? "已手动确认收件（不代表机器核验或上线）" : "",
    },
    laterRejected: Boolean(laterRejected),
    evidenceGap: evidence.length === 0,
  };
}

/** 线程上下文摘要（供 roles.mjs 复用）：只返回计数和枚举。 */
export function threadSignals(thread, threads = [], now = Date.now()) {
  const insight = buildInsights(threads, now);
  const a = analyzeThread(thread);
  const { d } = effectiveDelivery(thread);
  const cross = insight.patterns.find((p) => p.kind === "cross_repeat" && p.threadIds.includes(thread?.id));
  return {
    topic: classifyThread(thread),
    // 只把确有待办信号（运行中/待核验/失败/中断/退回）的对话算作未完成；普通闲聊不估时
    open: insight._open,
    urgent: insight.focus.length,
    pending: insight.stats.pending,
    active: insight.stats.active,
    stale: insight._stale,
    evidence: Array.isArray(d?.evidence) ? d.evidence.length : 0,
    missing: Array.isArray(d?.missing) ? d.missing.length : 0,
    repeats: a.sameThreadRepeats,
    crossRepeats: cross ? cross.threadIds.length : 0,
    corrections: a.corrections + a.retries,
    handoffs: a.handoffs,
    _missingItems: Array.isArray(d?.missing) ? d.missing.filter((x) => typeof x === "string").slice(0, 8) : [],
    _assetForReuse: cross ? pickReusable(insight.assets.filter((x) => cross.threadIds.includes(x.threadId) && x.threadId !== thread?.id)) : null,
  };
}

/** 复用优先机器核验通过、未被后续退回的成果；仅手动确认的排在后面。 */
function pickReusable(list) {
  const rank = (a) => (a.laterRejected ? 2 : 0) + (a.verification?.machine === "passed" ? 0 : 1);
  return [...list].sort((x, y) => rank(x) - rank(y))[0] || null;
}

const ATTENTION_RUN = new Set(["failed", "unknown", "interrupted"]);

export function buildInsights(threads, now = Date.now(), { allDecisions = false } = {}) {
  const list = (Array.isArray(threads) ? threads : []).filter((t) => t && typeof t === "object" && !t.archived && t.id != null);
  const stats = {
    threads: list.length, active: 0, pending: 0, failed: 0, verified: 0,
    elapsedMs: 0, timedRuns: 0, interventions: 0, handoffs: 0, netMinutes: null,
  };
  const focusCands = [];
  const assets = [];
  const assetIds = new Set();
  const units = [];
  const perThread = [];
  let lastActivity = null;
  let stale = 0;
  let open = 0;
  const outcomes = { machineVerified: 0, manualConfirmed: 0, manualOnly: 0 };

  for (const th of list) {
    const a = analyzeThread(th);
    perThread.push({ th, a });
    stats.elapsedMs += a.elapsedMs;
    stats.timedRuns += a.timedRuns;
    stats.interventions += a.steers + a.retries + a.corrections + a.recoveries;
    stats.handoffs += a.handoffs;
    for (const u of a.units) units.push({ ...u, threadId: th.id });
    const upd = ms(th.updatedAt) ?? a.lastActivity;
    if (upd != null && (lastActivity == null || upd > lastActivity)) lastActivity = upd;

    const run = str(th.liveRun?.status);
    const active = ACTIVE_RUN.has(run) || (Array.isArray(th.queuedTurns) && th.queuedTurns.length > 0);
    if (active) stats.active += 1;
    const { d, turnId } = effectiveDelivery(th);
    const ds = str(d?.status);
    const goalReview = th.goal?.status === "pending_review";
    const pending = ds === "pending" || goalReview;
    if (pending) stats.pending += 1;
    const failed = run === "failed" || ds === "rejected";
    if (failed) stats.failed += 1;
    if (PASSED.has(ds)) stats.verified += 1;
    if (PASSED.has(ds)) {
      const mc = machineCheck(d).level === "passed";
      if (mc) outcomes.machineVerified += 1;
      if (ds === "confirmed") outcomes.manualConfirmed += 1;
      if (ds === "confirmed" && !mc) outcomes.manualOnly += 1;
    }
    if (active || pending || failed || ATTENTION_RUN.has(run)) open += 1;
    const ageDays = upd != null ? Math.max(0, Math.floor((now - upd) / DAY)) : null;
    if (pending && ageDays != null && ageDays >= 3) stale += 1;

    const title = str(th.title) || "未命名对话";
    const missing = Array.isArray(d?.missing) ? d.missing.length : 0;
    if (goalReview) focusCands.push({ p: 100, upd, threadId: th.id, title, reason: `目标标记为待验收${ageDays != null ? `，已 ${ageDays} 天` : ""}：需要你判定通过或驳回` });
    else if (ds === "pending") {
      const ck = d?.checks;
      if (ck && typeof ck === "object") {
        const prio = { failed: 98, tainted: 96, unknown: 90, unproven: 90, proven: 85 }[ck.verdict] ?? 90;
        const tag = { failed: "代码检查失败", tainted: "⚠ 测试或配置被改", unknown: "代码收据待核对", unproven: "代码改动未证明新行为", proven: "代码改动已证实" }[ck.verdict] || "代码改动待验收";
        focusCands.push({ p: prio, upd, threadId: th.id, title, reason: `${tag}（${ck.fileCount ?? 0} 个文件）：${ck.reason || "需人工复核确认"}` });
      } else {
        focusCands.push({ p: missing ? 90 : 80, upd, threadId: th.id, title, reason: missing ? `交付待验收，仍缺 ${missing} 项证据：决定补证还是驳回` : "交付待验收：证据已附，需要你确认" });
      }
    }
    if (run === "failed") focusCands.push({ p: 70, upd, threadId: th.id, title, reason: `上次运行失败${th.liveRun?.error ? `（${clip(th.liveRun.error, 60)}）` : ""}：决定重试、换模型或放弃` });
    else if (run === "unknown") focusCands.push({ p: 60, upd, threadId: th.id, title, reason: "上次运行结果未知：需确认是否已执行" });
    else if (run === "interrupted") focusCands.push({ p: 60, upd, threadId: th.id, title, reason: "上次运行被中断：结果不完整，需确认已执行到哪一步" });
    if (ds === "rejected") focusCands.push({ p: 65, upd, threadId: th.id, title, reason: "交付被驳回后未再验收：决定返工方向或关闭" });

    const passedList = [];
    if (th.delivery && PASSED.has(str(th.delivery.status))) passedList.push({ d: th.delivery, turnId: turnId && th.delivery === d ? turnId : null });
    for (const t of th.turns || []) {
      if (t?.role === "assistant" && t.delivery && PASSED.has(str(t.delivery.status))) passedList.push({ d: t.delivery, turnId: t.id ?? null });
    }
    for (const { d: pd, turnId: tid } of passedList) {
      const key = `${th.id}:${pd.id ?? tid ?? "thread"}`;
      if (assetIds.has(key)) continue;
      assetIds.add(key);
      assets.push(buildAsset(th, pd, tid));
    }
  }
  assets.sort((x, y) => (ms(y.updatedAt) ?? 0) - (ms(x.updatedAt) ?? 0));

  // 同一线程可能有多条候选，只保留最高优先级那条
  const byThread = new Map();
  for (const c of focusCands) if (!byThread.has(c.threadId) || byThread.get(c.threadId).p < c.p) byThread.set(c.threadId, c);
  const focus = [...byThread.values()]
    .sort((x, y) => y.p - x.p || (x.upd ?? 0) - (y.upd ?? 0))
    .slice(0, allDecisions ? byThread.size : 3)
    .map(({ threadId, title, reason }) => ({ threadId, title, reason }));

  // 模式
  const titleOf = new Map(list.map((t) => [t.id, str(t.title) || "未命名对话"]));
  const recentUnits = units.sort((x, y) => (y.at ?? 0) - (x.at ?? 0)).slice(0, MAX_CLUSTER_UNITS);
  const clusters = clusterUnits(recentUnits);
  const patterns = [];
  for (const c of clusters.slice(0, 5)) {
    const rep = [...c.members].sort((x, y) => (x.at ?? 0) - (y.at ?? 0))[0];
    const asset = pickReusable(assets.filter((x) => c.threadIds.includes(x.threadId)));
    const how = asset?.verification?.machine === "passed" ? "机器核验通过" : "仅手动确认收件，未经机器核验";
    patterns.push({
      kind: "cross_repeat",
      label: `相似请求（文本相似度估算）：${clip(cleanInstruction(rep.text).text, 24)}`,
      count: c.threadIds.length,
      suggestion: asset
        ? `参考已有成果「${asset.title}」（${how}${asset.laterRejected ? "，之后有退回" : ""}）的步骤与证据清单，复用前按本次要求重新核对`
        : "暂无已通过的成果可参考；下次有交付通过后会沉淀为清单",
      threadIds: c.threadIds,
    });
  }
  const agg = (kind, label, pick, suggestion, min = 1) => {
    const hit = perThread.filter(({ a }) => pick(a) >= min);
    if (!hit.length) return;
    patterns.push({ kind, label, count: hit.reduce((s, { a }) => s + pick(a), 0), suggestion, threadIds: hit.map(({ th }) => th.id) });
  };
  agg("same_thread_repeat", "同线程重复要求", (a) => a.sameThreadRepeats, "首轮写清验收条件或给出样例，避免同一要求反复提");
  agg("correction", "反复修正", (a) => a.corrections + a.retries, "修正 ≥2 次的对话：先停下补写验收条件，再继续派单", 2);
  agg("handoff", "切换模型", (a) => a.handoffs, "切换前写一句交接要点；同类任务固定首选模型");
  agg("necessary", "必要介入（故障恢复/插话纠偏）", (a) => a.recoveries + a.steers, "属于必要介入，保留；若集中在同一对话，检查该任务是否过大");

  // 机会
  const opps = [];
  const pendingThreads = perThread.filter(({ th }) => str(effectiveDelivery(th).d?.status) === "pending" || th.goal?.status === "pending_review")
    .sort((x, y) => (ms(x.th.updatedAt) ?? 0) - (ms(y.th.updatedAt) ?? 0));
  if (pendingThreads.length) {
    const oldest = pendingThreads[0].th;
    const age = ms(oldest.updatedAt) != null ? Math.floor((now - ms(oldest.updatedAt)) / DAY) : null;
    opps.push({ p: 90, title: "集中验收积压", reason: `事实：${pendingThreads.length} 项待验收，最久一项「${titleOf.get(oldest.id)}」${age != null ? `已 ${age} 天` : "时间未知"}`, action: "建议：从最久的一项开始，逐项按证据判定通过/驳回", threadId: oldest.id });
  }
  for (const pt of patterns.filter((p) => p.kind === "cross_repeat").slice(0, 2)) {
    opps.push({ p: 80, title: "把重复请求沉淀为模板", reason: `事实：相似请求出现在 ${pt.count} 个对话（按文本相似度估算）`, action: `建议：${pt.suggestion}`, threadId: pt.threadIds[0] });
  }
  if (stats.active === 0 && lastActivity != null && now - lastActivity >= 2 * HOUR && (stats.pending + stats.failed) > 0) {
    opps.push({ p: 70, title: "利用空档清理", reason: `事实：当前无运行中任务，最近活动在 ${Math.floor((now - lastActivity) / HOUR)} 小时前，待处理 ${stats.pending + stats.failed} 项`, action: "建议：用这段空档处理 1 件待拍板事项，其余留白" });
  }
  if (stats.active >= 3 || stats.active + stats.failed + stats.pending >= 8) {
    opps.push({ p: 75, title: "收缩并行", reason: `事实：运行中 ${stats.active}、失败 ${stats.failed}、待验收 ${stats.pending}`, action: "建议：暂停新开对话，先清理失败与待验收" });
  }
  const worst = perThread.map(({ th, a }) => ({ th, n: a.corrections + a.retries })).sort((x, y) => y.n - x.n)[0];
  if (worst && worst.n >= 3) {
    opps.push({ p: 60, title: "先补验收条件", reason: `事实：「${titleOf.get(worst.th.id)}」检测到 ${worst.n} 次修正/重发信号（文本启发式估算）`, action: "建议：暂停追问，写下 3 条可检查的验收条件后再继续", threadId: worst.th.id });
  }
  const showcase = assets.filter((x) => ["creative", "design_demo", "research"].includes(x.topic) && !x.evidenceGap && !x.laterRejected);
  if (showcase.length) {
    const t = showcase[0];
    const same = showcase.filter((x) => x.topic === t.topic);
    const mv = same.filter((x) => x.verification.machine === "passed").length;
    opps.push({ p: 50, title: `整理${TOPIC_LABELS[t.topic]}案例`, reason: `事实：${same.length} 项${TOPIC_LABELS[t.topic]}类成果已收件且附证据（机器核验 ${mv} 项，其余仅手动确认，内容质量未经程序核验）`, action: "建议：挑一项补前后对比，归入本地作品/案例集（不外发）", threadId: t.threadId });
  }
  const opportunities = opps.sort((x, y) => y.p - x.p).slice(0, 5).map(({ p, ...rest }) => rest);

  const out = {
    stats,
    focus,
    patterns,
    assets,
    opportunities,
    outcomes,
    at: new Date(now).toISOString(),
    basis: {
      elapsedMs: "运行时长：每条用户消息到其后首条助手回复的 createdAt 差（墙钟，含排队/等待），缺时间戳的不计；不是机器执行时间，也不是人工耗时",
      netMinutes: "无人工耗时基线记录，净节省不计算（null）；可在浏览器本地「工时对照」自行填写实测值",
      interventions: "文本启发式估算信号（非实测）：插话纠偏 + 无回复重发 + 回复后修正 + 中止后恢复；目标自动推进轮次不计",
      handoffs: "相邻用户消息的目标模型提供方变化次数",
      verified: "已通过 = 机器核验通过 + 手动确认收件；手动确认不等于机器核验，见 outcomes",
      archived: "归档对话不参与任何统计",
    },
  };
  Object.defineProperty(out, "_stale", { value: stale, enumerable: false });
  Object.defineProperty(out, "_open", { value: open, enumerable: false });
  return out;
}
