/**
 * 执梦园 · 仅在本浏览器内执行的两个工具：
 *   1. 回款核对：读取用户显式选择的 JSON/CSV，规则与 office.py reconcile 对齐，金额按整数分（BigInt）计算。
 *   2. 工时对照：用户自填的实测分钟数，只按 thread.id 存在本浏览器 localStorage。
 * 文件、原始数据与工时对照一律不发往后端/AI，不写入对话历史与日志。所有动态文本只用 textContent。
 */

/* ───────────────────────── 回款核对（纯函数） ───────────────────────── */

export const PAY_LIMITS = Object.freeze({ maxBytes: 1024 * 1024, maxRecords: 1000 });
export const PAY_KINDS = Object.freeze({ bank_credit: "银行到账", invoice: "发票", delivery_receipt: "送货回执" });
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MONEY_RE = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;
const OFFICE_KEYS = new Set(["tasks", "date", "protected", "payments"]);

/** 输入错误：只报位置与规则，不回显输入内容（同 office.py）。 */
export class PayInputError extends Error {}

function pid(v, field) {
  if (typeof v !== "string" || !ID_RE.test(v)) throw new PayInputError(`${field} 只能含字母数字_-，最长64`);
  return v;
}

/** 金额 → 整数分（BigInt）。正数、最多两位小数、不舍入、不接受科学计数法。 */
export function toCents(v, field = "金额") {
  if (typeof v === "boolean" || (typeof v !== "string" && typeof v !== "number")) {
    throw new PayInputError(`${field} 须为字符串或数字，如 "100.50"`);
  }
  const s = typeof v === "string" ? v : String(v);
  const m = MONEY_RE.exec(s);
  if (!m) throw new PayInputError(`${field} 须为正数且最多两位小数（不舍入，不接受科学计数法）`);
  const cents = BigInt(m[1]) * 100n + BigInt((m[2] || ".").slice(1).padEnd(2, "0"));
  if (cents <= 0n) throw new PayInputError(`${field} 须大于 0`);
  return cents;
}

export function formatCents(c) {
  const n = BigInt(c);
  const neg = n < 0n;
  const a = neg ? -n : n;
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
}

function list(p, key) {
  const v = p[key] ?? [];
  if (!Array.isArray(v) || v.length > PAY_LIMITS.maxRecords) throw new PayInputError(`payments.${key} 须为列表且不超过 ${PAY_LIMITS.maxRecords} 条`);
  return v;
}

/**
 * 与 office.py reconcile 同一规则：只按带流水号的银行到账判断；同一流水号只计一次；
 * 同流水号不同订单/金额整体拒绝；缺流水号不算已收；发票/送货回执不能证明到账；不推算收入。
 * 额外（仅提示、不改变判定）：同额但订单号不符的到账、每笔的证据与待核对原因。
 */
export function reconcilePayments(p) {
  if (!p || typeof p !== "object" || Array.isArray(p) || Object.keys(p).some((k) => k !== "orders" && k !== "records")) {
    throw new PayInputError("payments 须为 {orders, records}");
  }
  const orders = new Map();
  const merged = [];
  list(p, "orders").forEach((o, idx) => {
    const i = idx + 1;
    const keys = o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o).sort().join(",") : "";
    if (keys !== "amount,id") throw new PayInputError(`第${i}个订单须为 {id, amount}`);
    const oid = pid(o.id, `第${i}个订单 id`);
    const amt = toCents(o.amount, `第${i}个订单金额`);
    if (orders.has(oid)) {
      if (orders.get(oid) !== amt) throw new PayInputError(`第${i}个订单与前面同号订单金额冲突`);
      merged.push(i);
      return;
    }
    orders.set(oid, amt);
  });
  const st = new Map([...orders.keys()].map((k) => [k, { credit: 0n, refs: [], papers: [], paperRecords: [], noRef: [] }]));
  const seen = new Map();
  const unmatched = [];
  const missingRef = [];
  const duplicates = [];
  list(p, "records").forEach((r, idx) => {
    const i = idx + 1;
    const f = `第${i}条记录`;
    if (!r || typeof r !== "object" || Array.isArray(r)) throw new PayInputError(`${f} 字段须为 order_id/amount/kind[/ref]`);
    const keys = Object.keys(r);
    if (keys.some((k) => !["order_id", "amount", "kind", "ref"].includes(k)) || !["order_id", "amount", "kind"].every((k) => k in r)) {
      throw new PayInputError(`${f} 字段须为 order_id/amount/kind[/ref]`);
    }
    const kind = r.kind;
    if (typeof kind !== "string" || !Object.hasOwn(PAY_KINDS, kind)) throw new PayInputError(`${f} kind 须为 bank_credit/delivery_receipt/invoice 之一`);
    const oid = pid(r.order_id, `${f} order_id`);
    const amt = toCents(r.amount, `${f} 金额`);
    const ref = r.ref == null ? null : pid(r.ref, `${f} ref`);
    if (kind !== "bank_credit") {
      if (!st.has(oid)) unmatched.push({ record: i, order_id: oid, kind, amount: amt, note: "未匹配订单" });
      else {
        const o = st.get(oid);
        if (!o.papers.includes(PAY_KINDS[kind])) o.papers.push(PAY_KINDS[kind]);
        o.paperRecords.push(i);
      }
      return;
    }
    if (ref == null) {
      missingRef.push({ record: i, order_id: oid, amount: amt, note: "银行记录缺流水号，不算已收" });
      if (st.has(oid)) st.get(oid).noRef.push(i);
      return;
    }
    if (seen.has(ref)) {
      const first = seen.get(ref);
      if (first.oid !== oid || first.amt !== amt) throw new PayInputError(`${f} 与第${first.i}条记录流水号相同但订单或金额不同，拒绝`);
      duplicates.push({ record: i, same_as_record: first.i, ref, note: "同一流水重复提交，只计一次" });
      return;
    }
    seen.set(ref, { i, oid, amt });
    if (!st.has(oid)) {
      unmatched.push({ record: i, order_id: oid, amount: amt, kind, ref, note: "未匹配订单，不算已收" });
      return;
    }
    const o = st.get(oid);
    o.credit += amt;
    o.refs.push({ ref, record: i, amount: amt });
  });

  const unmatchedCredits = unmatched.filter((u) => u.kind === "bank_credit");
  const out = [];
  for (const [oid, amt] of orders) {
    const o = st.get(oid);
    const got = o.credit;
    const why = [];
    let status;
    let level;
    if (got === amt) {
      status = "已收";
      level = "ok";
    } else if (got === 0n) {
      why.push("无带流水号的银行到账，不能判断是否已收");
      if (o.papers.length) why.push(`有${o.papers.join("/")}，不能代替到账`);
      if (o.noRef.length) why.push("有缺流水号的银行记录，不算已收");
      status = `待核实（${why.join("；")}）`;
      level = "pending";
    } else if (got < amt) {
      status = "部分到账，未算已收";
      why.push(`已到 ${formatCents(got)}，应收 ${formatCents(amt)}，差 ${formatCents(amt - got)}`);
      level = "partial";
    } else {
      status = "超额到账，需人工核对";
      why.push(`已到 ${formatCents(got)}，应收 ${formatCents(amt)}，多 ${formatCents(got - amt)}`);
      level = "over";
    }
    if (level !== "ok") {
      const same = unmatchedCredits.filter((u) => u.amount === amt - got);
      if (same.length) why.push(`第 ${same.map((u) => u.record).join("、")} 条到账金额与差额相同但订单号不符，未自动归入，请人工核对`);
    }
    const evidence = [];
    for (const r of o.refs) evidence.push(`第${r.record}条银行到账 流水号 ${r.ref} · ${formatCents(r.amount)}`);
    if (o.paperRecords.length) evidence.push(`第 ${o.paperRecords.join("、")} 条为${o.papers.join("/")}（不证明到账）`);
    if (o.noRef.length) evidence.push(`第 ${o.noRef.join("、")} 条银行记录缺流水号（不计入）`);
    const dup = duplicates.filter((d) => o.refs.some((r) => r.ref === d.ref));
    if (dup.length) evidence.push(`第 ${dup.map((d) => d.record).join("、")} 条为重复流水，只计一次`);
    if (!evidence.length) evidence.push("没有任何相关记录");
    out.push({
      order_id: oid, amount: amt, credited: got, bank_refs: o.refs.map((r) => r.ref),
      status, level, why, evidence,
    });
  }
  return {
    orders: out, unmatched, missing_ref: missingRef, duplicates, merged_orders: merged,
    note: "只按带流水号的银行到账判断；不推算真实收入",
  };
}

/** 接受 {orders, records} 或 office.py 自身外包 {payments:{...}, tasks?, date?, protected?}（只用 payments）。 */
export function extractPayments(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new PayInputError("顶层须为对象：{orders, records} 或 {payments: {...}}");
  if ("payments" in obj) {
    const extra = Object.keys(obj).filter((k) => !OFFICE_KEYS.has(k));
    if (extra.length) throw new PayInputError(`含 ${extra.length} 个未知字段（只接受 tasks/date/protected/payments）`);
    return obj.payments;
  }
  return obj;
}

const CSV_HEADERS = {
  order_id: ["order_id", "订单号", "订单"],
  amount: ["amount", "金额"],
  kind: ["kind", "类型"],
  ref: ["ref", "流水号"],
};
const CSV_KINDS = {
  order: "order", 订单: "order", 应收: "order",
  bank_credit: "bank_credit", 银行到账: "bank_credit", 到账: "bank_credit",
  invoice: "invoice", 发票: "invoice",
  delivery_receipt: "delivery_receipt", 送货回执: "delivery_receipt", 回执: "delivery_receipt",
};

/** RFC 4180 风格的最小 CSV 解析（引号、转义、CRLF、BOM）。 */
export function parseCsvRows(text) {
  const s = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 1; } else q = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i += 1;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (q) throw new PayInputError("CSV 引号未闭合");
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** CSV：表头 订单号,金额,类型,流水号（或英文 order_id,amount,kind,ref）；类型=订单 的行是应收订单。 */
export function csvToPayments(text) {
  const rows = parseCsvRows(text);
  if (!rows.length) throw new PayInputError("CSV 为空");
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = {};
  for (const [key, names] of Object.entries(CSV_HEADERS)) {
    const idx = head.findIndex((h) => names.includes(h));
    if (idx >= 0) col[key] = idx;
  }
  if (head.some((h) => h && !Object.values(CSV_HEADERS).flat().includes(h))) throw new PayInputError("CSV 表头只接受 订单号/金额/类型/流水号（或 order_id/amount/kind/ref）");
  for (const k of ["order_id", "amount", "kind"]) if (col[k] == null) throw new PayInputError("CSV 表头须含 订单号、金额、类型 三列");
  if (rows.length - 1 > PAY_LIMITS.maxRecords * 2) throw new PayInputError(`CSV 超过 ${PAY_LIMITS.maxRecords * 2} 行`);
  const orders = [];
  const records = [];
  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    if (r.length > head.length) throw new PayInputError(`CSV 第${line}行列数多于表头`);
    const kind = CSV_KINDS[(r[col.kind] ?? "").trim()];
    if (!kind) throw new PayInputError(`CSV 第${line}行 类型 须为 订单/银行到账/发票/送货回执`);
    const id = (r[col.order_id] ?? "").trim();
    const amount = (r[col.amount] ?? "").trim();
    const ref = col.ref == null ? "" : (r[col.ref] ?? "").trim();
    if (kind === "order") {
      if (ref) throw new PayInputError(`CSV 第${line}行 订单行不应有流水号`);
      orders.push({ id, amount });
    } else {
      records.push(ref ? { order_id: id, amount, kind, ref } : { order_id: id, amount, kind });
    }
  });
  return { orders, records };
}

/** 文本 → payments。kind 由文件名或内容判断；错误只报位置，不回显内容。 */
export function parsePaymentFile(name, text) {
  const n = String(name || "").toLowerCase();
  const t = String(text ?? "");
  if (t.length > PAY_LIMITS.maxBytes) throw new PayInputError(`文件超过 ${PAY_LIMITS.maxBytes / 1024} KB 上限`);
  const trimmed = t.replace(/^﻿/, "").trim();
  if (n.endsWith(".json") || (!n.endsWith(".csv") && /^[{[]/.test(trimmed))) {
    let obj;
    try { obj = JSON.parse(trimmed); } catch { throw new PayInputError("JSON 格式无效（未显示原文）"); }
    return extractPayments(obj);
  }
  if (n.endsWith(".csv") || n.endsWith(".txt") || !n) return csvToPayments(trimmed);
  throw new PayInputError("只支持 .json 或 .csv 文件");
}

export const PAYMENT_SAMPLE_JSON = JSON.stringify({
  orders: [{ id: "SO-1001", amount: "1200.00" }, { id: "SO-1002", amount: "800.00" }, { id: "SO-1003", amount: "500.00" }],
  records: [
    { order_id: "SO-1001", amount: "1200.00", kind: "bank_credit", ref: "BK20261201001" },
    { order_id: "SO-1001", amount: "1200.00", kind: "bank_credit", ref: "BK20261201001" },
    { order_id: "SO-1002", amount: "800.00", kind: "invoice" },
    { order_id: "SO-1002", amount: "800.00", kind: "delivery_receipt" },
    { order_id: "SO-1003", amount: "300.00", kind: "bank_credit", ref: "BK20261203007" },
    { order_id: "SO-1003", amount: "200.00", kind: "bank_credit" },
  ],
}, null, 2);

export const PAYMENT_SAMPLE_CSV = [
  "订单号,金额,类型,流水号",
  "SO-1001,1200.00,订单,",
  "SO-1002,800.00,订单,",
  "SO-1001,1200.00,银行到账,BK20261201001",
  "SO-1002,800.00,发票,",
  "SO-1002,800.00,送货回执,",
  "",
].join("\r\n");

/* ───────────────────────── 工时对照（纯函数） ───────────────────────── */

export const EFFORT_PREFIX = "garden.effortCompare.v1:";
export const EFFORT_MAX_MIN = 10000;

/** 校验用户自填的分钟数；空值 = 未知，不代填。 */
export function parseMinutes(raw, label) {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: true, value: null };
  if (!/^\d{1,5}$/.test(s)) return { ok: false, error: `${label}须为 0–${EFFORT_MAX_MIN} 的整数分钟` };
  const v = Number(s);
  if (v > EFFORT_MAX_MIN) return { ok: false, error: `${label}须为 0–${EFFORT_MAX_MIN} 的整数分钟` };
  return { ok: true, value: v };
}

/** 净值 = 无 AI 基线人工分钟 − 实际个人投入分钟（含提示、复核、返工）。任一缺失则未知。 */
export function computeEffort(baselineMin, actualMin) {
  if (baselineMin == null || actualMin == null) return { known: false, text: "未知：两项实测都填写后才计算，不估算、不代填" };
  if (baselineMin <= 0) return { known: false, text: "未知：基线须大于 0 分钟" };
  const net = baselineMin - actualMin;
  const pct = Math.round((net / baselineMin) * 100);
  if (net > 0) return { known: true, net, pct, tone: "ok", text: `净节省 ${net} 分钟（约 ${pct}%）` };
  if (net === 0) return { known: true, net, pct: 0, tone: "info", text: "持平：没有节省" };
  return { known: true, net, pct, tone: "bad", text: `净值为负：多花 ${-net} 分钟（${pct}%）` };
}

export function effortKey(threadId) {
  return `${EFFORT_PREFIX}${String(threadId)}`;
}

/** 读取：none / ok / error（不可读时不覆盖原数据）。 */
export function loadEffort(storage, threadId) {
  if (!threadId) return { state: "none" };
  let raw;
  try {
    raw = storage?.getItem(effortKey(threadId));
  } catch {
    return { state: "error", error: "本浏览器存储不可用（可能是隐私模式或被禁用），无法读取已保存的对照" };
  }
  if (raw == null) return { state: "none" };
  try {
    const r = JSON.parse(raw);
    const ok = r && r.v === 1 && Number.isInteger(r.baselineMin) && Number.isInteger(r.actualMin)
      && r.baselineMin >= 0 && r.actualMin >= 0 && r.baselineMin <= EFFORT_MAX_MIN && r.actualMin <= EFFORT_MAX_MIN;
    if (!ok) return { state: "error", error: "已保存的对照格式无法识别，未使用（原数据未删除，可手动清除）" };
    return { state: "ok", record: { baselineMin: r.baselineMin, actualMin: r.actualMin, savedAt: typeof r.savedAt === "string" ? r.savedAt : "" } };
  } catch {
    return { state: "error", error: "已保存的对照无法解析，未使用（原数据未删除，可手动清除）" };
  }
}

export function saveEffort(storage, threadId, { baselineMin, actualMin }, now = new Date()) {
  if (!threadId) return { ok: false, error: "没有当前对话" };
  if (!Number.isInteger(baselineMin) || !Number.isInteger(actualMin)) return { ok: false, error: "两项都须填写整数分钟" };
  const rec = { v: 1, baselineMin, actualMin, savedAt: now.toISOString() };
  try {
    storage.setItem(effortKey(threadId), JSON.stringify(rec));
    return { ok: true, record: rec };
  } catch {
    return { ok: false, error: "保存失败：本浏览器存储不可用或已满，未保存" };
  }
}

export function clearEffort(storage, threadId) {
  try {
    storage.removeItem(effortKey(threadId));
    return { ok: true };
  } catch {
    return { ok: false, error: "清除失败：本浏览器存储不可用" };
  }
}

/* ───────────────────────── DOM ───────────────────────── */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(text, className = "garden-btn") {
  const b = el("button", className, text);
  b.type = "button";
  return b;
}

function statusLine() {
  const p = el("p", "garden-local-status");
  p.setAttribute("role", "status");
  p.setAttribute("aria-live", "polite");
  return p;
}

let uid = 0;
const nextId = (p) => `${p}-${(uid += 1)}`;

function sampleLink(text, filename, content, mime, deps) {
  const a = el("a", "garden-btn is-link", text);
  a.href = "#";
  a.setAttribute("download", filename);
  a.addEventListener("click", (e) => {
    const make = deps?.createObjectURL || ((b) => URL.createObjectURL(b));
    const revoke = deps?.revokeObjectURL || ((u) => URL.revokeObjectURL(u));
    const url = make(new Blob([content], { type: mime }));
    a.href = url;
    // 让浏览器用这个 href 完成本次下载后再释放
    setTimeout(() => { revoke(url); a.href = "#"; }, 4000);
    if (deps?.onSample) { e.preventDefault?.(); deps.onSample(filename, content); }
  });
  return a;
}

const LEVEL_TONE = { ok: "ok", pending: "warn", partial: "warn", over: "bad" };

/** 渲染核对结果：全部 textContent。 */
export function renderReconcile(result) {
  const box = el("div", "garden-pay-result");
  const counts = { ok: 0, pending: 0, partial: 0, over: 0 };
  for (const o of result.orders) counts[o.level] += 1;
  box.appendChild(el("p", "garden-section-hint",
    `${result.orders.length} 个订单：已收 ${counts.ok}，待核实 ${counts.pending}，部分到账 ${counts.partial}，超额 ${counts.over}。${result.note}。`));
  const ul = el("ul", "garden-pay-list");
  for (const o of result.orders) {
    const li = el("li", "garden-pay-item");
    const head = el("div", "garden-row-text");
    head.append(el("strong", "", `${o.order_id} · 应收 ${formatCents(o.amount)} · 已到 ${formatCents(o.credited)}`),
      el("span", `garden-badge tone-${LEVEL_TONE[o.level]}`, o.level === "pending" ? "待核实" : o.status));
    li.appendChild(head);
    if (o.level !== "ok" && o.why.length) li.appendChild(el("p", "garden-row-gap", `为什么待核对：${o.why.join("；")}`));
    li.appendChild(el("p", "garden-row-reason", `当前证据：${o.evidence.join("；")}`));
    ul.appendChild(li);
  }
  box.appendChild(ul);
  const extra = [];
  for (const u of result.unmatched) extra.push(`第${u.record}条${PAY_KINDS[u.kind]}：订单号 ${u.order_id} 不在订单列表，${u.note}`);
  for (const m of result.missing_ref) extra.push(`第${m.record}条银行记录（订单 ${m.order_id}，${formatCents(m.amount)}）缺流水号，不算已收，请补流水号`);
  for (const d of result.duplicates) extra.push(`第${d.record}条与第${d.same_as_record}条流水号 ${d.ref} 相同，只计一次`);
  if (result.merged_orders.length) extra.push(`第 ${result.merged_orders.join("、")} 个订单与前面同号同额，已合并`);
  if (extra.length) {
    box.appendChild(el("h4", "garden-sub is-gap", `其他需核对 ${extra.length} 项`));
    const ul2 = el("ul", "garden-list is-gap");
    for (const x of extra) ul2.appendChild(el("li", "", x));
    box.appendChild(ul2);
  }
  return box;
}

/**
 * 「回款核对」折叠区：只读用户显式选择的文件，在本机计算；不调用任何接口。
 * deps 可注入 readFile(file) 便于测试。
 */
export function buildPaymentSection(deps = {}) {
  const details = el("details", "garden-details garden-local");
  details.appendChild(el("summary", "", "回款核对（本地文件，可选）"));
  details.appendChild(el("p", "garden-section-hint",
    "选择导出的 JSON 或 CSV，在本浏览器内按 office.py 同一规则核对：只认带流水号的银行到账；发票、送货回执不能证明到账；同一流水号只计一次。文件不上传、不发给 AI、不保存，关闭窗口即消失。"));
  const fmt = el("details", "garden-details");
  fmt.appendChild(el("summary", "", "文件格式与样例"));
  fmt.append(
    el("p", "garden-row-reason", "JSON：{\"orders\":[{\"id\",\"amount\"}],\"records\":[{\"order_id\",\"amount\",\"kind\",\"ref\"?}]}，kind 为 bank_credit（银行到账）/invoice（发票）/delivery_receipt（送货回执）；也接受 office.py 输入外包 {\"payments\":{...}}。"),
    el("p", "garden-row-reason", "CSV：表头 订单号,金额,类型,流水号；类型为 订单/银行到账/发票/送货回执，类型=订单 的行是应收订单。金额最多两位小数，如 1200.00，不要千分位。"),
    el("p", "garden-row-reason", `上限：${PAY_LIMITS.maxBytes / 1024} KB，订单与记录各 ${PAY_LIMITS.maxRecords} 条；编号只能含字母数字_-。`),
  );
  const samples = el("div", "garden-actions");
  samples.append(
    sampleLink("下载 JSON 样例", "回款核对样例.json", PAYMENT_SAMPLE_JSON, "application/json", deps),
    sampleLink("下载 CSV 样例", "回款核对样例.csv", `﻿${PAYMENT_SAMPLE_CSV}`, "text/csv", deps),
  );
  fmt.appendChild(samples);
  details.appendChild(fmt);

  const id = nextId("garden-pay-file");
  const label = el("label", "garden-field");
  label.htmlFor = id;
  label.setAttribute("for", id);
  label.appendChild(el("span", "", "选择回款文件（JSON 或 CSV）"));
  const input = document.createElement("input");
  input.type = "file";
  input.id = id;
  input.accept = ".json,.csv,application/json,text/csv";
  input.setAttribute("aria-describedby", `${id}-status`);
  label.appendChild(input);
  details.appendChild(label);
  const status = statusLine();
  status.id = `${id}-status`;
  const out = el("div", "garden-pay-out");
  details.append(status, out);

  let token = 0;
  async function onFile(file) {
    const my = ++token;
    out.replaceChildren(); // 更换文件或出错时，旧结果立即消失
    if (!file) { status.textContent = "未选择文件。"; return; }
    if (file.size > PAY_LIMITS.maxBytes) { status.textContent = `文件超过 ${PAY_LIMITS.maxBytes / 1024} KB 上限，未读取。`; return; }
    status.textContent = "正在本机核对…";
    let result;
    try {
      const text = deps.readFile ? await deps.readFile(file) : await file.text();
      if (my !== token) return;
      result = reconcilePayments(parsePaymentFile(file.name, text));
    } catch (err) {
      if (my !== token) return;
      out.replaceChildren();
      status.textContent = `无法核对：${err instanceof PayInputError ? err.message : "文件读取失败"}。未显示任何旧结果。`;
      return;
    }
    if (my !== token) return;
    out.replaceChildren(renderReconcile(result));
    status.textContent = `核对完成：${result.orders.length} 个订单（仅本机计算，未上传）。`;
  }
  input.addEventListener("change", () => void onFile(input.files?.[0] || null));
  details._onFile = onFile; // 测试钩子
  return details;
}

/**
 * 「工时对照」折叠区：只对当前对话，按 thread.id 存本浏览器；不传后端、不进三方复核。
 * deps: { threadId, threadTitle, storage, drafts:Map, now }
 */
export function buildEffortSection({ threadId, threadTitle = "", storage, drafts, now } = {}) {
  const details = el("details", "garden-details garden-local");
  details.appendChild(el("summary", "", "工时对照（当前对话，可选）"));
  if (!threadId) {
    details.appendChild(el("p", "garden-empty", "请先选择一个对话。"));
    return details;
  }
  details.appendChild(el("p", "garden-section-hint",
    `对话：${threadTitle || "未命名对话"}。仅在你确有实测/记录时填写；空着就是“未知”，系统不估算、不代填。这里的分钟是你本人的投入，和上方“回复等待时长”（墙钟，含排队）不是一回事。只保存在本浏览器（按对话 ID），不上传、不进入三方复核。`));
  const loaded = loadEffort(storage, threadId);
  const draft = drafts?.get(threadId) || null;
  const status = statusLine();
  const form = el("div", "garden-effort");
  const mk = (labelText, hint, value) => {
    const fid = nextId("garden-effort");
    const wrap = el("label", "garden-field");
    wrap.setAttribute("for", fid);
    wrap.htmlFor = fid;
    wrap.append(el("span", "", labelText));
    const inp = document.createElement("input");
    inp.id = fid;
    inp.type = "text";
    inp.inputMode = "numeric";
    inp.setAttribute("inputmode", "numeric");
    inp.autocomplete = "off";
    inp.setAttribute("aria-describedby", `${fid}-hint`);
    inp.value = value == null ? "" : String(value);
    const h = el("span", "garden-stat-note", hint);
    h.id = `${fid}-hint`;
    wrap.append(inp, h);
    form.appendChild(wrap);
    return inp;
  };
  const rec = loaded.state === "ok" ? loaded.record : null;
  const base = mk("同类无 AI 基线（人工分钟）", "以前不用 AI 做同类事的实测/记录分钟", draft ? draft.b : rec?.baselineMin);
  const act = mk("本次实际个人投入（总分钟）", "含写提示、等待中处理、复核与返工的你本人时间", draft ? draft.a : rec?.actualMin);
  const result = el("p", "garden-effort-result");
  const showResult = (b, a) => {
    const r = computeEffort(b, a);
    result.textContent = r.text;
    result.dataset.tone = r.known ? r.tone : "";
  };
  const actions = el("div", "garden-actions");
  const save = button("保存到本浏览器", "garden-btn is-primary");
  const clear = button("清除本对话记录");
  actions.append(save, clear);
  details.append(form, result, actions, status);

  if (loaded.state === "error") status.textContent = loaded.error;
  else if (rec) status.textContent = `已读取本浏览器保存的对照${rec.savedAt ? `（${rec.savedAt.slice(0, 16).replace("T", " ")}）` : ""}。`;
  else status.textContent = "本对话还没有工时对照：未知。";
  clear.disabled = loaded.state === "none";
  const current = () => {
    const b = parseMinutes(base.value, "基线");
    const a = parseMinutes(act.value, "实际投入");
    return { b, a };
  };
  const refresh = () => {
    const { b, a } = current();
    if (!b.ok || !a.ok) { result.textContent = (b.ok ? a : b).error; result.dataset.tone = "bad"; return; }
    showResult(b.value, a.value);
  };
  refresh();
  for (const inp of [base, act]) {
    inp.addEventListener("input", () => {
      drafts?.set(threadId, { b: base.value, a: act.value }); // 未保存的输入只留在内存，重开窗口不丢
      refresh();
    });
  }
  save.addEventListener("click", () => {
    const { b, a } = current();
    if (!b.ok || !a.ok) { status.textContent = (b.ok ? a : b).error; return; }
    if (b.value == null || a.value == null) { status.textContent = "两项都填写实测值后才能保存；没有实测就保持未知。"; return; }
    const r = saveEffort(storage, threadId, { baselineMin: b.value, actualMin: a.value }, now ? now() : new Date());
    status.textContent = r.ok ? "已保存到本浏览器（未上传）。" : r.error;
    if (r.ok) { drafts?.delete(threadId); clear.disabled = false; }
  });
  clear.addEventListener("click", () => {
    const r = clearEffort(storage, threadId);
    if (!r.ok) { status.textContent = r.error; return; }
    drafts?.delete(threadId);
    base.value = "";
    act.value = "";
    refresh();
    clear.disabled = true;
    status.textContent = "已清除本对话的工时对照，现在为未知。";
  });
  details._inputs = { base, act, save, clear, result, status }; // 测试钩子
  return details;
}
