import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, execFile, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { applyRun } from "../integrations/hermes-client.mjs";
import { isGoalCompletedReply, autoHealStaleUnknown, buildHandoffSummary } from "../server.mjs";
import { isManagedWorktreePath } from "../backend/git-service.mjs";
import { isOfficeFile } from "../backend/office-parser.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function listenHttp(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeHttp(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function waitForReady(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/bootstrap`);
      if (res.ok) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Server did not become ready at ${baseUrl} within ${timeoutMs}ms`);
}

test("syntax check for server, clients, frontend, and migration script", () => {
  for (const rel of [
    "server.mjs",
    "lib/attachments.mjs",
    "lib/backdrop.mjs",
    "lib/effort.mjs",
    "lib/feishu.mjs",
    "lib/delivery.mjs",
    "lib/handoff.mjs",
    "lib/http-utils.mjs",
    "lib/releases.mjs",
    "lib/rollback-page.mjs",
    "lib/static.mjs",
    "lib/store.mjs",
    "lib/wallpapers.mjs",
    "lib/workflow.mjs",
    "routes/git-terminal.mjs",
    "backend/git-service.mjs",
    "backend/office-parser.mjs",
    "backend/terminal-service.mjs",
    "integrations/hermes-client.mjs",
    "integrations/workbench-client.mjs",
    "public/app.js",
    "public/js/api.js",
    "public/js/clipboard.js",
    "public/js/dom.js",
    "public/js/gestures.js",
    "public/js/markdown.js",
    "public/js/release-modal.js",
    "public/js/shortcuts.js",
    "public/js/thread-utils.js",
    "public/js/vendors.js",
    "archive/migrate.mjs",
  ]) {
    execFileSync(process.execPath, ["--check", path.join(ROOT, rel)], { stdio: "pipe" });
  }
});

test("isManagedWorktreePath enforces managed root and blocks traversal/root paths", () => {
  const root = path.join(os.tmpdir(), "zmy-wt-root");
  assert.equal(isManagedWorktreePath(path.join(root, "repo", "feat-1"), root), true);
  assert.equal(isManagedWorktreePath("/etc/passwd", root), false);
  assert.equal(isManagedWorktreePath(path.join(root, "..", "outside"), root), false);
  assert.equal(isManagedWorktreePath("/", "/"), false);
  assert.equal(isOfficeFile("report.docx"), true);
  assert.equal(isOfficeFile("sheet.xlsx"), true);
  assert.equal(isOfficeFile("deck.pptx"), true);
  assert.equal(isOfficeFile("notes.txt"), false);
});

test("static asset versions use content hashes and single-source package.json version", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const indexHtml = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");
  assert.ok(indexHtml.includes("{{APP_VERSION}}"), "index.html must use {{APP_VERSION}} placeholder");
  assert.ok(!/\?v=v\d+\.\d+\.\d+/.test(indexHtml), "index.html must not hardcode ?v=vX.Y.Z");
  assert.ok(!/\?v=v\d+\.\d+\.\d+/.test(appJs), "app.js must not hardcode ?v=vX.Y.Z");

  const { createStaticHandler } = await import(path.join(ROOT, "lib/static.mjs"));
  const serve = createStaticHandler(path.join(ROOT, "public"), {
    version: `v${pkg.version}`,
    releasedAt: "2026.12.04 21:55",
  });
  const capture = (pathname) => {
    let body = "";
    const res = {
      _acceptsGzip: false,
      writeHead() {},
      end(chunk) { body = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk || ""); },
    };
    serve(res, pathname, new URLSearchParams());
    return body;
  };
  const renderedHtml = capture("/");
  assert.ok(renderedHtml.includes(`>v${pkg.version} · 2026.12.04 21:55</button>`));
  // A missing file falls back to the chat shell with HTTP 200. Check the standalone page itself.
  const studio = capture("/time-studio.html");
  assert.match(studio, /<h1>时间实验室<\/h1>/);
  assert.match(studio, /connect-src 'none'/);
  const inline = studio.match(/<script>([\s\S]+?)<\/script>/)?.[1];
  assert.ok(inline, "missing local time studio script");
  execFileSync(process.execPath, ["--check"], { input: inline, stdio: "pipe" });
  assert.match(renderedHtml, /styles\.css\?v=[0-9a-f]{8}/);
  assert.match(renderedHtml, /app\.js\?v=[0-9a-f]{8}/);
  const renderedApp = capture("/app.js");
  assert.match(renderedApp, /\.\/js\/api\.js\?v=[0-9a-f]{8}/);
  assert.match(renderedApp, /\.\/js\/confirm-dialog\.js\?v=[0-9a-f]{8}/);

  // v2.12: single coalesced CSS bundle (1 link instead of 6), ETag 304, Brotli cache, no stale SSHFS text
  assert.ok(!renderedHtml.includes("SSHFS"), "index.html must not contain retired SSHFS text");
  assert.equal((renderedHtml.match(/<link rel="stylesheet"/g) || []).length, 1, "index.html should load a single coalesced stylesheet");
  const bundledCss = capture("/styles.css");
  assert.match(bundledCss, /theme-editorial\.css/, "styles.css should coalesce theme-editorial.css");
  assert.match(bundledCss, /content-visibility:\s*auto/, "bundled CSS should include 60fps content-visibility virtualization");

  let status1 = 0, headers1 = {};
  serve({ _acceptsBrotli: true, _acceptsGzip: true, writeHead(s, h) { status1 = s; headers1 = h; }, end() {} }, "/app.js", new URLSearchParams());
  assert.equal(status1, 200);
  assert.equal(headers1["Content-Encoding"], "br");
  assert.ok(headers1["ETag"]?.startsWith('W/"'), headers1);

  let status304 = 0;
  serve(
    { writeHead(s) { status304 = s; }, end() {} },
    "/app.js",
    new URLSearchParams(),
    { headers: { "if-none-match": headers1["ETag"] } },
  );
  assert.equal(status304, 304, "matching If-None-Match must return 304 Not Modified");
});

test("unconditional DOM IDs in app.js exist in index.html", () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");
  const htmlIds = new Set([...indexHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  for (const id of ["workday-open", "workday-mobile", "insights-open-btn"]) {
    assert.equal([...indexHtml.matchAll(new RegExp(`id="${id}"`, "g"))].length, 1);
  }
  assert.ok(!htmlIds.has("mobile-menu-insights-btn"));
  const missing = new Set();
  for (const line of appJs.split("\n")) {
    for (const m of line.matchAll(/\$\(\s*["']([^"']+)["']\s*\)\./g)) {
      const id = m[1];
      if (htmlIds.has(id)) continue;
      if (new RegExp(`if\\s*\\(\\s*\\$\\(\\s*["']${id}["']\\s*\\)`).test(line)) continue;
      missing.add(id);
    }
  }
  assert.deepEqual([...missing], [], `app.js unconditionally accesses DOM IDs missing from index.html: ${[...missing].join(", ")}`);
});

test("applyRun handles missing steps/events defensively without throwing", () => {
  const thread = { id: "th-wf-1", turns: [], workflow: { id: "run-1", runId: "run-1" } };
  const doneRunning = applyRun(thread, { id: "run-1", status: "running" });
  assert.equal(doneRunning, false);
  assert.deepEqual(thread.workflow.steps, []);
  assert.equal(thread.liveRun.status, "running");

  const doneFailed = applyRun(thread, { id: "run-1", status: "failed", error: "upstream error" });
  assert.equal(doneFailed, true);
  assert.equal(thread.liveRun.status, "failed");
  assert.ok(thread.turns.some((t) => t.id === "turn-run-1-final"));
});

test("isGoalCompletedReply avoids false positives on negated phrases", () => {
  assert.equal(isGoalCompletedReply("所有改动已验证完成。\n[GOAL_DONE]"), true);
  assert.equal(isGoalCompletedReply("全部测试通过，目标已达成。"), true);
  assert.equal(isGoalCompletedReply("全部功能已全部完成并验证通过。"), true);
  assert.equal(isGoalCompletedReply("当前尚未达到目标已达成标准，需要继续优化。"), false);
  assert.equal(isGoalCompletedReply("目前还不能确认已全部完成并验证，仍有 2 个报错。"), false);
  assert.equal(isGoalCompletedReply("尚未完成，未达成目标已达成条件。"), false);
});

test("autoHealStaleUnknown clears stale AGY locks and retains the original session", () => {
  const nowMs = Date.parse("2026-11-26T02:25:00.000Z");
  const fresh = {
    id: "th-fresh",
    activeProvider: "agy",
    nativeSessions: { agy: "sess-1" },
    liveRun: { status: "unknown", provider: "agy", turnId: "turn-1", acceptedAt: "2026-11-26T02:24:55.000Z" },
  };
  assert.equal(autoHealStaleUnknown(fresh, { nowMs, maxAgeMs: 20_000 }), false);
  assert.equal(fresh.liveRun.status, "unknown");

  const stale = {
    id: "th-stale",
    activeProvider: "agy",
    nativeSessions: { agy: "sess-2" },
    providerThreads: { agy: "pt-2" },
    liveRun: { status: "unknown", provider: "agy", turnId: "turn-2", acceptedAt: "2026-11-26T02:24:00.000Z" },
  };
  assert.equal(autoHealStaleUnknown(stale, { nowMs, maxAgeMs: 20_000 }), true);
  assert.equal(stale.liveRun.status, "interrupted");
  assert.equal(stale.nativeSessions.agy, "sess-2");
  assert.equal(stale.providerThreads.agy, "pt-2");
});

test("Workbench RPC authenticates with the canonical token or the legacy fallback", async () => {
  let expectedToken;
  const workbench = http.createServer((req, res) => {
    if (req.url !== "/api/rpc" || req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "Unexpected authorization" }));
    }
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "rpc/result", result: { authenticated: true } }));
  });
  const workbenchUrl = await listenHttp(workbench);
  const runNode = promisify(execFile);
  try {
    for (const [canonical, legacy, expected] of [
      ["canonical-token", "legacy-token", "canonical-token"],
      ["canonical-token", undefined, "canonical-token"],
      [undefined, "legacy-token", "legacy-token"],
    ]) {
      expectedToken = expected;
      const env = { ...process.env, WORKBENCH_URL: workbenchUrl };
      delete env.WORKBENCH_ACCESS_TOKEN;
      delete env.CODEX_WEBUI_ACCESS_TOKEN;
      if (canonical) env.WORKBENCH_ACCESS_TOKEN = canonical;
      if (legacy) env.CODEX_WEBUI_ACCESS_TOKEN = legacy;
      const { stdout } = await runNode(process.execPath, [
        "--input-type=module", "--eval",
        'import { rpc } from "./integrations/workbench-client.mjs"; console.log(JSON.stringify(await rpc("model/list")));',
      ], { cwd: ROOT, env, timeout: 5000 });
      assert.deepEqual(JSON.parse(stdout), { authenticated: true });
    }
  } finally {
    await closeHttp(workbench);
  }
});

test("legacy migration script writes into DATA_DIR store.json and deduplicates by id", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-webui-migrate-"));
  const exportPath = path.join(tmpDir, "legacy-export.json");
  const dataDir = path.join(tmpDir, "data");
  fs.writeFileSync(
    exportPath,
    JSON.stringify({
      sessions: [
        {
          id: "th-legacy-1",
          title: "旧版会话",
          provider: "codex",
          model: "gpt-5.4",
          messages: [{ role: "user", content: "hello" }],
        },
        { title: "没有旧 ID 的会话", messages: [{ content: "second" }] },
      ],
    }),
    "utf8",
  );

  try {
    const out1 = execFileSync(process.execPath, [path.join(ROOT, "archive", "migrate.mjs"), exportPath], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: dataDir },
      stdio: "pipe",
    }).toString();
    assert.ok(out1.includes("Migrated 2 thread(s)") && out1.includes("0 skipped"), `first run output: ${out1}`);

    // Re-running with the same export must not duplicate; skipped count must equal total
    const out2 = execFileSync(process.execPath, [path.join(ROOT, "archive", "migrate.mjs"), exportPath], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: dataDir },
      stdio: "pipe",
    }).toString();
    assert.ok(out2.includes("Migrated 0 thread(s)") && out2.includes("2 skipped"), `second run output: ${out2}`);

    const store = JSON.parse(fs.readFileSync(path.join(dataDir, "store.json"), "utf8"));
    assert.equal(store.threads.length, 2);
    assert.equal(store.threads[0].id, "th-legacy-1");
    assert.equal(store.threads[0].title, "旧版会话");
    assert.equal(store.threads[0].turns[0].content, "hello");
    assert.equal(store.threads[1].turns[0].content, "second");
    const storePath = path.join(dataDir, "store.json");
    assert.equal(fs.statSync(storePath).mode & 0o777, 0o600);
    const before = fs.readFileSync(storePath, "utf8");
    fs.writeFileSync(exportPath, JSON.stringify({ error: "Authentication required" }));
    assert.throws(() => execFileSync(process.execPath, [path.join(ROOT, "archive", "migrate.mjs"), exportPath], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: dataDir },
      stdio: "pipe",
    }), { status: 1 });
    assert.equal(fs.readFileSync(storePath, "utf8"), before);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("legacy migration script exits cleanly when destination store.json is corrupted", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-webui-migrate-corrupt-"));
  const exportPath = path.join(tmpDir, "legacy-export.json");
  const dataDir = path.join(tmpDir, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(exportPath, JSON.stringify([{ id: "th-1", title: "t", messages: [] }]), "utf8");
  // Write a corrupted store.json (truncated JSON)
  const storePath = path.join(dataDir, "store.json");
  fs.writeFileSync(storePath, '{"workspaces":[],"threads":[{"id":"th-existing"', { mode: 0o600 });

  try {
    let stderr = "";
    assert.throws(() => {
      try {
        execFileSync(process.execPath, [path.join(ROOT, "archive", "migrate.mjs"), exportPath], {
          cwd: ROOT,
          env: { ...process.env, DATA_DIR: dataDir },
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (e) {
        stderr = e.stderr?.toString() || "";
        throw e;
      }
    }, (err) => err.status === 1);
    assert.ok(stderr.includes("Cannot parse destination store"), `expected error message in stderr, got: ${stderr}`);
    // Corrupted file must be untouched
    assert.ok(fs.readFileSync(storePath, "utf8").startsWith('{"workspaces":[]'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("end-to-end API: bootstrap, rename, upload safety & cleanup, quota refresh, workflow concurrency, stop & bounded retry", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-webui-test-"));
  const quotaDir = path.join(tmpDir, "quota-state");
  fs.mkdirSync(quotaDir, { recursive: true });
  fs.writeFileSync(path.join(quotaDir, "claude-quota.json"), JSON.stringify({ updatedAt: Date.now() }), "utf8");
  fs.writeFileSync(path.join(quotaDir, "agy-quota.json"), JSON.stringify({ updatedAt: Date.now() }), "utf8");

  const rpcCalls = [];
  let failThreadRead = false;
  let quotaCalls = 0;

  const mockWorkbench = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname.endsWith("-rate-limits")) {
      quotaCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ updatedAt: Date.now(), rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300 } } }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    rpcCalls.push(body);
    if (body.method === "agent/model/list" || body.method === "model/list") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "rpc/result", result: { data: [{ id: "test-model", isDefault: true }] } }));
      return;
    }
    if (body.method === "agent/thread/start") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "rpc/result", result: { thread: { id: "native-th-1" } } }));
      return;
    }
    if (body.method === "agent/turn/start") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "rpc/result", result: { turn: { id: "native-turn-1" } } }));
      return;
    }
    if (body.method === "agent/turn/interrupt") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "rpc/result", result: { ok: true } }));
      return;
    }
    if (body.method === "agent/thread/read") {
      if (failThreadRead) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "upstream down" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        type: "rpc/result",
        result: { thread: { id: "native-th-1", turns: [{ id: "native-turn-1", status: "inProgress", items: [] }] } },
      }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "unknown method" }));
  });

  let includeFeishu = false;
  const detailRequested = Promise.withResolvers();
  const releaseDetail = Promise.withResolvers();
  const mockHermes = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/v1/runs" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ runs: includeFeishu ? [{ id: "run-feishu-test", source: "feishu", status: "completed", task: "test sync" }] : [] }));
      return;
    }
    if (url.pathname === "/v1/runs/run-feishu-test") {
      detailRequested.resolve();
      await releaseDetail.promise;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ id: "run-feishu-test", status: "completed", steps: [] }));
      return;
    }
    if (url.pathname === "/v1/runs" && req.method === "POST") {
      await new Promise((r) => setTimeout(r, 250));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "run-test-1", status: "completed", planner: "hermes", steps: [], events: [], summary: "ok" }));
      return;
    }
    if (url.pathname === "/v1/runs/run-test-1") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "run-test-1", status: "completed", planner: "hermes", steps: [], events: [], summary: "ok" }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  const workbenchUrl = await listenHttp(mockWorkbench);
  const hermesUrl = await listenHttp(mockHermes);

  const now = new Date().toISOString();
  fs.writeFileSync(
    path.join(tmpDir, "store.json"),
    JSON.stringify({
      workspaces: [{ id: "ws-test", name: "Test", path: "/tmp", remoteMount: "", createdAt: now }],
      threads: [
        {
          id: "th-test-1",
          workspaceId: "ws-test",
          title: "初始标题",
          activeProvider: "agy",
          activeModel: "test-model",
          createdAt: now,
          updatedAt: now,
          turns: [],
        },
      ],
      quotas: null,
    }),
    "utf8",
  );

  const port = 34000 + Math.floor(Math.random() * 20000);
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", "fixture-server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: tmpDir,
      DEFAULT_WORKSPACE_PATH: tmpDir,
      QUOTA_STATE_DIR: quotaDir,
      QUOTA_WAIT_MS: "2000",
      WORKBENCH_URL: workbenchUrl,
      HERMES_API_URL: hermesUrl,
      WORKBENCH_ACCESS_TOKEN: "test-token",
      TURN_RECOVER_MAX_ERRORS: "2",
      TURN_POLL_INTERVAL_MS: "80",
    },
    stdio: "pipe",
  });

  try {
    await waitForReady(baseUrl);

    const boot = await fetch(`${baseUrl}/api/bootstrap`).then((r) => r.json());
    assert.equal(boot.buildInfo.version, `v${JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version}`);
    assert.equal(boot.threads[0].title, "初始标题");

    // 1. Concurrent workflow creation + thread rename must not lose either update
    const [wfRes, renameRes] = await Promise.all([
      fetch(`${baseUrl}/api/workflows`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: "测试并发写入一致性" }),
      }),
      new Promise((r) => setTimeout(r, 60)).then(() =>
        fetch(`${baseUrl}/api/threads/th-test-1`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "双击修改后的标题" }),
        }),
      ),
    ]);
    assert.equal(wfRes.status, 201);
    assert.equal(renameRes.status, 200);
    const afterConcurrent = await fetch(`${baseUrl}/api/bootstrap`).then((r) => r.json());
    assert.equal(afterConcurrent.threads.find((t) => t.id === "th-test-1")?.title, "双击修改后的标题");
    assert.ok(afterConcurrent.threads.some((t) => t.workflow?.runId === "run-test-1"));

    // Save a conversation while Feishu sync is waiting for workflow details.
    includeFeishu = true;
    const sync = fetch(`${baseUrl}/api/bootstrap`).then((r) => r.json());
    try {
      await Promise.race([detailRequested.promise, sync.then(() => assert.fail("Workflow details were not requested"))]);
      const created = await fetch(`${baseUrl}/api/threads`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "同步期间新建对话" }),
      });
      assert.equal(created.status, 201);
    } finally {
      releaseDetail.resolve();
    }
    const synced = await sync;
    assert.ok(synced.threads.some((t) => t.title === "同步期间新建对话"));
    assert.ok(synced.threads.some((t) => t.workflow?.runId === "run-feishu-test"));

    // 2. Upload malformed X-File-Name must not 500, must not leak internal path, and bad GET returns 400
    const badUploadRes = await fetch(`${baseUrl}/api/uploads`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", "X-File-Name": "%E0%A4%A-bad.txt" },
      body: "hello attachment",
    });
    assert.equal(badUploadRes.status, 201);
    const uploaded = await badUploadRes.json();
    assert.equal("path" in uploaded, false);
    assert.ok(uploaded.storedName);
    assert.ok(fs.existsSync(path.join(tmpDir, "uploads", uploaded.storedName)));

    const badGetRes = await fetch(`${baseUrl}/api/uploads/%E0%A4%A`);
    assert.equal(badGetRes.status, 400);

    // 3. Deleting thread cleans up orphaned uploads
    const upThreadRes = await fetch(`${baseUrl}/api/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "附件对话", provider: "agy", model: "test-model" }),
    });
    const upThread = await upThreadRes.json();
    // Attach file in store via turn start + stop
    const startTurnRes = await fetch(`${baseUrl}/api/threads/${upThread.id}/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "检查附件", provider: "agy", model: "test-model", attachments: [uploaded] }),
    });
    assert.equal(startTurnRes.status, 202);
    await new Promise((r) => setTimeout(r, 200));

    // Stop must attempt remote agent/turn/interrupt
    const stopRes = await fetch(`${baseUrl}/api/threads/${upThread.id}/stop`, { method: "POST" });
    assert.equal(stopRes.status, 200);
    const stopBody = await stopRes.json();
    assert.equal(stopBody.remoteCanceled, true);
    assert.ok(rpcCalls.some((c) => c.method === "agent/turn/interrupt"));

    const delRes = await fetch(`${baseUrl}/api/threads/${upThread.id}?force=1`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(path.join(tmpDir, "uploads", uploaded.storedName)), false);

    // 4. Quota refresh watches QUOTA_STATE_DIR and coalesces concurrent requests quickly
    setTimeout(() => {
      fs.writeFileSync(path.join(quotaDir, "claude-quota.json"), JSON.stringify({ updatedAt: Date.now() }), "utf8");
      fs.writeFileSync(path.join(quotaDir, "agy-quota.json"), JSON.stringify({ updatedAt: Date.now() }), "utf8");
    }, 150);
    const qStart = Date.now();
    const [q1, q2] = await Promise.all([
      fetch(`${baseUrl}/api/quotas?refresh=1`).then((r) => r.json()),
      fetch(`${baseUrl}/api/quotas?refresh=1`).then((r) => r.json()),
    ]);
    assert.ok(Date.now() - qStart < 2500, "quota refresh should finish promptly once quota files update");
    assert.equal(q1.items.length, 3);
    assert.equal(q2.items.length, 3);
    assert.equal(quotaCalls, 3, "concurrent quota refreshes should share one upstream fetch");

    // 5. Bounded retry loop terminates cleanly as status=unknown when upstream thread/read fails repeatedly
    failThreadRead = true;
    const retryThread = await fetch(`${baseUrl}/api/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "重试上限测试", provider: "agy", model: "test-model" }),
    }).then((r) => r.json());
    await fetch(`${baseUrl}/api/threads/${retryThread.id}/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "触发失败重试", provider: "agy", model: "test-model" }),
    });
    const retryDeadline = Date.now() + 4000;
    let finalStatus = "";
    while (Date.now() < retryDeadline) {
      const detail = await fetch(`${baseUrl}/api/threads/${retryThread.id}`).then((r) => r.json());
      finalStatus = detail.thread?.liveRun?.status || "";
      if (finalStatus === "unknown") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(finalStatus, "unknown");

    // 6. POST /api/workspaces returns 409 cleanly
    const wsRes = await fetch(`${baseUrl}/api/workspaces`, { method: "POST" });
    assert.equal(wsRes.status, 409);

    // 7. GET /api/events streams SSE connected + real-time thread updates
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get("content-type") || "", /text\/event-stream/);
    assert.equal(sseRes.headers.get("x-accel-buffering"), "no");
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    const readUntil = async (needle, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (sseBuf.includes(needle)) return true;
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise((_, rej) => setTimeout(() => rej(new Error("SSE read timeout")), Math.max(50, deadline - Date.now()))),
        ]);
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
      }
      return sseBuf.includes(needle);
    };
    assert.equal(await readUntil("event: connected"), true, "SSE should emit connected event");
    const sseThread = await fetch(`${baseUrl}/api/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "SSE 实时推送测试", provider: "agy", model: "test-model" }),
    }).then((r) => r.json());
    assert.ok(sseThread.id);
    assert.equal(await readUntil("event: threads.changed"), true, "SSE should broadcast threads.changed on thread creation");
    sseAbort.abort();
  } finally {
    child.kill("SIGTERM");
    await closeHttp(mockWorkbench);
    await closeHttp(mockHermes);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ─── Supplemental unit tests ────────────────────────────────────────────────

test("isGoalCompletedReply: null/undefined/empty inputs always return false", () => {
  assert.equal(isGoalCompletedReply(null), false);
  assert.equal(isGoalCompletedReply(undefined), false);
  assert.equal(isGoalCompletedReply(""), false);
  assert.equal(isGoalCompletedReply("   "), false);
  assert.equal(isGoalCompletedReply(0), false);
});

test("isGoalCompletedReply: [GOAL_DONE] matching is case-insensitive and position-independent", () => {
  assert.equal(isGoalCompletedReply("[goal_done]"), true);
  assert.equal(isGoalCompletedReply("[GOAL_DONE]"), true);
  assert.equal(isGoalCompletedReply("步骤全部完成。\n[GOAL_DONE]"), true);
  assert.equal(isGoalCompletedReply("[GOAL_DONE] 任务已结束"), true);
  // Structured JSON verdict takes precedence over prose
  assert.equal(isGoalCompletedReply('已完成验证 {"goal_done": true, "evidence": "tests 10/10"}'), true);
  assert.equal(isGoalCompletedReply('目标已达成 {"goal_done": false, "evidence": "still failing"}'), false);
  // Echoed prompt instructions must NOT prematurely complete a goal
  assert.equal(isGoalCompletedReply("提示要求：若目标已完全闭环，请输出 [GOAL_DONE]。目前仍在排查中。"), false);
  assert.equal(isGoalCompletedReply("如果目标已达成再收尾，目前还差最后一步。"), false);
  // Not a GOAL_DONE match — partial tag
  assert.equal(isGoalCompletedReply("[GOAL_DON]"), false);
});

test("isGoalCompletedReply: post-match negation in the same clause is rejected (former known false positive)", () => {
  // Claims are only claims; delivery evidence is checked separately (scripts/delivery.test.mjs).
  assert.equal(isGoalCompletedReply("目标已达成，但实际上并未完成。"), false);
  assert.equal(isGoalCompletedReply("目标已达成吗？还需要确认。"), false);
  assert.equal(isGoalCompletedReply("全部测试通过，目标已达成。"), true);
  // Prefix negation is correctly handled
  assert.equal(isGoalCompletedReply("并未确认目标已达成。"), false);
});

test("autoHealStaleUnknown: unknown run with no turnId is always stale regardless of age", () => {
  const thread = {
    id: "th-no-tid",
    activeProvider: "codex",
    nativeSessions: { codex: "sess-x" },
    providerThreads: { codex: "pt-x" },
    liveRun: { status: "unknown", provider: "codex" }, // no turnId
  };
  // maxAgeMs is huge but absence of turnId forces isStale = true
  assert.equal(autoHealStaleUnknown(thread, { nowMs: Date.now(), maxAgeMs: 999_999_999 }), true);
  assert.equal(thread.liveRun.status, "interrupted");
  assert.ok(thread.liveRun.completedAt, "completedAt must be set after healing");
  assert.equal(thread.nativeSessions.codex, undefined, "nativeSessions handle must be cleared");
  assert.equal(thread.providerThreads.codex, undefined, "providerThreads handle must be cleared");
});

test("autoHealStaleUnknown: non-unknown statuses and threads without liveRun are no-ops", () => {
  const running = {
    id: "th-running",
    liveRun: { status: "running", turnId: "t1", acceptedAt: "2000-01-01T00:00:00.000Z" },
  };
  assert.equal(autoHealStaleUnknown(running, { nowMs: Date.now() }), false);
  assert.equal(running.liveRun.status, "running");

  const completed = {
    id: "th-done",
    liveRun: { status: "completed", turnId: "t2", acceptedAt: "2000-01-01T00:00:00.000Z" },
  };
  assert.equal(autoHealStaleUnknown(completed, { nowMs: Date.now() }), false);

  const noLiveRun = { id: "th-idle", turns: [] };
  assert.equal(autoHealStaleUnknown(noLiveRun, { nowMs: Date.now() }), false);
});

test("buildHandoffSummary: tolerates turns with null or missing content without throwing", () => {
  const thread = {
    turns: [
      { id: "t1", role: "user", provider: "agy", content: "正常消息" },
      { id: "t2", role: "assistant", provider: "agy", content: null },
      { id: "t3", role: "user", provider: "agy", content: undefined },
      { id: "t4", role: "assistant", provider: "agy", content: "A".repeat(120) },
    ],
  };
  let result;
  assert.doesNotThrow(() => {
    result = buildHandoffSummary(thread, "agy", "claude");
  });
  assert.ok(typeof result === "string" && result.length > 0, "should return a non-empty string");
  assert.ok(result.includes("Antigravity"), "should name the previous provider");
  assert.ok(result.includes("Claude"), "should name the next provider");
  // Long content gets "…" appended
  assert.ok(result.includes("…"), "long content turn should be truncated with ellipsis");
});

test("buildHandoffSummary: empty turn list produces summary with zero-item note", () => {
  const thread = { turns: [] };
  const result = buildHandoffSummary(thread, "codex", "agy");
  assert.ok(result.includes("0 条"), "should report zero context turns");
});

test("applyRun: idempotent — calling twice on same run does not duplicate turns", () => {
  const thread = { id: "th-idem", turns: [], workflow: { id: "run-idem", runId: "run-idem", postedSteps: [] } };
  const run = {
    id: "run-idem",
    status: "completed",
    planner: "hermes",
    steps: [{ id: "s1", order: 1, label: "写代码", provider: "codex", status: "completed", output: "done" }],
    events: [],
    summary: "完成",
  };
  applyRun(thread, run);
  const turnCountAfterFirst = thread.turns.length;
  applyRun(thread, run);
  assert.equal(thread.turns.length, turnCountAfterFirst, "second applyRun must not duplicate turns");
});

test("applyRun: populates liveRun.error from failed step when run.error is absent", () => {
  const thread = { id: "th-fail-step", turns: [] };
  const done = applyRun(thread, {
    id: "run-fail-1",
    status: "partial",
    planner: "hermes",
    steps: [{ id: "s1", order: 1, label: "代码审计", provider: "claude", status: "failed", error: "step timed out after 15 min" }],
    events: [],
  });
  assert.equal(done, true);
  assert.equal(thread.liveRun.status, "failed");
  assert.match(thread.liveRun.error, /步骤 1「代码审计」失败：step timed out after 15 min/);
});

test("HTTP: readJsonBody rejects oversized payload with 500 and closes the connection", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-webui-bodylimit-"));
  const mockWorkbench = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "rpc/result", result: { data: [{ id: "m", isDefault: true }] } }));
  });
  const workbenchUrl = await listenHttp(mockWorkbench);
  const mockHermes = http.createServer((req, res) => { req.resume(); res.writeHead(404); res.end("{}"); });
  const hermesUrl = await listenHttp(mockHermes);
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(tmpDir, "store.json"), JSON.stringify({
    workspaces: [{ id: "ws-bl", name: "T", path: "/tmp", remoteMount: "", createdAt: now }],
    threads: [], quotas: null,
  }), "utf8");
  const port = 34000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", "fixture-server.mjs")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: tmpDir,
      WORKBENCH_URL: workbenchUrl, HERMES_API_URL: hermesUrl, WORKBENCH_ACCESS_TOKEN: "tok" },
    stdio: "pipe",
  });
  try {
    await waitForReady(`http://127.0.0.1:${port}`);
    // Send 11 MB of JSON to a JSON endpoint — should get 500, not hang
    const oversized = JSON.stringify({ content: "x".repeat(11 * 1024 * 1024) });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    let status;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/threads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: oversized,
        signal: ctrl.signal,
      });
      status = res.status;
    } finally {
      clearTimeout(timer);
    }
    assert.equal(status, 500, "oversized JSON body should return 500");
  } finally {
    child.kill("SIGTERM");
    await closeHttp(mockWorkbench);
    await closeHttp(mockHermes);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HTTP: clientRequestId deduplication — replay returns 202 replayed, conflict returns 409", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-webui-reqid-"));
  const mockWorkbench = http.createServer((req, res) => {
    req.resume();
    const url = new URL(req.url || "/", "http://x");
    if (url.pathname === "/api/rpc") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "rpc/result", result: { data: [{ id: "m1", isDefault: true }] } }));
      return;
    }
    res.writeHead(404); res.end("{}");
  });
  const workbenchUrl = await listenHttp(mockWorkbench);
  const mockHermes = http.createServer((req, res) => { req.resume(); res.writeHead(404); res.end("{}"); });
  const hermesUrl = await listenHttp(mockHermes);
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(tmpDir, "store.json"), JSON.stringify({
    workspaces: [{ id: "ws-rid", name: "T", path: "/tmp", remoteMount: "", createdAt: now }],
    threads: [{
      id: "th-rid-1", workspaceId: "ws-rid", title: "重放测试", activeProvider: "agy",
      activeModel: "m1", createdAt: now, updatedAt: now, turns: [],
    }],
    quotas: null,
  }), "utf8");
  const port = 34000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", "fixture-server.mjs")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: tmpDir,
      WORKBENCH_URL: workbenchUrl, HERMES_API_URL: hermesUrl, WORKBENCH_ACCESS_TOKEN: "tok",
      TURN_RECOVER_MAX_ERRORS: "1", TURN_POLL_INTERVAL_MS: "5000" },
    stdio: "pipe",
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForReady(base);
    // First request with a stable clientRequestId
    const rid = "stable-req-id-001";
    const r1 = await fetch(`${base}/api/threads/th-rid-1/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "初始内容", provider: "agy", model: "m1", clientRequestId: rid }),
    });
    assert.equal(r1.status, 202);
    const b1 = await r1.json();
    assert.equal(b1.replayed, undefined, "first request must not be marked replayed");

    // Identical replay → 202 with replayed flag
    const r2 = await fetch(`${base}/api/threads/th-rid-1/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "初始内容", provider: "agy", model: "m1", clientRequestId: rid }),
    });
    assert.equal(r2.status, 202);
    const b2 = await r2.json();
    assert.equal(b2.replayed, true, "identical replay must set replayed:true");

    for (const change of [{ effort: "high" }, { quotedTurn: { id: "another" } }, { attachments: [{ id: "other" }] }]) {
      const conflict = await fetch(base + "/api/threads/th-rid-1/turns", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "初始内容", clientRequestId: rid, ...change }),
      });
      assert.equal(conflict.status, 409);
    }
    // Same requestId but different content → 409 conflict
    const r3 = await fetch(`${base}/api/threads/th-rid-1/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "不同内容！", provider: "agy", model: "m1", clientRequestId: rid }),
    });
    assert.equal(r3.status, 409, "conflicting content with same requestId must return 409");
  } finally {
    child.kill("SIGTERM");
    await closeHttp(mockWorkbench);
    await closeHttp(mockHermes);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("a cached page picks up nested JS changes without invalidating unrelated modules", async t => {
  const { createStaticHandler } = await import("../lib/static.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "garden-cache-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "js"));
  const put = (name, body) => fs.writeFileSync(path.join(dir, name), body);
  put("index.html", '<link rel="modulepreload" href="/zhimengyuan/app.js"><script src="/zhimengyuan/app.js"></script>');
  put("app.js", 'import { text } from "./js/today.js"; import("./js/other.js");');
  put("js/today.js", 'export { text } from "./labels.js?v=old";');
  put("js/other.js", 'export const n=1;');
  const load = (labels) => {
    put("js/labels.js", labels);
    const serve = createStaticHandler(dir);
    const read = (file, etag) => {
      const response = {};
      serve({
        writeHead(status, headers) { Object.assign(response, {status, headers}); },
        end(buf) { response.body = buf?.toString(); },
      }, file, new URLSearchParams(), { headers: { "if-none-match": etag } });
      return response;
    };
    const urls = body => [...body.matchAll(/[\w.-]+\.js\?v=[0-9a-f]{8}/g)].map(m => m[0]);
    const [entry, preload] = urls(read("/").body);
    assert.ok(entry);
    assert.equal(preload, entry);
    const app = read("/app.js");
    const [today, other] = urls(app.body);
    const [catalog] = urls(read("/js/today.js").body);
    return { entry, today, other, catalog, etag:app.headers.ETag, read };
  };
  const first = load('export const text="今天";');
  const second = load('export const text="弹出时间";');
  assert.notEqual(second.catalog, first.catalog);
  assert.notEqual(second.today, first.today);
  assert.notEqual(second.entry, first.entry);
  assert.equal(second.other, first.other);
  assert.equal(second.read("/app.js", first.etag).status, 200);
  assert.equal(second.read("/app.js", second.etag).status, 304);
  assert.equal(load('export const text="弹出时间";').entry, second.entry);
});

test("after restart a native turn completes without a browser, and only its queued successor starts", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-reattach-"));
  const file = path.join(dir, "store.json");
  const now = new Date().toISOString();
  const thread = {
    id: "open", workspaceId: "w", title: "open", activeProvider: "codex", activeModel: "test",
    nativeSessions: {codex: "s"}, turns: [], updatedAt: now, createdAt: now,
    liveRun: {status: "running", provider: "codex", threadId: "s", turnId: "first", clientRequestId: "one"},
    queuedTurns: [{id: "q", clientRequestId: "two", content: "next", provider: "codex", model: "test"}],
  };
  const paused = {...thread, id: "paused", liveRun: {...thread.liveRun, status: "paused", threadId: "p"}};
  fs.writeFileSync(file, JSON.stringify({workspaces: [{id: "w", path: dir}], threads: [thread, paused]}));
  const starts = [], reads = [], fullReads = [];
  let done = false;
  const upstream = http.createServer(async (req, res) => {
    if (req.url !== "/api/rpc") return res.end('{"runs":[]}');
    let body = "";
    for await (const chunk of req) body += chunk;
    const {method, params} = JSON.parse(body);
    const id = starts.length ? "second" : "first";
    const turn = {id, status: done ? "completed" : "inProgress", items: [{type:"agentMessage",text:done ? "full " + id : "working"}]};
    let result = {};
    if (method === "turn/start") {
      starts.push(params.input[0].text);
      result = {turn:{id:"second"}};
    } else if (method === "thread/read" || method === "thread/turns/list") {
      reads.push(params.threadId);
      if (method === 'thread/read') fullReads.push(id);
      result = method === "thread/read" ? {thread:{turns:[turn]}} : {data:[{...turn,items:[]}]};
    } else if (method === "host/thread/live") result = {active:!done,turn};
    res.end(JSON.stringify({type:"rpc/result",result}));
  });
  const url = await listenHttp(upstream);
  const child = spawn(process.execPath, ["scripts/fixture-server.mjs"], {cwd: ROOT, env:{
    PATH:process.env.PATH, HOME:dir, HOST:"127.0.0.1", PORT:"0", DATA_DIR:dir, DEFAULT_WORKSPACE_PATH:dir,
    WORKBENCH_URL:url, WORKBENCH_ACCESS_TOKEN:"test", HERMES_API_URL:url, TURN_POLL_INTERVAL_MS:"80",
  }});
  t.after(async () => {
    if (child.exitCode == null) { const exited = new Promise(r=>child.once("exit",r)); child.kill(); await exited; }
    await closeHttp(upstream);
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const until = async check => {
    for (let i=0;i<150;i++) {
      if (check(JSON.parse(fs.readFileSync(file)).threads[0])) return;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.fail("no background recovery");
  };
  await until(row=>row.liveRun.items?.[0]?.text==="working");
  assert.deepEqual(fullReads, []);
  done = true;
  await until(row=>row.liveRun.turnId==="second" && row.liveRun.status==="completed");
  const rows = JSON.parse(fs.readFileSync(file)).threads;
  assert.deepEqual(fullReads, ["first","second"]);
  assert.deepEqual(starts,["next"]);
  assert.deepEqual(rows[0].turns.filter(x=>x.role==="assistant").map(x=>x.content),["full first","full second"]);
  assert.equal(rows[1].liveRun.status,"paused");
  assert.ok(reads.every(id=>id==="s"));
});
