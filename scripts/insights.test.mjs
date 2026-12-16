import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildInsights, analyzeThread, classifyThread, features, similarity, normalizeText, threadSignals,
} from "../lib/insights.mjs";
import { buildRoleRequest, buildLabPlan, consultRoles, ROLE_REQUEST_KEYS } from "../lib/roles.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const at = (h) => new Date(NOW - h * 3600000).toISOString();
const U = (id, content, h, extra = {}) => ({ id, role: "user", provider: "claude", content, createdAt: at(h), ...extra });
const A = (id, content, h, extra = {}) => ({ id, role: "assistant", provider: "claude", content, createdAt: at(h), ...extra });

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function fixture() {
  return [
    {
      id: "th-login-1", title: "修复登录页样式", updatedAt: at(100),
      goal: { status: "completed", criteria: "1. 按钮居中\n2. 手机端不溢出；node --test 通过" },
      turns: [
        U("t1", "修复登录页面的按钮样式问题，手机端溢出", 101),
        A("t2", "已修改 css", 100.9),
        U("t3", "还是不对，按钮没变化", 100.8),
        A("t4", "已修复并截图", 100.5, { delivery: { id: "d-1", status: "verified", summary: "登录页按钮居中且手机端不溢出", evidence: ["截图 before/after", "node --test 12/12 通过"], missing: [], updatedAt: at(100) } }),
      ],
    },
    {
      id: "th-login-2", title: "登录页又歪了", updatedAt: at(30),
      delivery: { id: "d-2", status: "pending", summary: "调整样式", evidence: [], missing: ["手机截图", "回归测试"], updatedAt: at(30) },
      turns: [
        U("t5", "修复登录页的按钮样式问题，手机端溢出了", 31),
        A("t6", "改好了", 30.5),
        U("t7", "修复登录页的按钮样式问题，手机端溢出了！", 30.4, { provider: "codex" }),
        A("t8", "再次修改", 30.2, { provider: "codex" }),
      ],
    },
    {
      id: "th-pay", title: "核对 11 月回款与发票", updatedAt: at(50),
      liveRun: { status: "failed", error: "Execution outcome unknown" },
      turns: [U("t9", "帮我核对11月的回款和发票流水", 50), A("t10", "部分完成\n\n> ⚠️ 任务超过 30 分钟无新进展", 49), U("t11", "继续核对剩余订单", 48)],
    },
    {
      id: "th-goal", title: "🎯 发布 2.23", updatedAt: at(5),
      goal: { status: "pending_review", text: "发布 2.23 并验证线上版本" },
      turns: [
        U("g1", "[🎯 目标自动推进 · 第 1/5 轮]\n最终目标：发布 2.23 并验证线上版本\n请制定步骤", 6, { clientRequestId: "goal-x-r1" }),
        A("g2", "第一轮", 5.8),
        U("g3", "[🎯 目标自动推进 · 第 2/5 轮]\n最终目标：发布 2.23 并验证线上版本", 5.7, { clientRequestId: "goal-x-r2" }),
        A("g4", "第二轮", 5.5),
      ],
    },
    {
      id: "th-archived", title: "修复登录页样式（旧）", archived: true, updatedAt: at(1),
      liveRun: { status: "failed" },
      delivery: { id: "d-old", status: "verified", summary: "旧", evidence: ["x"], missing: [] },
      turns: [U("a1", "修复登录页面的按钮样式问题，手机端溢出", 2), A("a2", "ok", 1)],
    },
    {
      id: "th-novel", title: "短篇小说第三章", updatedAt: at(20),
      liveRun: { status: "running" },
      turns: [U("n1", "续写小说第三章，保持人物口吻", 21), A("n2", "初稿", 20.5, { delivery: { id: "d-n", status: "confirmed", summary: "第三章初稿", evidence: ["字数 3200", "人物口吻与前两章一致"], missing: [], updatedAt: at(20) } })],
    },
    { id: "th-notime", title: "无时间戳", turns: [{ id: "x1", role: "user", content: "测试" }, { id: "x2", role: "assistant", content: "好" }] },
  ];
}

test("normalize/features/similarity: 去噪后相似聚合，无关文本不相似", () => {
  assert.equal(normalizeText("见 https://a.b/c 和 /srv/x/y.js 共 12 处 abcdef0123"), "见 和 共 # 处");
  const a = features("修复登录页面的按钮样式问题");
  const b = features("修复登录页的按钮样式问题");
  const c = features("核对十一月回款与发票流水");
  assert.ok(similarity(a, b) >= 0.5);
  assert.ok(similarity(a, c) < 0.2);
  assert.ok(features("fix the login button css").has("login"));
});

test("classifyThread: 按标题/目标/首轮人工请求归类", () => {
  const th = fixture();
  assert.equal(classifyThread(th[2]), "business_payment");
  assert.equal(classifyThread(th[5]), "creative");
  assert.equal(classifyThread(th[3]), "dev");
  assert.equal(classifyThread({ title: "网盘交付", turns: [U("1", "把成品上传到阿里云盘并给分享链接", 1)] }), "drive_delivery");
  assert.equal(classifyThread({ title: "新对话", turns: [U("1", "今天吃什么", 1)] }), "general");
});

test("analyzeThread: 计时只用实有时间戳，自动轮次不算介入，区分修正/重发/恢复/切模型", () => {
  const [login1, login2, pay, goal] = fixture();
  const a1 = analyzeThread(login1);
  assert.equal(a1.timedRuns, 2);
  assert.equal(a1.elapsedMs, Math.round(0.1 * 3600000) + Math.round(0.3 * 3600000));
  assert.equal(a1.corrections, 1);
  const a2 = analyzeThread(login2);
  assert.equal(a2.corrections, 1, "回复后重复原要求 = 修正");
  assert.equal(a2.handoffs, 1);
  assert.equal(a2.sameThreadRepeats, 1);
  const ap = analyzeThread(pay);
  assert.equal(ap.recoveries, 1);
  assert.equal(ap.corrections, 0, "中止后继续属于必要介入，不算修正");
  const ag = analyzeThread(goal);
  assert.equal(ag.corrections + ag.retries + ag.steers + ag.recoveries, 0);
  assert.equal(ag.timedRuns, 2);
  const retry = analyzeThread({ turns: [U("1", "生成本周周报草稿", 3), U("2", "生成本周的周报草稿", 2.9), U("3", "顺便加上图表", 2.8, { steered: true })] });
  assert.equal(retry.retries, 1);
  assert.equal(retry.steers, 1);
  assert.equal(retry.timedRuns, 0);
  const bad = analyzeThread({ turns: [U("1", "x", 1), A("2", "y", 2)] });
  assert.equal(bad.timedRuns, 0, "回复早于提问的时间戳不计时");
});

test("buildInsights: 聚合统计、忽略归档、净节省 null、口径标注", () => {
  const threads = deepFreeze(fixture());
  const before = JSON.stringify(threads);
  const r = buildInsights(threads, NOW);
  assert.equal(JSON.stringify(threads), before, "不修改入参");
  assert.deepEqual(Object.keys(r.stats), ["threads", "active", "pending", "failed", "verified", "elapsedMs", "timedRuns", "interventions", "handoffs", "netMinutes"]);
  assert.equal(r.stats.threads, 6);
  assert.equal(r.stats.active, 1);
  assert.equal(r.stats.pending, 2);
  assert.equal(r.stats.failed, 1);
  assert.equal(r.stats.verified, 2);
  assert.equal(r.stats.netMinutes, null);
  assert.equal(r.stats.handoffs, 1);
  assert.equal(r.stats.interventions, 3); // login1 修正 + login2 修正 + pay 恢复
  assert.equal(r.stats.timedRuns, 2 + 2 + 1 + 2 + 1);
  assert.ok(r.basis.elapsedMs.includes("不是人工耗时"));
  for (const part of [r.focus, r.patterns, r.assets, r.opportunities]) {
    assert.ok(!JSON.stringify(part).includes("th-archived"));
  }
});

test("buildInsights: 跨任务重复聚类 + 复用已验收成果", () => {
  const r = buildInsights(fixture(), NOW);
  const cross = r.patterns.find((p) => p.kind === "cross_repeat");
  assert.ok(cross);
  assert.deepEqual([...cross.threadIds].sort(), ["th-login-1", "th-login-2"]);
  assert.equal(cross.count, 2);
  assert.match(cross.suggestion, /修复登录页样式/);
  assert.ok(r.patterns.some((p) => p.kind === "same_thread_repeat" && p.threadIds.includes("th-login-2")));
  assert.ok(r.patterns.some((p) => p.kind === "handoff" && p.count === 1));
  assert.ok(r.patterns.some((p) => p.kind === "necessary" && p.threadIds.includes("th-pay")));
  // 仅关键词不构成重复：不同主题但都含“修复”
  const r2 = buildInsights([
    { id: "x", turns: [U("1", "修复打印机驱动安装失败", 3)] },
    { id: "y", turns: [U("2", "修复登录页面的按钮样式问题", 2)] },
  ], NOW);
  assert.equal(r2.patterns.filter((p) => p.kind === "cross_repeat").length, 0);
});

test("buildInsights: 成果保留证据、来源、可复用步骤，不臆造", () => {
  const r = buildInsights(fixture(), NOW);
  assert.equal(r.assets.length, 2);
  const login = r.assets.find((x) => x.threadId === "th-login-1");
  assert.equal(login.summary, "登录页按钮居中且手机端不溢出");
  assert.deepEqual(login.evidence, ["截图 before/after", "node --test 12/12 通过"]);
  assert.deepEqual(login.source, { threadId: "th-login-1", turnId: "t4", deliveryId: "d-1" });
  assert.deepEqual(login.steps, ["修复登录页面的按钮样式问题，手机端溢出", "还是不对，按钮没变化"]);
  assert.deepEqual(login.checklist, ["按钮居中", "手机端不溢出", "node --test 通过"]);
  assert.equal(login.updatedAt, at(100));
  const none = buildInsights([{ id: "p", title: "t", delivery: { id: "d", status: "verified", evidence: [] }, turns: [] }], NOW);
  assert.equal(none.assets[0].evidenceGap, true);
  assert.deepEqual(none.assets[0].evidence, []);
  assert.equal(buildInsights([{ id: "q", delivery: { status: "rejected" }, turns: [] }], NOW).assets.length, 0);
});

test("buildInsights: focus 最多 3 件、按需拍板优先级；机会区分事实与建议", () => {
  const extra = Array.from({ length: 4 }, (_, i) => ({ id: `f${i}`, title: `失败${i}`, updatedAt: at(10 + i), liveRun: { status: "failed" }, turns: [] }));
  const r = buildInsights([...fixture(), ...extra], NOW);
  assert.equal(r.focus.length, 3);
  assert.equal(r.focus[0].threadId, "th-goal");
  assert.equal(r.focus[1].threadId, "th-login-2");
  assert.match(r.focus[1].reason, /缺 2 项证据/);
  assert.ok(r.opportunities.length <= 5);
  for (const o of r.opportunities) {
    assert.match(o.reason, /^事实：/);
    assert.match(o.action, /^建议：/);
  }
  const backlog = r.opportunities.find((o) => o.title === "集中验收积压");
  assert.equal(backlog.threadId, "th-login-2");
  assert.ok(r.opportunities.some((o) => o.title === "收缩并行"));
  assert.ok(r.opportunities.some((o) => o.title === "把重复请求沉淀为模板"));
  assert.ok(r.opportunities.some((o) => o.title === "整理创作案例"));
  const idle = buildInsights([{ id: "i", title: "x", updatedAt: at(5), liveRun: { status: "failed" }, turns: [] }], NOW);
  assert.ok(idle.opportunities.some((o) => o.title === "利用空档清理" && /5 小时前/.test(o.reason)));
  const empty = buildInsights([], NOW);
  assert.deepEqual(empty.focus, []);
  assert.deepEqual(empty.opportunities, []);
  assert.equal(empty.stats.netMinutes, null);
});

test("buildInsights: 大量记录在有界时间内完成", () => {
  const many = Array.from({ length: 300 }, (_, i) => ({
    id: `m${i}`, title: `任务${i}`,
    turns: Array.from({ length: 10 }, (_, j) => (j % 2 ? A(`a${i}-${j}`, "ok", 1) : U(`u${i}-${j}`, `请处理第${i % 7}类事项的第${j}步，整理报表并核对数据口径`, 2))),
  }));
  const t0 = Date.now();
  const r = buildInsights(many, NOW);
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(r.stats.threads, 300);
});

// ---------- roles ----------

test("buildRoleRequest: 只含白名单整数与枚举，无原文/ID/路径", () => {
  const threads = fixture();
  threads[1].turns[0].content += " 用户ID u-123456 路径 /home/secret/a.txt";
  const req = buildRoleRequest(threads[1], threads, { protectedTime: true, now: NOW });
  assert.deepEqual(Object.keys(req).sort(), [...ROLE_REQUEST_KEYS].sort());
  assert.equal(req.topic, "dev");
  assert.equal(req.protected, 1);
  assert.equal(req.missing, 2);
  assert.equal(req.crossRepeats, 2);
  for (const [k, v] of Object.entries(req)) {
    if (k === "topic") continue;
    assert.ok(Number.isInteger(v) && v >= 0 && v <= 999, k);
  }
  const line = JSON.stringify(req);
  for (const leak of ["th-login", "登录", "u-123456", "/home", "截图", "d-2"]) assert.ok(!line.includes(leak), leak);
});

test("buildLabPlan: 本机按类型+证据缺口+重复生成具体方案", () => {
  const threads = fixture();
  const lab = buildLabPlan(threads[1], threads, { now: NOW });
  assert.match(lab, /开发交付/);
  assert.match(lab, /手机截图/);
  assert.match(lab, /回归测试/);
  assert.match(lab, /修复登录页样式/);
  const pay = buildLabPlan(threads[2], threads, { now: NOW });
  assert.match(pay, /流水号/);
});

const PY = process.env.PYTHON || "python3";
const WORKER = path.join(__dirname, "role-worker.py");
const HARNESS = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("rw", sys.argv[1])
rw = importlib.util.module_from_spec(spec); spec.loader.exec_module(rw)
ospec = importlib.util.spec_from_file_location("office", sys.argv[1].rsplit("/", 1)[0] + "/office.py")
office = importlib.util.module_from_spec(ospec); ospec.loader.exec_module(office)
mode = sys.argv[2]
calls = []
def fake(argv, data, timeout, env):
    calls.append({"argv": argv, "stdin": data.decode(), "timeout": timeout, "env": env})
    if argv[0] == sys.executable:
        if mode == "office_fail": return 1, b"", b"sudo: a password is required"
        return 0, json.dumps(office.plan(json.loads(data))).encode(), b""
    if mode == "review_timeout": raise rw.Timeout()
    if mode == "review_bad": return 0, b"not json", b""
    return 0, json.dumps({"type": "result", "is_error": False, "result": "1. \\u9a8c\\u6536\\u95ee\\u9898\\u4e00\\x07"}).encode(), b""
rw.RUNNER = fake
code = rw.serve(sys.stdin.buffer, sys.stdout.buffer)
sys.stderr.write(json.dumps(calls))
sys.exit(code)
`;

function runWorker(input, mode = "ok") {
  const r = spawnSync(PY, ["-I", "-B", "-c", HARNESS, WORKER, mode], { input, timeout: 20000 });
  const calls = r.stderr.length ? JSON.parse(r.stderr.toString()) : [];
  return { code: r.status, out: r.stdout.toString(), calls };
}

const GOOD = { v: 1, topic: "dev", protected: 1, open: 5, urgent: 2, pending: 2, active: 1, stale: 0, evidence: 0, missing: 2, repeats: 1, crossRepeats: 2, corrections: 1, handoffs: 1 };

test("role-worker: 校验拒绝额外字段/原文/超长/非整数，不触发任何外部命令", () => {
  const bad = [
    { ...GOOD, title: "x" },
    { ...GOOD, topic: "rm -rf /" },
    { ...GOOD, open: "5" },
    { ...GOOD, open: 1.5 },
    { ...GOOD, open: true },
    { ...GOOD, open: -1 },
    { ...GOOD, open: 100000 },
    { ...GOOD, v: 2 },
    (({ handoffs, ...rest }) => rest)(GOOD),
  ];
  for (const b of bad) {
    const r = runWorker(`${JSON.stringify(b)}\n`);
    assert.equal(r.code, 2, JSON.stringify(b));
    const res = JSON.parse(r.out);
    assert.equal(res.ok, false);
    assert.equal(r.calls.length, 0);
    assert.ok(!r.out.includes("rm -rf"), "错误不回显输入");
  }
  const long = runWorker(`${JSON.stringify({ ...GOOD, pad: "x".repeat(5000) })}\n`);
  assert.equal(long.code, 2);
  assert.equal(long.calls.length, 0);
  const noNl = runWorker(JSON.stringify(GOOD));
  assert.equal(noNl.code, 2);
  const floatV = runWorker(`${JSON.stringify(GOOD).replace('"v":1', '"v":1.0')}\n`);
  assert.equal(floatV.code, 2);
  const twoLines = runWorker(`${JSON.stringify(GOOD)}\n${JSON.stringify(GOOD)}\n`);
  assert.equal(twoLines.calls.length, 2, "只处理第一行：office+review 各一次");
});

test("role-worker: 固定命令行、合成匿名数据、脱敏提问、模型输出不受信", () => {
  const r = runWorker(`${JSON.stringify(GOOD)}\n`);
  assert.equal(r.code, 0, r.out);
  const out = r.out.trimEnd();
  assert.ok(!out.includes("\n"), "单行 JSON");
  const res = JSON.parse(out);
  assert.equal(res.ok, true);
  assert.equal(res.office.ok, true);
  assert.match(res.office.text, /估算口径/);
  assert.match(res.office.text, /可用 240 分钟/);
  assert.equal(res.review.ok, true);
  assert.ok(!res.review.text.includes("\x07"), "控制字符被剔除");
  const office = r.calls.find((c) => c.argv.includes("-c"));
  assert.deepEqual(office.argv.slice(1, 4), ["-I", "-B", "-c"]);
  assert.equal(office.argv[4], fs.readFileSync(path.join(__dirname, "office.py"), "utf8"));
  const payload = JSON.parse(office.stdin);
  assert.deepEqual(Object.keys(payload).sort(), ["date", "protected", "tasks"]);
  assert.equal(payload.protected, true);
  // open 5 − urgent 2 − (pending 2 与 urgent 重叠后余 0) − 运行中 1 = 4 项人工事项
  assert.equal(payload.tasks.length, 4);
  assert.equal(payload.tasks.filter((t) => t.urgent).length, 2);
  for (const t of payload.tasks) assert.match(t.title, /^匿名事项-(紧急|待验收|其他)-\d+$/);
  const ssh = r.calls.find((c) => c.argv[0] === "ssh");
  assert.deepEqual(ssh.argv, ["ssh", "-o", "BatchMode=yes", "-o", "UpdateHostKeys=no", "-o", "ConnectTimeout=10", "review-host",
    'mkdir -p -m 700 "$HOME/.garden-review" && cd "$HOME/.garden-review" && export PATH="$HOME/.local/bin:$PATH" && exec claude -p --no-session-persistence --strict-mcp-config --tools "" --output-format json']);
  assert.equal(ssh.env.SHELL, "/bin/bash");
  assert.equal(ssh.env.HOME, os.userInfo().homedir);
  assert.match(ssh.stdin, /开发交付/);
  assert.match(ssh.stdin, /缺口 2 项/);
  for (const leak of ["hermes", "ubuntu", "codex", "garden", "执梦园", "remote"]) assert.ok(!ssh.stdin.toLowerCase().includes(leak), leak);
});

test("role-worker: 各端故障独立降级、不重发", () => {
  const f = runWorker(`${JSON.stringify(GOOD)}\n`, "office_fail");
  const rf = JSON.parse(f.out);
  assert.equal(rf.office.ok, false);
  assert.match(rf.office.text, /本地子进程不可用/);
  assert.ok(!rf.office.text.includes("password"), "不回显 stderr 原文");
  assert.equal(rf.review.ok, true);
  const t = runWorker(`${JSON.stringify(GOOD)}\n`, "review_timeout");
  const rt = JSON.parse(t.out);
  assert.equal(rt.review.ok, false);
  assert.match(rt.review.text, /超时/);
  assert.equal(t.calls.filter((c) => c.argv[0] === "ssh").length, 1, "不自动重发");
  const b = JSON.parse(runWorker(`${JSON.stringify(GOOD)}\n`, "review_bad").out);
  assert.equal(b.review.ok, false);
});

function fakeSocket(handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "garden-roles-"));
  const sock = path.join(dir, "r.sock");
  // 服务端必须消费读端，否则收不到 EOF，server.close() 会一直等待
  const server = net.createServer((c) => {
    c.on("error", () => {});
    handler(c);
    if (!c.readableFlowing) c.resume();
  });
  return new Promise((resolve) => server.listen(sock, () => resolve({ sock, close: () => new Promise((r) => server.close(() => { fs.rmSync(dir, { recursive: true, force: true }); r(); })) })));
}

test("consultRoles: 经 Unix socket（模拟 Accept=yes 每连接一进程）端到端", async () => {
  const received = [];
  const srv = await fakeSocket((conn) => {
    const child = spawn(PY, ["-I", "-B", "-c", HARNESS, WORKER, "ok"]);
    conn.on("data", (d) => received.push(d.toString()));
    conn.pipe(child.stdin);
    child.stdout.pipe(conn);
  });
  try {
    const threads = fixture();
    const r = await consultRoles(threads[1], threads, { protectedTime: true, socketPath: srv.sock, now: NOW });
    assert.deepEqual(Object.keys(r).sort(), ["at", "lab", "office", "review", "scope"]);
    assert.equal(r.office.ok, true);
    assert.equal(r.review.ok, true);
    assert.equal(r.lab.ok, true);
    assert.match(r.lab.text, /手机截图/);
    assert.ok(!Number.isNaN(Date.parse(r.at)));
    assert.match(r.scope, /不含原文/);
    const line = received.join("");
    assert.ok(line.endsWith("\n") && line.split("\n").length === 2);
    assert.deepEqual(Object.keys(JSON.parse(line)).sort(), [...ROLE_REQUEST_KEYS].sort());
    assert.ok(!line.includes("登录"));
  } finally {
    await srv.close();
  }
});

test("consultRoles: socket 不存在/超时/超长/坏响应均降级，lab 仍可用，且只连一次", async () => {
  const threads = fixture();
  const missing = await consultRoles(threads[0], threads, { socketPath: path.join(os.tmpdir(), "nope-garden.sock"), now: NOW });
  assert.equal(missing.office.ok, false);
  assert.equal(missing.review.ok, false);
  assert.equal(missing.lab.ok, true);
  assert.match(missing.office.text, /角色服务不可用/);

  let conns = 0;
  const hang = await fakeSocket(() => { conns += 1; }); // 读但永不回复
  try {
    const r = await consultRoles(threads[0], threads, { socketPath: hang.sock, timeoutMs: 300, now: NOW });
    assert.equal(r.review.ok, false);
    assert.match(r.review.text, /超时/);
    assert.equal(conns, 1);
  } finally { await hang.close(); }

  const big = await fakeSocket((c) => c.end("x".repeat(40000)));
  try {
    const r = await consultRoles(threads[0], threads, { socketPath: big.sock, now: NOW });
    assert.equal(r.office.ok, false);
    assert.match(r.office.text, /响应超长/);
  } finally { await big.close(); }

  const junk = await fakeSocket((c) => c.end('{"v":1,"office":{"ok":"yes","text":5}}\n'));
  try {
    const r = await consultRoles(threads[0], threads, { socketPath: junk.sock, now: NOW });
    assert.equal(r.office.ok, false);
    assert.equal(r.review.ok, false);
  } finally { await junk.close(); }
});

test("systemd 单元：socket 权限与按连接服务配置", () => {
  const sock = fs.readFileSync(path.join(__dirname, "garden-roles.socket"), "utf8");
  for (const line of ["ListenStream=/run/garden-roles.sock", "SocketUser=zhimengyuan", "SocketMode=0600", "Accept=yes"]) assert.ok(sock.includes(line), line);
  const svc = fs.readFileSync(path.join(__dirname, "garden-roles@.service"), "utf8");
  for (const line of ["User=zhimengyuan", "StandardInput=socket", "StandardOutput=socket", "/srv/zhimengyuan/zhimengyuan-current/scripts/role-worker.py", "RuntimeMaxSec="]) assert.ok(svc.includes(line), line);
  assert.ok(!/ListenStream=.*:\d+/.test(sock), "无 TCP/HTTP 监听");
  // 发布产物只含 scripts/office.py：直接真实调用它（不依赖仓库外/上游参考副本）。
  // 合成：同额两笔订单；A 有银行流水且同一流水重复提交；B 只有发票与送货回执。
  const sample = {
    date: "2026-12-15", tasks: [],
    payments: {
      orders: [{ id: "A1", amount: "500.00" }, { id: "B2", amount: "500.00" }],
      records: [
        { order_id: "A1", amount: "500.00", kind: "bank_credit", ref: "TX1" },
        { order_id: "A1", amount: "500.00", kind: "bank_credit", ref: "TX1" },
        { order_id: "B2", amount: "500.00", kind: "invoice" },
        { order_id: "B2", amount: "500.00", kind: "delivery_receipt" },
      ],
    },
  };
  const run = spawnSync("python3", ["-I", path.join(__dirname, "office.py")], { input: JSON.stringify(sample), encoding: "utf8", timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.ok, true);
  const byId = Object.fromEntries(out.payments.orders.map((o) => [o.order_id, o]));
  assert.equal(byId.A1.status, "已收", "仅有银行流水的那一笔算已收");
  assert.equal(byId.A1.credited, "500.00", "重复流水不累计");
  assert.deepEqual(byId.A1.bank_refs, ["TX1"]);
  assert.equal(out.payments.duplicates.length, 1);
  assert.equal(out.payments.duplicates[0].ref, "TX1");
  assert.equal(byId.B2.credited, "0");
  assert.match(byId.B2.status, /^待核实/, "发票/送货回执不能代替到账");
  assert.match(byId.B2.status, /发票\/送货回执/);
});
