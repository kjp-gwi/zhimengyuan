// 执梦园集成接口：GET /api/insights 与 POST /api/threads/:id/consult 的真实服务行为。
// 隔离：临时 DATA_DIR、临时 Unix socket 上的假角色 worker、本机 404 桩代替 workbench/Hermes；不触真实 SSH/模型/消息。
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { readDatabase } from "../lib/open-store.mjs";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildInsights } from "../lib/insights.mjs";
import { ROLE_REQUEST_KEYS } from "../lib/roles.mjs";
import { carryConsultation, checkSameOrigin, validateConsultBody, markInterruptedConsultations } from "../lib/garden-routes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID();

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    await sleep(40);
  }
}

/** 假角色 worker：模拟 systemd Accept=yes 每连接一次请求；可切换行为、可挂起直到放行。 */
function fakeWorker(sockPath) {
  const state = { mode: "ok", conns: 0, requests: [], held: [] };
  const server = net.createServer((sock) => {
    state.conns += 1;
    let buf = "";
    sock.on("error", () => {});
    sock.on("data", (c) => {
      buf += c;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      state.requests.push(req);
      const reply = () => {
        if (sock.destroyed) return;
        if (state.mode === "close") return sock.end();
        const review = state.mode === "partial" ? { ok: false, text: "验收：上游不可用（假）" } : { ok: true, text: "验收：按清单补证（假）" };
        sock.end(`${JSON.stringify({ v: 1, office: { ok: true, text: "办事台：今日 2 项（假）" }, review })}\n`);
      };
      if (state.mode === "hold") state.held.push(reply);
      else reply();
    });
  });
  state.release = () => { const h = state.held.splice(0); for (const f of h) f(); };
  return new Promise((resolve) => server.listen(sockPath, () => resolve({ state, server })));
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

function startServer({ port, dataDir, sock, stubUrl, env = {} }) {
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", "fixture-server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: dataDir, DEFAULT_WORKSPACE_PATH: dataDir, QUOTA_STATE_DIR: dataDir,
      WORKBENCH_URL: stubUrl, HERMES_API_URL: stubUrl, WORKBENCH_ACCESS_TOKEN: "tok", FEISHU_NOTIFY_WEBHOOK: "", FEISHU_BOT_WEBHOOK: "",
      PUBLIC_BASE_URL: "https://garden.example", GARDEN_ROLES_SOCK: sock, GARDEN_CONSULT_COOLDOWN_MS: "0", BOOTSTRAP_UPSTREAM_TIMEOUT_MS: "200",
      ...env,
    },
    stdio: "pipe",
  });
  child.stdout.resume();
  child.stderr.resume();
  return child;
}

function makeClient(port) {
  const host = `127.0.0.1:${port}`;
  const raw = (method, p, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { data += c; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* non-JSON */ }
        resolve({ status: res.statusCode, json, headers: res.headers });
      });
    });
    r.on("error", reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
  const consult = (id, payload, headers = {}) => raw("POST", `/api/threads/${id}/consult`, {
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  const thread = async (id) => (await raw("GET", `/api/threads/${id}`)).json?.thread;
  return { raw, consult, thread, host };
}

const now = new Date().toISOString();
const mkThread = (id, extra = {}) => ({
  id, workspaceId: "ws-g", title: `会话 ${id}`, activeProvider: "agy", activeModel: "m1", createdAt: now, updatedAt: now,
  turns: [{ id: `${id}-u1`, role: "user", content: "请生成周报 PDF 保存到 artifacts/week.pdf", createdAt: now }], ...extra,
});

for (const sqlite of [false, true]) test((sqlite ? "SQLite " : "JSON ") + "garden API：洞察只读、复核鉴权/幂等/并发/降级/删除/重启保护（真实服务进程）", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "garden-api-"));
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir);
  const sock = path.join(tmp, "roles.sock");
  const { state: worker, server: workerServer } = await fakeWorker(sock);
  const stub = http.createServer((req, res) => { req.resume(); res.writeHead(404, { "content-type": "application/json" }); res.end("{}"); });
  const stubUrl = await listen(stub);
  fs.writeFileSync(path.join(dataDir, "store.json"), JSON.stringify({
    workspaces: [{ id: "ws-g", name: "G", path: dataDir, remoteMount: "", createdAt: now }],
    threads: [mkThread("th-a"), mkThread("th-b"), mkThread("th-c", { turns: [] }), mkThread("th-arch", { archived: true })],
    quotas: null,
  }));
  if (sqlite) execFileSync(process.execPath, [path.join(ROOT, "scripts/storage.mjs"), "migrate", dataDir]);
  const port = 30000 + Math.floor(Math.random() * 25000);
  let child = startServer({ port, dataDir, sock, stubUrl });
  const c = makeClient(port);
  const sameOrigin = { Origin: `http://${c.host}`, "Sec-Fetch-Site": "same-origin" };
  const readStoreFile = () => sqlite ? readDatabase(path.join(dataDir, "store.sqlite")) : JSON.parse(fs.readFileSync(path.join(dataDir, "store.json"), "utf8"));
  try {
    await waitFor(async () => { try { return (await c.raw("GET", "/api/insights")).status === 200; } catch { return false; } });

    await t.test("GET /api/insights 原样返回 buildInsights(store.threads)", async () => {
      const r = await c.raw("GET", "/api/insights");
      assert.equal(r.status, 200);
      const expected = buildInsights(readStoreFile().threads);
      assert.deepEqual(Object.keys(r.json).sort(), Object.keys(expected).sort());
      assert.deepEqual(r.json.stats, expected.stats);
      assert.equal(worker.conns, 0, "洞察不触发角色服务");
    });

    await t.test("鉴权与请求体：只接受原站 application/json 与 {requestId: UUIDv4, protectedTime: boolean}", async () => {
      const ok = { requestId: uuid(), protectedTime: false };
      const cases = [
        ["text/plain", () => c.raw("POST", "/api/threads/th-a/consult", { headers: { "Content-Type": "text/plain" }, body: JSON.stringify(ok) }), 415],
        ["无 content-type", () => c.raw("POST", "/api/threads/th-a/consult", { body: JSON.stringify(ok) }), 415],
        ["表单", () => c.raw("POST", "/api/threads/th-a/consult", { headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "requestId=x" }), 415],
        ["异站 Origin", () => c.consult("th-a", ok, { Origin: "https://evil.example" }), 403],
        ["同名异端口 Origin", () => c.consult("th-a", ok, { Origin: "http://127.0.0.1:1" }), 403],
        ["Origin null", () => c.consult("th-a", ok, { Origin: "null" }), 403],
        ["Host 不符", () => c.consult("th-a", ok, { Origin: `http://${c.host}`, Host: "other.example" }), 403],
        ["Sec-Fetch-Site cross-site", () => c.consult("th-a", ok, { "Sec-Fetch-Site": "cross-site" }), 403],
        ["Sec-Fetch-Site same-site", () => c.consult("th-a", ok, { "Sec-Fetch-Site": "same-site" }), 403],
        ["代理 https 但 Origin 为 http", () => c.consult("th-a", ok, { Origin: `http://${c.host}`, "X-Forwarded-Proto": "https" }), 403],
        ["X-Forwarded-Host 不被信任", () => c.consult("th-a", ok, { Origin: "https://evil.example", "X-Forwarded-Host": "evil.example" }), 403],
        ["自带正文", () => c.consult("th-a", { ...ok, text: "客户端伪造的对话正文" }), 400],
        ["伪造身份", () => c.consult("th-a", { ...ok, user: "admin" }), 400],
        ["伪造结果", () => c.consult("th-a", { ...ok, office: { ok: true, text: "x" } }), 400],
        ["requestId 非 UUID", () => c.consult("th-a", { requestId: "123", protectedTime: false }), 400],
        ["requestId 非 v4", () => c.consult("th-a", { requestId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8", protectedTime: false }), 400],
        ["缺 requestId", () => c.consult("th-a", { protectedTime: true }), 400],
        ["protectedTime 非布尔", () => c.consult("th-a", { requestId: uuid(), protectedTime: "yes" }), 400],
        ["数组", () => c.consult("th-a", [ok]), 400],
        ["坏 JSON", () => c.consult("th-a", "{bad"), 400],
        ["超长", () => c.consult("th-a", JSON.stringify({ requestId: uuid(), pad: "x".repeat(4096) })), 413],
        ["会话不存在", () => c.consult("th-none", { requestId: uuid(), protectedTime: false }), 404],
        ["已归档", () => c.consult("th-arch", { requestId: uuid(), protectedTime: false }), 409],
      ];
      for (const [name, fn, status] of cases) {
        const r = await fn();
        assert.equal(r.status, status, name);
        assert.ok(r.json?.error, `${name} 有错误说明`);
      }
      assert.equal((await c.raw("PUT", "/api/threads/th-a/consult")).status, 405);
      assert.equal((await c.raw("GET", "/api/threads/th-none/consult")).status, 404);
      assert.equal(worker.conns, 0, "被拒请求不连接角色服务");
      assert.equal(readStoreFile().threads.find((x) => x.id === "th-a").consultation, undefined, "被拒请求不写盘");
    });

    const r1 = uuid();
    await t.test("同站请求真实运行一次：服务端等待结果后返回并持久化；摘要不含正文", async () => {
      const r = await c.consult("th-a", { requestId: r1, protectedTime: true }, sameOrigin);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const cs = r.json.consultation;
      assert.equal(cs.requestId, r1);
      assert.equal(cs.status, "complete");
      assert.deepEqual([cs.office.ok, cs.lab.ok, cs.review.ok], [true, true, true]);
      assert.match(cs.office.text, /办事台/);
      assert.match(cs.lab.text, /本机规则/);
      assert.ok(cs.scope && cs.at);
      assert.equal(worker.conns, 1);
      const sent = worker.requests[0];
      assert.equal(sent.protected, 1);
      for (const k of Object.keys(sent)) assert.ok(ROLE_REQUEST_KEYS.includes(k), `只发白名单字段 ${k}`);
      assert.ok(!JSON.stringify(sent).includes("周报"), "不发送原文");
      const saved = await c.thread("th-a");
      assert.equal(saved.consultation.status, "complete");
      assert.equal(saved.consultation.requestId, r1);
      const summary = (await c.raw("GET", "/api/bootstrap?view=summary")).json.threads.find((x) => x.id === "th-a");
      assert.equal(summary.consultation.status, "complete");
      assert.deepEqual(summary.consultation.ok, { office: true, lab: true, review: true });
      assert.ok(!JSON.stringify(summary.consultation).includes("办事台"), "摘要不含正文");
      // 无 Origin 的本机可信请求可用；带 PUBLIC_BASE_URL 原站 + 反代 https 也可用（见下）。
    });

    await t.test("幂等：同 requestId 只读返回不重发；跨会话/改参数复用被拒", async () => {
      const again = await c.consult("th-a", { requestId: r1, protectedTime: true });
      assert.equal(again.status, 200);
      assert.equal(again.json.replayed, true);
      assert.equal(again.json.consultation.requestId, r1);
      assert.equal((await c.consult("th-a", { requestId: r1, protectedTime: false })).status, 409);
      assert.equal((await c.consult("th-b", { requestId: r1, protectedTime: true })).status, 409);
      assert.equal(worker.conns, 1, "没有重发");
    });

    await t.test("并发：同线程防重复、全局限流不排队、同请求合并、其他写入不丢复核", async () => {
      worker.mode = "hold";
      const r2 = uuid();
      const first = c.consult("th-a", { requestId: r2, protectedTime: false });
      await waitFor(() => worker.held.length === 1);
      const running = await c.raw("GET", "/api/threads/th-a/consult");
      assert.equal(running.json.consultation.status, "running");
      assert.equal(running.json.history[0].requestId, r1, "上一次完整结果进入短历史");
      const dupThread = await c.consult("th-a", { requestId: uuid(), protectedTime: false });
      assert.equal(dupThread.status, 409);
      const busy = await c.consult("th-b", { requestId: uuid(), protectedTime: false });
      assert.equal(busy.status, 429);
      assert.ok(busy.headers["retry-after"]);
      const joined = c.consult("th-a", { requestId: r2, protectedTime: false });
      // 普通会话写入（改标题）与复核并发
      const patched = await c.raw("PATCH", "/api/threads/th-a", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "并发改名" }) });
      assert.equal(patched.status, 200);
      await sleep(80);
      worker.release();
      worker.mode = "ok";
      const [a, b] = await Promise.all([first, joined]);
      assert.equal(a.status, 200);
      assert.equal(a.json.consultation.status, "complete");
      assert.equal(b.status, 200);
      assert.equal(b.json.replayed, true);
      assert.equal(b.json.consultation.requestId, r2);
      assert.equal(worker.conns, 2, "同 requestId 并发只运行一次");
      const saved = await c.thread("th-a");
      assert.equal(saved.title, "并发改名", "复核写盘不覆盖其他写入");
      assert.equal(saved.consultation.requestId, r2);
      assert.equal(saved.consultation.status, "complete");
      assert.deepEqual(saved.consultations.map((x) => x.requestId), [r1]);
    });

    await t.test("部分降级/无服务如实报告，不重试", async () => {
      worker.mode = "partial";
      const before = worker.conns;
      const p = await c.consult("th-b", { requestId: uuid(), protectedTime: false }, { Origin: "https://garden.example", Host: "garden.example", "X-Forwarded-Proto": "https", "Sec-Fetch-Site": "same-origin" });
      assert.equal(p.status, 200, "PUBLIC_BASE_URL 原站经 https 反代可用");
      assert.equal(p.json.consultation.status, "complete");
      assert.deepEqual(p.json.consultation.degraded, ["review"]);
      assert.match(p.json.consultation.error, /部分降级/);
      assert.equal(p.json.consultation.review.ok, false);
      worker.mode = "close";
      const q = await c.consult("th-b", { requestId: uuid(), protectedTime: false });
      assert.equal(q.status, 200);
      assert.deepEqual(q.json.consultation.degraded, ["office", "review"]);
      assert.equal(q.json.consultation.lab.ok, true, "本机规则仍可用");
      assert.equal(worker.conns - before, 2, "每次只连一次，不暗中重试");
      worker.mode = "ok";
    });

    await t.test("运行中删除会话：结果不保存、会话不复活", async () => {
      worker.mode = "hold";
      const pending = c.consult("th-c", { requestId: uuid(), protectedTime: false });
      await waitFor(() => worker.held.length === 1);
      const del = await c.raw("DELETE", "/api/threads/th-c");
      assert.equal(del.status, 200, JSON.stringify(del.json));
      worker.release();
      worker.mode = "ok";
      const r = await pending;
      assert.equal(r.status, 410);
      assert.equal(readStoreFile().threads.some((x) => x.id === "th-c"), false);
    });

    await t.test("重启：在途复核标记为未知、只读可查、不重发；可重新发起；同线程冷却", async () => {
      worker.mode = "hold";
      const r5 = uuid();
      const inflight = c.consult("th-a", { requestId: r5, protectedTime: false }).catch(() => null);
      await waitFor(() => worker.held.length === 1);
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
      await inflight;
      worker.held.splice(0);
      worker.mode = "ok";
      const connsBefore = worker.conns;
      child = startServer({ port, dataDir, sock, stubUrl, env: { GARDEN_CONSULT_COOLDOWN_MS: "60000" } });
      await waitFor(async () => { try { return (await c.raw("GET", "/api/insights")).status === 200; } catch { return false; } });
      const got = (await c.raw("GET", "/api/threads/th-a/consult")).json.consultation;
      assert.equal(got.requestId, r5);
      assert.equal(got.status, "unknown");
      assert.match(got.error, /未自动重发/);
      const replay = await c.consult("th-a", { requestId: r5, protectedTime: false });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.replayed, true);
      assert.equal(replay.json.consultation.status, "unknown");
      await sleep(150);
      assert.equal(worker.conns, connsBefore, "重启后不重发");
      const fresh = await c.consult("th-a", { requestId: uuid(), protectedTime: false });
      assert.equal(fresh.status, 200);
      assert.equal(fresh.json.consultation.status, "complete");
      const tooSoon = await c.consult("th-a", { requestId: uuid(), protectedTime: false });
      assert.equal(tooSoon.status, 429, "同会话冷却");
      const hist = (await c.raw("GET", "/api/threads/th-a/consult")).json.history.map((x) => x.status);
      assert.equal(hist[0], "unknown", "未知结果保留在短历史");
    });
  } finally {
    child.kill("SIGKILL");
    stub.close();
    workerServer.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("carryConsultation：其他写线程持有的旧副本不会抹掉复核字段", () => {
  const stored = { id: "t", consultation: { requestId: "x", status: "complete" }, consultations: [], consultSeen: ["x"] };
  const stale = { id: "t", title: "新标题" };
  carryConsultation(stored, stale);
  assert.deepEqual(stale.consultation, stored.consultation);
  assert.deepEqual(stale.consultSeen, ["x"]);
  const cleared = { id: "t", consultation: { requestId: "old" } };
  carryConsultation({ id: "t" }, cleared);
  assert.equal(cleared.consultation, undefined, "存储里没有就不复活");
});

test("checkSameOrigin / validateConsultBody / markInterruptedConsultations：边界", () => {
  const req = (headers) => ({ headers });
  assert.equal(checkSameOrigin(req({ host: "a.example" })), null, "无 Origin 的本机请求");
  assert.equal(checkSameOrigin(req({ host: "a.example", origin: "https://a.example", "x-forwarded-proto": "https" })), null);
  assert.equal(checkSameOrigin(req({ host: "a.example", origin: "https://a.example" })), null, "nginx 未带 X-Forwarded-Proto 时按 Host 判断");
  assert.ok(checkSameOrigin(req({ host: "a.example", origin: "http://a.example", "x-forwarded-proto": "https" })));
  assert.ok(checkSameOrigin(req({ host: "a.example", origin: "https://a.example.evil.com" })));
  assert.ok(checkSameOrigin(req({ host: "a.example", origin: "https://a.example/path" })));
  assert.ok(checkSameOrigin(req({ host: "a.example", "sec-fetch-site": "none" })));
  assert.ok(checkSameOrigin(req({ origin: "https://a.example" })), "无 Host 且无公开地址时不放行");
  assert.equal(checkSameOrigin(req({ host: "127.0.0.1:1", origin: "https://pub.example" }), { publicBaseUrl: "https://pub.example" }), null);
  const id = crypto.randomUUID();
  assert.deepEqual(validateConsultBody({ requestId: id.toUpperCase() }), { requestId: id, protectedTime: false });
  const threads = [{ consultation: { status: "running" } }, { consultation: { status: "complete" } }, {}];
  assert.equal(markInterruptedConsultations(threads, "2026-12-15T00:00:00.000Z"), true);
  assert.equal(threads[0].consultation.status, "unknown");
  assert.equal(threads[1].consultation.status, "complete");
  assert.equal(markInterruptedConsultations(threads), false);
});
