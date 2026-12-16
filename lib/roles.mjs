// 执梦园三角色：用户按需触发，经 /run/garden-roles.sock（systemd Accept=yes）调用 role-worker.py。
// 只发送枚举 topic + 有界整数；不重试、不定时、不持久化（持久化/防重由集成端负责）。
import net from "node:net";
import { threadSignals, TOPICS, TOPIC_LABELS } from "./insights.mjs";

export const DEFAULT_SOCKET = "/run/garden-roles.sock";
export const ROLE_REQUEST_KEYS = Object.freeze([
  "v", "topic", "protected", "open", "urgent", "pending", "active", "stale",
  "evidence", "missing", "repeats", "crossRepeats", "corrections", "handoffs",
]);
const MAX_RESPONSE_BYTES = 32768;
const DEFAULT_TIMEOUT_MS = 170000; // > worker 内部总时限 150s

const clampInt = (n) => Math.max(0, Math.min(999, Number.isFinite(n) ? Math.trunc(n) : 0));
const clip = (s, n) => {
  const t = String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 构造发往 worker 的请求：仅白名单字段，全部为枚举或 0-999 整数。 */
export function buildRoleRequest(thread, threads, { protectedTime = false, now = Date.now() } = {}) {
  const s = threadSignals(thread, threads, now);
  const req = { v: 1, topic: TOPICS.includes(s.topic) ? s.topic : "general", protected: protectedTime ? 1 : 0 };
  for (const k of ROLE_REQUEST_KEYS) if (!(k in req)) req[k] = clampInt(s[k]);
  return req;
}

const PLAYBOOK = {
  dev: ["跑对应测试并贴出通过行数", "核对线上接口返回的版本号与预期一致", "写明回滚命令并确认上一版本可用"],
  drive_delivery: ["在本人已授权的网盘目录里核对文件数与大小是否与本地一致", "从本人授权目录独立下载一份，核对 SHA-256 与本地一致且能正常打开", "不新建分享链接、不对外转发；是否给他人由你本人另行决定"],
  business_payment: ["逐单核对带流水号的银行到账，发票/回执不算到账", "同一流水号只计一次，重复提交单列", "部分到账与超额到账单列，待人工确认"],
  design_demo: ["列出 3 个必须演示的关键画面", "在实际演示设备上完整走一遍并计时", "准备离线备份（PDF/视频）"],
  mobile_assistant: ["在真机上验证通知与权限弹窗", "断网/后台场景各测一次", "确认不读取通讯录等无关隐私数据"],
  research: ["每个结论附来源与日期", "写清样本范围与统计口径", "至少列 1 条反例或局限"],
  creative: ["对照目标读者与风格样例自查一遍", "记录字数，并写下与前文的一致性检查结果", "确认素材来源与版权"],
  general: ["写下 3 条可检查的完成标准", "对每条附上证据（截图/输出/链接）", "标出仍需你决定的事项"],
};

/** 本机规则：按当前对话类型、证据缺口与重复性生成可执行方案（无模型调用，可含本人原文，仅本地返回）。 */
export function buildLabPlan(thread, threads, { now = Date.now() } = {}) {
  const s = threadSignals(thread, threads, now);
  const lines = [`类型：${TOPIC_LABELS[s.topic] || TOPIC_LABELS.general}（本机规则，无模型调用）`];
  let i = 1;
  if (s.missing) {
    lines.push(`${i++}. 先补齐缺失证据 ${s.missing} 项：${s._missingItems.map((m) => clip(m, 40)).join("、") || "（未列明）"}`);
  } else if (!s.evidence) {
    lines.push(`${i++}. 当前交付没有附证据：按下面检查项逐条补证后再提交验收`);
  }
  for (const step of PLAYBOOK[s.topic] || PLAYBOOK.general) lines.push(`${i++}. ${step}`);
  if (s._assetForReuse) {
    const a = s._assetForReuse;
    const how = a.verification?.machine === "passed" ? "机器核验通过" : "仅手动确认收件，未经机器核验";
    lines.push(`${i++}. 已有相似成果「${clip(a.title, 40)}」（${how}${a.laterRejected ? "，之后有退回" : ""}）：可参考其步骤与 ${a.evidence.length} 条证据，按本次要求重新核对，不直接沿用结论`);
  } else if (s.crossRepeats >= 2) {
    lines.push(`${i++}. 相似请求出现在 ${s.crossRepeats} 个对话（文本相似度估算）：这次通过后会沉淀为清单供复用`);
  }
  if (s.repeats + s.corrections >= 2) {
    lines.push(`${i++}. 本对话检测到重复/修正信号 ${s.repeats + s.corrections} 次（启发式估算）：先写下验收条件再继续派单`);
  }
  if (s.handoffs >= 2) lines.push(`${i++}. 已切换模型 ${s.handoffs} 次：固定一个模型并附交接要点`);
  return lines.join("\n");
}

function requestSocket(socketPath, line, timeoutMs) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(r);
    };
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => finish({ err: `角色服务超时（${Math.round(timeoutMs / 1000)} 秒），未重发` }), timeoutMs);
    sock.on("connect", () => sock.write(line));
    sock.on("error", (e) => finish({ err: `角色服务不可用（${e.code || "连接失败"}）` }));
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > MAX_RESPONSE_BYTES) return finish({ err: "角色服务响应超长，已丢弃" });
      const nl = buf.indexOf(10);
      if (nl >= 0) finish({ raw: buf.subarray(0, nl).toString("utf8") });
    });
    sock.on("end", () => finish(buf.length ? { raw: buf.toString("utf8") } : { err: "角色服务未返回内容" }));
  });
}

function side(v, label) {
  if (v && typeof v === "object" && typeof v.ok === "boolean" && typeof v.text === "string") {
    return { ok: v.ok, text: clip(v.text, 3000), ...(typeof v.via === "string" ? { via: clip(v.via, 120) } : {}) };
  }
  return { ok: false, text: `${label}：角色服务响应格式无效` };
}

export async function consultRoles(thread, threads, {
  protectedTime = false,
  socketPath = process.env.GARDEN_ROLES_SOCK || DEFAULT_SOCKET,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = Date.now(),
} = {}) {
  const req = buildRoleRequest(thread, threads, { protectedTime, now });
  const lab = { ok: true, text: buildLabPlan(thread, threads, { now }), via: "本机规则" };
  const scope = `office：匿名事项数量→本地子进程 office.py 规则引擎按固定估算分钟算今日容量${protectedTime ? "（本次估算保留 240 分钟留白，不改日程/通知/优先级）" : ""}；lab：本机规则按缺口与已有成果给建议；review：预定义类型「${TOPIC_LABELS[req.topic]}」+ 有限计数→远端 Claude 单次运行（工具全关）。不含原文、标题、ID、路径、证据内容。`;
  const r = await requestSocket(socketPath, `${JSON.stringify(req)}\n`, timeoutMs);
  let office;
  let review;
  if (r.err) {
    office = { ok: false, text: r.err };
    review = { ok: false, text: r.err };
  } else {
    let obj = null;
    try { obj = JSON.parse(r.raw); } catch { /* handled below */ }
    if (obj && obj.v === 1 && obj.ok === false) {
      const why = `角色服务拒绝请求：${clip(obj.error, 120)}`;
      office = { ok: false, text: why };
      review = { ok: false, text: why };
    } else if (obj && obj.v === 1) {
      office = side(obj.office, "办事台");
      review = side(obj.review, "验收");
    } else {
      office = { ok: false, text: "角色服务响应不是有效 JSON" };
      review = { ok: false, text: "角色服务响应不是有效 JSON" };
    }
  }
  return { office, lab, review, scope, at: new Date().toISOString() };
}
