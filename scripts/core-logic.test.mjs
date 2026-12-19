import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { modelServiceTiers } from "../lib/effort.mjs";
import { createModelCatalogRefresh } from "../public/js/model-catalog-refresh.js";

const nativeTurns = [];
const steerCalls = [];
const modelCalls = [];
const quotaCalls = [];
let agyQuotaUnavailable = false;
let root;
let apiUrl;
let webui;
let upstream;
let client;
let agyRetryAt = null;
let createdSessions = 0;

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  if (!server?.listening) return;
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

function complete(turn) {
  turn.status = "completed";
  turn.items = [{ id: turn.id, type: "agentMessage", text: "完成 " + turn.id }];
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "zmy-webui-core-"));
  upstream = createHttpServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.includes("-rate-limits")) {
      quotaCalls.push(req.url);
      const [provider] = req.url.slice("/api/".length).split("-");
      return res.end(JSON.stringify({
        updatedAt: Date.now() - (provider === "agy" ? 16 * 60_000 : 0),
        rateLimits: { primary: { usedPercent: provider === "relay" ? 125 : provider === "agy" ? 0 : 35, windowDurationMins: 300 } },
        ...(provider === "agy" ? {
          currentAccountId: "acc_1",
          account: { id: "acc_2" },
          accounts: [{ id: "acc_1", updatedAt: Date.now() - 16 * 60_000,
            ...(agyQuotaUnavailable ? { error: "ineligible" }
              : { rateLimits: { primary: { usedPercent: 35, windowDurationMins: 300 } } }) }],
        } : {}),
      }));
    }
    if (req.url === "/api/agy-accounts") return res.end(JSON.stringify({ accounts: [{ enabled: true, cooldownUntil: agyRetryAt }] }));
    if (req.url !== "/api/rpc") return res.end(JSON.stringify({ runs: [] }));
    let body = "";
    for await (const chunk of req) body += chunk;
    const { method, params } = JSON.parse(body);
    let result;
    switch (method) {
      case "model/list":
      case "agent/model/list":
        modelCalls.push(params.executor);
        if (params.executor === "antigravity" && agyRetryAt > Date.now()) {
          return res.end(JSON.stringify({ type: "rpc/error", error: "All agy accounts are currently in rate-limit cooldown" }));
        }
        result = { data: [{
          id: "test-model", isDefault: true,
          ...(params.executor === "codex" ? {
            serviceTiers: [{ id: "priority", name: "Fast" }, { id: "experimental" }],
            supportedReasoningEfforts: ["high", "low"],
          } : {}),
        }] };
        break;
      case "thread/start":
      case "agent/thread/start":
        result = { thread: { id: `session-new-${++createdSessions}` } };
        break;
      case "turn/start":
      case "agent/turn/start": {
        if (params.threadId === "session-failover-acc1") {
          return res.end(JSON.stringify({ type: "rpc/error", error: "429 RESOURCE_EXHAUSTED: quota exceeded on acc_1" }));
        }
        const isInlineQuotaSession = params.threadId === "session-inline-quota-acc2";
        const turn = {
          id: `native-${nativeTurns.length + 1}`,
          threadId: params.threadId,
          input: params.input[0].text,
          serviceTier: Object.hasOwn(params, "serviceTier") ? params.serviceTier : "omitted",
          effort: params.effort,
          status: (params.threadId.startsWith("session-new-") || isInlineQuotaSession) ? "completed" : "inProgress",
          items: isInlineQuotaSession
            ? [{ type: "agentMessage", status: "completed", text: "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h29m12s.\n" }]
            : (params.threadId.startsWith("session-new-") ? [{ type: "agentMessage", text: "账号2接力完成" }] : []),
        };
        nativeTurns.push(turn);
        result = { turn: { id: turn.id } };
        break;
      }
      case "turn/steer":
      case "agent/turn/steer":
        steerCalls.push(params);
        await delay(80);
        if (params.input[0].text === "lost") return res.destroy();
        if (params.input[0].text === "rejected") {
          res.writeHead(409);
          return res.end(JSON.stringify({error: "No trusted running turn to steer"}));
        }
        result = { turnId: params.expectedTurnId, ...(method.startsWith("agent/") ? {queued: true, steering: false} : {}) };
        break;
      case "agent/turn/interrupt":
        result = {};
        break;
      case "thread/read":
      case "agent/thread/read": {
        if (method === "thread/read" && params.includeTurns === false) {
          result = { thread: { id: params.threadId, status: { type: "idle" } } };
          break;
        }
        const turns = nativeTurns.filter((turn) => turn.threadId === params.threadId);
        const gate = readGates.get(params.threadId);
        if (gate) {
          gate.entered.resolve();
          await gate.release.promise;
        }
        result = { thread: { turns } };
        break;
      }
      default:
        res.writeHead(404);
        return res.end(JSON.stringify({ error: `Unexpected RPC ${method}` }));
    }
    res.end(JSON.stringify({ type: "rpc/result", result }));
  });

  const upstreamUrl = await listen(upstream);
  Object.assign(process.env, {
    DATA_DIR: root,
    DEFAULT_WORKSPACE_PATH: root,
    QUOTA_STATE_DIR: root,
    QUOTA_WAIT_MS: "0",
    WORKBENCH_URL: upstreamUrl,
    WORKBENCH_ACCESS_TOKEN: "test-token",
    HERMES_API_URL: upstreamUrl,
    HERMES_API_TOKEN: "test-token",
    FEISHU_NOTIFY_WEBHOOK: "",
    FEISHU_BOT_WEBHOOK: "",
    TURN_POLL_INTERVAL_MS: "50",
  });
  client = await import("../integrations/workbench-client.mjs");
  const { createServer } = await import("../server.mjs");
  await writeFile(join(root, "store.json"), JSON.stringify({
    workspaces: [{ id: "ws-test", name: "Test" }],
    threads: [
      makeThread("queue"),
      makeThread("guide", {activeProvider: "codex", nativeSessions: {codex: "session-guide"}}),
      makeThread("follow"),
      makeThread("follow-claude", {activeProvider:"claude",nativeSessions:{claude:"session-follow-claude"}}),
      makeThread("speed", { activeProvider: "codex", nativeSessions: { codex: "session-speed" } }),
      makeThread("undo", {
        liveRun: { status: "paused" },
        queuedTurns: ["one", "two", "three"].map(id => ({
          id, clientRequestId: id, content: id, attachments: [{ storedName: "sample.txt" }],
          quotedTurn: { id: "original" }, model: "test", effort: "high",
        })),
      }),
      makeThread("undo-idle"),
      makeThread("replay"),
      makeThread("stop"),
      makeThread("refresh", {
        liveRun: { status: "running", provider: "agy", threadId: "session-refresh", turnId: "recover-target" },
      }),
    ],
    quotas: null,
  }));
  apiUrl = await listen(webui = createServer());
});

function makeThread(id, overrides = {}) {
  const now = new Date().toISOString();
  return {
    id,
    workspaceId: "ws-test",
    title: id,
    activeProvider: "agy",
    activeModel: "test-model",
    nativeSessions: { agy: `session-${id}` },
    turns: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const readGates = new Map();
after(async () => {
  for (const gate of readGates.values()) gate.release.resolve();
  await close(webui);
  await close(upstream);
  if (root) await rm(root, { recursive: true, force: true });
});

async function request(id, method = "GET", body) {
  const res = await fetch(apiUrl + "/api/threads/" + id, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(3000),
  });
  return { status: res.status, data: await res.json() };
}

async function send(id, requestId, content) {
  return request(`${id}/turns`, "POST", { clientRequestId: requestId, content });
}

async function storedThread(id) {
  const store = JSON.parse(await readFile(join(root, "store.json"), "utf8"));
  return store.threads.find((thread) => thread.id === id);
}

async function waitFor(read, accepts) {
  const deadline = Date.now() + 2500;
  do {
    const value = await read();
    if (accepts(value)) return value;
    await delay(20);
  } while (Date.now() < deadline);
  assert.fail("Expected state was not reached within 2.5 s");
}

test("provider catalog coalesces parallel requests and reuses the loaded models", async () => {
  const catalogs = await Promise.all(Array.from({ length: 8 }, () => client.providers()));
  assert.deepEqual(modelCalls.slice().sort(), ["antigravity", "claude", "codex"]);
  assert.deepEqual(catalogs[0].map((p) => p.defaultModel), Array(3).fill("test-model"));
  assert.deepEqual(catalogs, Array(8).fill(catalogs[0]));
  assert.deepEqual(await client.providers(), catalogs[0]);
  assert.equal(modelCalls.length, 3);
});

test("quota initialization shares upstream reads and persists freshness and clamped percentages", async () => {
  const load = async () => {
    const response = await fetch(apiUrl + "/api/quotas", { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const snapshots = await Promise.all([load(), load(), load()]);
  assert.deepEqual(snapshots, Array(3).fill(snapshots[0]));
  assert.equal(quotaCalls.length, 3);
  assert.ok(quotaCalls.includes("/api/agy-rate-limits?refresh=1"));
  const fields = snapshots[0].items.map(({ provider, status, usedPct }) => [provider, status, usedPct]);
  assert.deepEqual(fields, [["claude", "observed", 65], ["codex", "observed", 0], ["agy", "stale", 65]]);
  const store = JSON.parse(await readFile(join(root, "store.json"), "utf8"));
  assert.deepEqual(store.quotas, snapshots[0]);
  assert.deepEqual(await load(), store.quotas);
  assert.equal(quotaCalls.length, 3);
});

test("AGY quota reports verification required when only the other account has numbers", async () => {
  agyQuotaUnavailable = true;
  try {
    const { items } = await client.quotaSnapshot(true, { provider: "agy" });
    const agy = items.find(item => item.provider === "agy");
    assert.equal(agy.status, "unknown");
    assert.equal(agy.usedPct, null);
    assert.match(agy.windowLabel, /需要 Google 验证/);
  } finally {
    agyQuotaUnavailable = false;
  }
});

test("subscription expiry PATCH validates input, persists across GET /api/quotas, and clears cleanly", async () => {
  const patchExpiry = async (body) => {
    const res = await fetch(apiUrl + "/api/quotas/subscription-expiry", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    return { status: res.status, data: await res.json() };
  };
  assert.equal((await patchExpiry({ provider: "unknown", expiresAt: "2026-12-28" })).status, 400);
  assert.equal((await patchExpiry({ provider: "claude", expiresAt: "2026-02-30" })).status, 400);
  const setRes = await patchExpiry({ provider: "claude", expiresAt: "2026-12-28" });
  assert.equal(setRes.status, 200);
  assert.equal(setRes.data.expiresAt, "2026-12-28");
  const claudeItem = setRes.data.quotas.items.find((it) => it.provider === "claude");
  assert.equal(claudeItem.subscriptionExpiresAt, "2026-12-28");
  assert.equal(claudeItem.subscriptionExpirySource, "manual");
  const fetched = await (await fetch(apiUrl + "/api/quotas", { signal: AbortSignal.timeout(3000) })).json();
  assert.equal(fetched.items.find((it) => it.provider === "claude").subscriptionExpiresAt, "2026-12-28");
  const clearRes = await patchExpiry({ provider: "claude", expiresAt: null });
  assert.equal(clearRes.status, 200);
  assert.equal(clearRes.data.expiresAt, null);
  assert.equal(clearRes.data.quotas.items.find((it) => it.provider === "claude").subscriptionExpiresAt, null);
});

test("native recovery preserves a missing turn and imports a completed reply only once", async () => {
  const thread = makeThread("unit", {
    liveRun: { status: "unknown", provider: "agy", threadId: "session-unit", turnId: "unit-turn" },
  });
  const before = structuredClone(thread);
  assert.equal(await client.recoverTurn(thread), false);
  assert.deepEqual(thread, before);
  const turn = { id: "unit-turn", threadId: "session-unit" };
  complete(turn);
  nativeTurns.push(turn);
  assert.equal(await client.recoverTurn(thread), true);
  assert.equal(await client.recoverTurn(thread), false);
  assert.equal(thread.liveRun.status, "completed");
  assert.equal(thread.liveRun.connectionError, null);
  assert.deepEqual(thread.turns.map(({ id, role, content }) => ({ id, role, content })), [
    { id: "unit-turn", role: "assistant", content: "完成 unit-turn" },
  ]);
});

test("speed options require advertised priority on an eligible transport", () => {
  const model = { serviceTiers: [{ id: "priority" }] };
  assert.deepEqual(modelServiceTiers("claude", model), ["default", "priority"]);
  assert.deepEqual(modelServiceTiers("claude", {serviceTiers: []}), []);
  assert.deepEqual(modelServiceTiers("agy", model), []);
  assert.deepEqual(modelServiceTiers("codex", {additionalSpeedTiers: ["priority"]}), ["default", "priority"]);
  assert.deepEqual(modelServiceTiers("codex", {serviceTiers: [], additionalSpeedTiers: ["priority"]}), []);
});

test("speed is validated against the selected model before admission, independently of effort", async () => {
  const catalog = await client.providers();
  assert.deepEqual(catalog.find(p => p.id === "codex").modelDetails[0].serviceTiers, ["default", "priority"]);
  for (const [provider, serviceTier] of [["agy", "priority"], ["claude", "priority"], ["codex", "experimental"], ["codex", ["priority"]]]) {
    const body = { provider, model: "test-model", serviceTier };
    assert.equal((await request("speed/turns", "POST", { ...body, content: "invalid" })).status, 400);
    assert.equal((await request("speed/goal", "POST", { ...body, goal: "invalid" })).status, 400);
  }
  assert.equal((await storedThread("speed")).turns.length, 0);
});

test("queued speed changes reach the same native session, including reset after Fast", async () => {
  const submit = (id, serviceTier) => request("speed/turns", "POST", {
    content: id, clientRequestId: id, provider: "codex", model: "test-model", effort: "high", serviceTier,
  });
  assert.equal((await submit("fast", "priority")).status, 202);
  assert.equal((await submit("fast", "default")).status, 409);
  assert.equal((await submit("normal", "default")).data.queueLength, 1);
  assert.equal((await submit("reset", null)).data.queueLength, 2);
  const read = () => storedThread("speed");
  for (const [id, tier] of [["fast", "priority"], ["normal", "default"], ["reset", null]]) {
    const thread = await waitFor(read, t => t.liveRun?.clientRequestId === id && t.liveRun.status === "running");
    assert.equal(thread.activeServiceTier, tier);
    const turn = nativeTurns.find(t => t.id === thread.liveRun.turnId);
    assert.equal(turn.serviceTier, tier);
    assert.equal(turn.effort, "high");
    complete(turn);
  }
  const final = await waitFor(read, t => t.liveRun.status === "completed");
  assert.deepEqual(final.turns.filter(t => t.role === "assistant").map(t => t.serviceTier), ["priority", "default", null]);
});

test("queued turns drain in FIFO order and persist concurrent thread metadata changes", async () => {
  const first = await send("queue", "a", "first");
  assert.equal(first.status, 202);
  const active = await waitFor(() => storedThread("queue"), (thread) => thread.liveRun?.status === "running");
  const second = await send("queue", "b", "second");
  const third = await send("queue", "c", "third");
  assert.equal(second.data.queueLength, 1);
  assert.equal(third.data.queueLength, 2);
  assert.equal((await request("queue", "PATCH", { title: "renamed", pinned: true })).status, 200);
  assert.equal((await request("replay", "PATCH", { archived: true })).status, 200);

  let activeTurnId = active.liveRun.turnId;
  for (const nextId of ["b", "c", null]) {
    complete(nativeTurns.find((turn) => turn.id === activeTurnId));
    const saved = await waitFor(() => storedThread("queue"), (thread) => nextId
      ? thread.liveRun.clientRequestId === nextId && thread.liveRun.status === "running"
      : thread.liveRun.status === "completed");
    activeTurnId = saved.liveRun.turnId;
  }

  const saved = await storedThread("queue");
  assert.equal(saved.title, "renamed");
  assert.equal(saved.pinned, true);
  assert.equal((await storedThread("replay")).archived, true);
  assert.deepEqual(saved.queuedTurns, []);
  assert.deepEqual(saved.turns.filter((turn) => turn.role === "user").map((turn) => turn.content), ["first", "second", "third"]);
  assert.equal(saved.turns.filter((turn) => turn.role === "assistant").length, 3);
  assert.deepEqual(nativeTurns.filter((turn) => turn.threadId === "session-queue").map((turn) => turn.input), ["first", "second", "third"]);
});

test("queue deletion survives reread, restores in order once, and excludes edits", async () => {
  const original = (await storedThread("undo")).queuedTurns;
  for (const id of ["one", "two"]) {
    assert.equal((await request("undo/queue/" + id, "DELETE")).status, 200);
  }
  assert.equal((await send("undo", "one", "one")).status, 409);
  assert.equal((await request("undo/queue/one", "DELETE")).status, 404);
  for (const id of ["one", "two"]) {
    const url = "undo/queue/" + id + "/restore";
    const pair = await Promise.all([request(url, "POST"), request(url, "POST")]);
    assert.deepEqual(pair.map(r => r.status).sort(), [200, 404]);
  }
  const saved = await storedThread("undo");
  assert.equal(saved.liveRun.status, "paused");
  assert.deepEqual(saved.queuedTurns.map(({queueOrder, ...q}) => q), original);
  assert.equal((await request("undo/queue/two/edit", "POST")).status, 200);
  assert.equal((await request("undo/queue/two/restore", "POST")).status, 404);
});

test("deleted work stays out of execution until restored to an idle thread", async () => {
  const id = "undo-idle";
  await send(id, "first", "active");
  const running = await waitFor(() => storedThread(id), t => t.liveRun?.status === "running");
  const queued = await send(id, "second", "later");
  const url = id + "/queue/" + queued.data.thread.queuedTurns[0].id;
  assert.equal((await request(url, "DELETE")).status, 200);
  complete(nativeTurns.find(t => t.id === running.liveRun.turnId));
  await waitFor(() => storedThread(id), t => t.liveRun.status === "completed");
  assert.equal((await request(url + "/restore", "POST")).status, 200);
  const next = await waitFor(() => storedThread(id), t => t.liveRun.clientRequestId === "second" && t.liveRun.status === "running");
  assert.equal((await request(url + "/restore", "POST")).status, 404);
  complete(nativeTurns.find(t => t.id === next.liveRun.turnId));
  await waitFor(() => storedThread(id), t => t.liveRun.status === "completed");
});

test("replaying a queued submission stores one queue entry", async () => {
  assert.equal((await send("replay", "active", "on hold")).status, 202);
  await waitFor(() => storedThread("replay"), (thread) => thread.liveRun?.status === "running");
  try {
    const results = await Promise.all([
      send("replay", "same", "queued"),
      send("replay", "same", "queued"),
    ]);
    assert.deepEqual(results.map((result) => result.status), [202, 202]);
    assert.equal(results.filter(result => result.data.replayed).length, 1);
    assert.equal((await send("replay", "same", "different content")).status, 409);
    assert.deepEqual((await storedThread("replay")).queuedTurns.map((item) => item.clientRequestId), ["same"]);
  } finally {
    const current = await storedThread("replay");
    for (const requestId of ["active", ...current.queuedTurns.map((item) => item.clientRequestId)]) {
      const pending = await waitFor(() => storedThread("replay"), (thread) =>
        thread.liveRun?.status === "running" && thread.liveRun.clientRequestId === requestId);
      complete(nativeTurns.find((turn) => turn.id === pending.liveRun.turnId));
      await waitFor(() => storedThread("replay"), (thread) =>
        thread.liveRun?.turnId !== pending.liveRun.turnId || thread.liveRun.status === "completed");
    }
    await waitFor(() => storedThread("replay"), (thread) => thread.liveRun?.status === "completed");
  }
});

test("background recovery preserves edits committed while native read is pending", async () => {
  const gate = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
  readGates.set("session-refresh", gate);
  const turn = { id: "recover-target", threadId: "session-refresh" };
  complete(turn);
  nativeTurns.push(turn);
  try {
    const result = await request("refresh");
    assert.equal(result.data.refreshing, false);
    gate.check = request("refresh/recover", "POST", {check:true});
    await Promise.race([
      gate.entered.promise,
      delay(2500, undefined, { ref: false }).then(() => assert.fail("Native read was not requested")),
    ]);
    assert.equal((await request("refresh", "PATCH", { title: "edited during recovery", pinned: true, archived: true })).status, 200);
  } finally {
    gate.release.resolve();
    readGates.delete("session-refresh");
  }
  assert.equal((await gate.check).status, 200);
  const saved = await waitFor(() => storedThread("refresh"), (thread) => thread.liveRun.status === "completed");
  assert.equal(saved.title, "edited during recovery");
  assert.equal(saved.pinned, true);
  assert.equal(saved.archived, true);
});

test("stop waits for native termination before allowing the queue to start", async () => {
  const sessionId = "session-stop";
  const gate = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
  readGates.set(sessionId, gate);
  try {
    assert.equal((await send("stop", "hold", "blocked")).status, 202);
    await Promise.race([
      gate.entered.promise,
      delay(2500, undefined, { ref: false }).then(() => assert.fail("Native read was not requested")),
    ]);
    assert.equal((await send("stop", "after-hold", "queued")).status, 202);
    const stopped = await request("stop/stop?protocol=2", "POST");
    assert.equal(stopped.data.stopped, false);
    assert.equal(stopped.data.cancelAccepted, true);
    const attempts = nativeTurns.filter(t => t.threadId === sessionId);
    assert.equal(attempts.length, 1);
    attempts[0].status = "interrupted";
    gate.release.resolve();
    const next = await waitFor(() => storedThread("stop"), thread =>
      thread.liveRun?.clientRequestId === "after-hold" && thread.liveRun.status === "running");
    complete(nativeTurns.find(turn => turn.id === next.liveRun.turnId));
  } finally {
    readGates.delete(sessionId);
    gate.release.resolve();
  }
  await waitFor(() => storedThread("stop"), thread => thread.liveRun?.status === "completed");
});

test("terminal creation, output, input and deletion require gateway authorization", async () => {
  const endpoints = [
    ["POST", "/api/terminal"],
    ["GET", "/api/terminal/missing/stream"],
    ["POST", "/api/terminal/missing/input"],
    ["DELETE", "/api/terminal/missing"],
  ];
  const headers = { Authorization: "Bearer test-token", "Content-Type": "application/json" };
  for (const [method, path] of endpoints) {
    assert.equal((await fetch(apiUrl + path, { method })).status, 401);
    assert.equal((await fetch(apiUrl + path, { method, headers: { Authorization: "Bearer wrong" } })).status, 401);
  }
  const created = await fetch(apiUrl + "/api/terminal", {
    method: "POST", headers, body: JSON.stringify({ cwd: root, cols: 87.6, rows: 19.2 }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  try {
    const response = await fetch(apiUrl + `/api/terminal/${id}/input`, {
      method: "POST", headers, body: JSON.stringify({ data: "stty size\nexit\n" }),
    });
    assert.equal(response.status, 200);
    const stream = await fetch(apiUrl + `/api/terminal/${id}/stream`, {
      headers, signal: AbortSignal.timeout(3000),
    });
    assert.match(await stream.text(), /19 87/);
  } finally {
    assert.equal((await fetch(apiUrl + `/api/terminal/${id}`, { method: "DELETE", headers })).status, 200);
  }
});

test("worktree endpoints reject unmanaged repositories and symlink aliases", async () => {
  const { mkdir, symlink } = await import("node:fs/promises");
  const managed = join(root, "worktrees");
  const alias = join(managed, "escape");
  await mkdir(managed);
  await symlink(tmpdir(), alias);
  for (const cwd of [tmpdir(), alias]) {
    for (const method of ["GET", "POST", "DELETE"]) {
      const options = method === "GET" ? {} : {
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cwd }),
      };
      const response = await fetch(apiUrl + "/api/worktrees?cwd=" + encodeURIComponent(cwd), { method, ...options });
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /managed worktree path/);
    }
  }
});

test("Git diff rejects absolute and traversal paths", async () => {
  for (const filePath of ["/etc/passwd", "../outside"]) {
    const url = apiUrl + "/api/git/diff?filePath=" + encodeURIComponent(filePath);
    const response = await fetch(url);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /relative to the workspace/);
  }
});

test("thread listing supports bounded opt-in pages and retains unpaginated responses", async () => {
  const url = apiUrl + "/api/threads";
  const full = await fetch(url).then(res => res.json());
  const page = await fetch(url + "?limit=2&offset=1").then(res => res.json());
  assert.ok(full.threads.length > 2);
  assert.deepEqual(page.threads.map(thread => thread.id), full.threads.slice(1, 3).map(thread => thread.id));
  assert.equal((await fetch(url + "?limit=201")).status, 400);
});

test("summary view returns lightweight thread metadata without full turn bodies, and static assets set immutable cache for versioned URLs", async () => {
  const bootFull = await fetch(apiUrl + "/api/bootstrap").then(res => res.json());
  const bootSummary = await fetch(apiUrl + "/api/bootstrap?view=summary").then(res => res.json());
  assert.equal(bootSummary.threads.length, bootFull.threads.length);
  const withTurns = bootFull.threads.find(t => Array.isArray(t.turns) && t.turns.length > 0);
  assert.ok(withTurns, "expected at least one thread with turns in test store");
  const summaryItem = bootSummary.threads.find(t => t.id === withTurns.id);
  assert.equal(summaryItem.turnsLoaded, false);
  assert.deepEqual(summaryItem.turns, []);
  assert.equal(summaryItem.turnCount, withTurns.turns.length);
  assert.ok(summaryItem.lastTurnAt);

  const listSummary = await fetch(apiUrl + "/api/threads?view=summary&limit=2").then(res => res.json());
  assert.equal(listSummary.threads.length, 2);
  assert.equal(listSummary.threads[0].turnsLoaded, false);
  assert.deepEqual(listSummary.threads[0].turns, []);

  const htmlRes = await fetch(apiUrl + "/");
  assert.match(htmlRes.headers.get("cache-control") || "", /no-store/);
  const versionedJsRes = await fetch(apiUrl + "/app.js?v=v2.8.20");
  assert.match(versionedJsRes.headers.get("cache-control") || "", /immutable/);
});

test("reconcileProviderModelDetails preserves AGY efforts when upstream returns an empty-effort snapshot", () => {
  const initial = client.reconcileProviderModelDetails("agy", [
    {
      id: "gemini-4-neon",
      displayName: "Gemini 4 Neon",
      isDefault: true,
      efforts: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
        { value: "xhigh", label: "Extra" },
      ],
      defaultEffort: "high",
    },
  ]);
  assert.equal(initial[0].efforts.length, 4);

  // Simulate upstream draftSettings() reading a session whose model lacks thought_level
  const polluted = client.reconcileProviderModelDetails("agy", [
    {
      id: "gemini-4-neon",
      displayName: "Gemini 4 Neon",
      isDefault: true,
      efforts: [],
      defaultEffort: null,
    },
    {
      id: "gemini-4-carbon",
      displayName: "Gemini 4 Carbon",
      isDefault: false,
      efforts: [],
      defaultEffort: null,
    },
  ]);
  assert.deepEqual(polluted[0].efforts.map((e) => e.value), ["low", "medium", "high", "xhigh"]);
  assert.equal(polluted[0].defaultEffort, "high");
  assert.deepEqual(polluted[1].efforts.map((e) => e.value), ["low", "medium", "high", "xhigh"]);
});

test("release listing and rollback API validate release IDs and write rollback request", async () => {
  const { mkdir, symlink } = await import("node:fs/promises");
  const relRoot = join(root, "releases-test");
  const curLink = join(root, "current-test");
  const r1 = join(relRoot, "release-20261128-090000-aaa");
  const r2 = join(relRoot, "release-20261128-100000-bbb");
  await mkdir(r1, { recursive: true });
  await mkdir(r2, { recursive: true });
  await writeFile(join(r1, "package.json"), JSON.stringify({ version: "2.8.40" }));
  await writeFile(join(r1, "server.mjs"), "// old");
  await writeFile(join(r1, "RELEASE_META.json"), JSON.stringify({ releasedAt: "2026-11-28T09:00:00+08:00", gitSha: "aaa" }));
  await writeFile(join(r2, "package.json"), JSON.stringify({ version: "2.8.41" }));
  await writeFile(join(r2, "server.mjs"), "// current");
  await writeFile(join(r2, "RELEASE_META.json"), JSON.stringify({ releasedAt: "2026-11-28T10:00:00+08:00", gitSha: "bbb" }));
  await symlink(r2, curLink);

  const queue = join(root, "rollback-queue");
  await mkdir(queue);
  process.env.ROLLBACK_REQUEST_DIR = queue;
  process.env.RELEASE_ROOT = relRoot;
  process.env.CURRENT_LINK = curLink;
  try {
    const listRes = await fetch(apiUrl + "/api/releases");
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.currentReleaseId, "release-20261128-100000-bbb");
    assert.equal(listData.releases.length, 2);
    assert.equal(listData.releases[0].isCurrent, true);
    assert.equal(listData.releases[1].version, "v2.8.40");

    // Reject path traversal
    const badRes = await fetch(apiUrl + "/api/releases/rollback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ releaseId: "../etc" }),
    });
    assert.equal(badRes.status, 400);

    // Reject rolling back to current release
    const sameRes = await fetch(apiUrl + "/api/releases/rollback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ releaseId: "release-20261128-100000-bbb" }),
    });
    assert.equal(sameRes.status, 409);

    // Accept valid older release and write trigger file
    const okRes = await fetch(apiUrl + "/api/releases/rollback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ releaseId: "release-20261128-090000-aaa" }),
    });
    assert.equal(okRes.status, 202);
    const duplicate = await fetch(apiUrl + "/api/releases/rollback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ releaseId: "release-20261128-090000-aaa" }),
    });
    assert.equal(duplicate.status, 409);
    const trigger = JSON.parse(await readFile(join(queue, ".rollback-request.json"), "utf8"));
    assert.equal(trigger.releaseId, "release-20261128-090000-aaa");
    assert.equal(trigger.targetVersion, "v2.8.40");

    // Standalone emergency rollback page works with zero main-bundle dependencies
    const pageRes = await fetch(apiUrl + "/rollback");
    assert.equal(pageRes.status, 200);
    assert.match(pageRes.headers.get("cache-control") || "", /no-store/);
    assert.match(await pageRes.text(), /应急版本回退/);
  } finally {
    delete process.env.ROLLBACK_REQUEST_DIR;
    delete process.env.RELEASE_ROOT;
    delete process.env.CURRENT_LINK;
  }
});

test("WebUI model catalogs isolate AGY cooldown and recover by read-only refresh", async () => {
  const now = Date.now;
  const time = now();
  try {
    Date.now = () => time + 61_000;
    agyRetryAt = Date.now() + 10_000;
    const catalog = async () => {
      const response = await fetch(apiUrl + "/api/model-catalogs");
      assert.equal(response.status, 200);
      return Object.fromEntries((await response.json()).providers.map(p => [p.id, p]));
    };
    const cooling = await catalog();
    assert.deepEqual(cooling.codex.models, ["test-model"]);
    assert.deepEqual(cooling.claude.models, ["test-model"]);
    assert.deepEqual(cooling.agy.models, []);
    assert.equal(cooling.agy.badge, "上游限流冷却");
    assert.equal(cooling.agy.retryAt, agyRetryAt);
    const existing = await fetch(apiUrl + "/api/threads/queue");
    assert.equal(existing.status, 200);
    const state = { providers: Object.values(cooling) };
    let hidden = true;
    let reads = 0;
    let renders = 0;
    const refresh = createModelCatalogRefresh({
      state,
      isHidden: () => hidden,
      readCatalogs: async () => {
        reads++;
        return { providers: Object.values(await catalog()) };
      },
      render: () => { renders++; },
    });

    await refresh();
    assert.equal(reads, 0);
    hidden = false;
    await refresh();
    assert.equal(renders, 0);

    agyRetryAt = null;
    const beforeReset = Date.now() + 2_001;
    Date.now = () => beforeReset;
    assert.ok(Date.now() < cooling.agy.retryAt);
    await Promise.all([refresh(), refresh()]);
    assert.deepEqual(state.providers.find(p => p.id === "agy").models, ["test-model"]);
    assert.equal(renders, 1);
    assert.equal(reads, 2);
    await refresh();
    assert.equal(reads, 2);
  } finally {
    Date.now = now;
    agyRetryAt = null;
  }
});

test("applyRun: two runs in one conversation both post their step-1 output", async () => {
  const { applyRun } = await import("../integrations/hermes-client.mjs");
  const thread = { turns: [], workflow: { runId: "run-a" } };
  const run = (id, out) => ({ id, status: "completed", summary: "ok", steps: [{ id: "step-1", order: 1, label: "x", status: "completed", output: out }], events: [] });
  applyRun(thread, run("run-a", "第一轮产出"));
  thread.workflow = { runId: "run-b", runIds: ["run-a"] };
  applyRun(thread, run("run-b", "第二轮产出"));
  const bodies = thread.turns.filter((t) => t.role === "assistant").map((t) => t.content);
  assert.equal(bodies.length, 2);
  assert.match(bodies[1], /第二轮产出/);
});

test("AGY only recognizes a standalone inline quota warning", () => {
  assert.equal(
    client.detectAgyInlineQuotaError("原因分析：\n> ⚠ Individual quota reached. Resets in 1h29m12s.\n这是由于 acc_2 额度用尽。"),
    "",
  );
});

test("AGY retains the native turn and does not replay a completed quota warning", async () => {
  const storePath = join(root, "store.json");
  const store = JSON.parse(await readFile(storePath, "utf8"));
  store.threads.push({
    id: "agy-inline-quota-topic",
    title: "AGY 假完成限额切号测试",
    activeProvider: "agy",
    activeModel: "test-model",
    activeEffort: null,
    nativeSessions: { agy: "session-inline-quota-acc2" },
    providerThreads: { agy: "session-inline-quota-acc2" },
    turns: [
      { id: "t-iq-u", role: "user", provider: "agy", content: "继续执行方案", createdAt: new Date().toISOString() },
      { id: "t-iq-a", role: "assistant", provider: "agy", content: "已完成基线采集", createdAt: new Date().toISOString() },
    ],
    queuedTurns: [],
    liveRun: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await writeFile(storePath, JSON.stringify(store, null, 2));

  const sessionsBefore = createdSessions;
  const turnsBefore = nativeTurns.length;
  const res = await fetch(`${apiUrl}/api/threads/agy-inline-quota-topic/turns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: "请继续下一步", provider: "agy", model: "test-model" }),
  });
  assert.equal(res.status, 202);

  let thread;
  for (let i = 0; i < 40; i++) {
    const getRes = await fetch(`${apiUrl}/api/threads/agy-inline-quota-topic`);
    thread = (await getRes.json()).thread;
    if (thread.liveRun?.status === "failed") break;
    await delay(50);
  }
  assert.equal(thread.liveRun?.status, "failed");
  assert.match(thread.liveRun.error, /Individual quota reached/);
  assert.equal(thread.nativeSessions?.agy, "session-inline-quota-acc2");
  assert.equal(createdSessions, sessionsBefore);
  assert.equal(nativeTurns.length, turnsBefore + 1);
  assert.ok(!thread.turns.some(t => t.role === "system" && /自动切换/.test(t.content)));
});

test("AGY retains the native session when its account rejects a new turn", async () => {
  const storePath = join(root, "store.json");
  const store = JSON.parse(await readFile(storePath, "utf8"));
  store.threads.push({
    id: "agy-failover-topic",
    title: "AGY 续跑测试",
    activeProvider: "agy",
    activeModel: "test-model",
    activeEffort: null,
    nativeSessions: { agy: "session-failover-acc1" },
    providerThreads: { agy: "session-failover-acc1" },
    turns: [
      { id: "t-old-u", role: "user", provider: "agy", content: "先分析日志", createdAt: new Date().toISOString() },
      { id: "t-old-a", role: "assistant", provider: "agy", content: "已完成日志分析", createdAt: new Date().toISOString() },
    ],
    queuedTurns: [],
    liveRun: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await writeFile(storePath, JSON.stringify(store, null, 2));

  const sessionsBefore = createdSessions;
  const turnsBefore = nativeTurns.length;
  const res = await fetch(`${apiUrl}/api/threads/agy-failover-topic/turns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: "继续修复问题", provider: "agy", model: "test-model" }),
  });
  assert.equal(res.status, 202);

  let thread;
  for (let i = 0; i < 40; i++) {
    const getRes = await fetch(`${apiUrl}/api/threads/agy-failover-topic`);
    thread = (await getRes.json()).thread;
    if (thread.liveRun?.status === "failed") break;
    await delay(50);
  }
  assert.equal(thread.liveRun?.status, "failed");
  assert.match(thread.liveRun.error, /quota exceeded on acc_1/);
  assert.equal(thread.nativeSessions?.agy, "session-failover-acc1");
  assert.equal(createdSessions, sessionsBefore);
  assert.equal(nativeTurns.length, turnsBefore + 0);
  assert.ok(!thread.turns.some(t => t.role === "system" && /自动切换/.test(t.content)));
});

test("syncAsyncFollowups imports completed out-of-turn async AGY messages once", async () => {
  nativeTurns.push({
    id: "async-followup-1",
    threadId: "session-async-test",
    status: "completed",
    items: [{ type: "agentMessage", status: "completed", text: "后台发布已完成，版本 2.9.8" }],
  });
  nativeTurns.push({
    id: "async-followup-streaming",
    threadId: "session-async-test",
    status: "completed",
    items: [{ type: "agentMessage", status: "inProgress", text: "还在流式输出中..." }],
  });
  const thread = {
    id: "async-thread",
    activeProvider: "agy",
    activeModel: "test-model",
    activeEffort: null,
    nativeSessions: { agy: "session-async-test" },
    liveRun: { status: "completed" },
    turns: [],
  };
  const first = await client.syncAsyncFollowups(thread);
  assert.equal(first.length, 1);
  assert.equal(first[0].id, "async-followup-1");
  assert.match(first[0].content, /后台发布已完成/);
  const second = await client.syncAsyncFollowups(thread);
  assert.equal(second.length, 0);
});

test("stalled execution preserves partial items without fabricating completion", async () => {
  assert.notEqual(
    client.itemsProgressFingerprint([{ id: "a", status: "inProgress", text: "hi" }]),
    client.itemsProgressFingerprint([{ id: "a", status: "inProgress", text: "hello" }])
  );
  const thread = {
    id: "stall-thread",
    activeProvider: "agy",
    activeModel: "test-model",
    activeEffort: null,
    nativeSessions: { agy: "session-stall-test" },
    liveRun: { status: "starting", provider: "agy", items: [] },
    turns: [],
  };
  let persisted = 0;
  // Seed a turn that stays inProgress forever with a partial agentMessage
  const origLength = nativeTurns.length;
  await client.executeTurn(
    thread,
    "trigger stall",
    "agy",
    "test-model",
    null,
    () => {
      persisted += 1;
      const t = nativeTurns.find((x) => x.id === thread.liveRun.turnId);
      if (t && (!t.items || t.items.length === 0)) {
        t.items = [{ id: "msg-1", type: "agentMessage", status: "inProgress", text: "代码已改好，正在等待发布。" }];
      }
    },
    { pollIntervalMs: 50, stallTimeoutMs: 150 }
  );
  assert.ok(persisted >= 2);
  assert.equal(thread.liveRun.status, "unknown");
  assert.match(thread.liveRun.error, /无新进展/);
  assert.ok(thread.liveRun.lastProgressAt);
  assert.equal(thread.turns.length, 0);
  assert.match(thread.liveRun.items[0].text, /代码已改好，正在等待发布/);
  assert.ok(nativeTurns.length > origLength);
});

test("steering a queued turn twice sends one RPC and returns its saved receipt", async () => {
  const id = "guide";
  await send(id, "current", "active");
  const active = await waitFor(() => storedThread(id), t => t.liveRun?.status === "running");
  const add = async text => {
    const q = (await request(id + "/turns", "POST", {clientRequestId:text,content:text,autoAssist:true})).data.thread.queuedTurns.at(-1);
    return id + "/queue/" + q.id + "/steer";
  };
  try {
    const url = await add("guide");
    assert.equal((await request(url + "?expectedTurnId=obsolete", "POST")).status, 409);
    assert.equal(steerCalls.filter(c => c.threadId === "session-guide").length, 0);
    const results = await Promise.all([request(url, "POST"), request(url, "POST")]);
    assert.ok(results.every(r => r.data.steered || r.data.pending), JSON.stringify(results.map(r => r.status)));
    assert.equal((await request(url, "POST")).data.steered, true);
    assert.equal(steerCalls.filter(c => c.threadId === "session-guide").length, 1);
    assert.equal((await storedThread(id)).turns.filter(t => t.steered).length, 1);
    const replay = await request(id + "/turns", "POST", {clientRequestId:"guide",content:"guide",autoAssist:true});
    assert.equal(replay.data.replayed, true);
    assert.equal((await send(id,"guide","guide")).status,409);
    const rejected = await add("rejected");
    const reply = await request(rejected, "POST");
    assert.equal(reply.data.prioritized, true);
    assert.equal(reply.data.thread.queuedTurns[0].content, "rejected");
    await request(rejected.replace("/steer",""), "DELETE");
    const lost = await add("lost");
    assert.equal((await request(lost, "POST")).data.uncertain, true);
    assert.equal((await request(lost, "POST")).data.uncertain, true);
    assert.equal(steerCalls.filter(c => c.input[0].text === "lost").length, 1);
    complete(nativeTurns.find(t => t.id === active.liveRun.turnId));
    await waitFor(() => storedThread(id), t => t.liveRun.status === "completed");
    assert.equal((await storedThread(id)).queuedTurns[0].steerUncertain, true);
    assert.equal(nativeTurns.filter(t => t.threadId === "session-guide").length, 1);
    const edited = await request(lost.replace("/steer", "/edit"), "POST");
    assert.equal(edited.data.item.content, "lost");
    assert.equal((await storedThread(id)).queuedTurns.length, 0);
  } finally {
    complete(nativeTurns.find(t => t.id === active.liveRun.turnId));
  }
});

for (const id of ["follow", "follow-claude"]) {
  test(id + ": prioritize locally, run each follow-up exactly once and keep its reply", async () => {
    const runs = () => nativeTurns.filter(t => t.threadId === "session-" + id);
    await send(id, "current", "active");
    await waitFor(() => storedThread(id), t => t.liveRun?.status === "running");
    try {
      await send(id, "first", "first");
      const q = (await send(id, "second", "second")).data.thread.queuedTurns[1];
      const url = id + "/queue/" + q.id + "/steer";
      for (let i = 0; i < 2; i++) {
        const {data} = await request(url, "POST");
        assert.equal(data.prioritized, true);
        assert.deepEqual(data.thread.queuedTurns.map(t => t.content), ["second", "first"]);
      }
      assert.equal(steerCalls.filter(c => c.threadId === "session-" + id).length, 0);
      complete(runs()[0]);
      for (const [index, text] of [[1, "second"], [2, "first"]]) {
        const turn = await waitFor(() => runs()[index], Boolean);
        assert.ok(turn.input.endsWith(text));
        complete(turn);
      }
      const final = await waitFor(() => storedThread(id), t => t.liveRun.status === "completed" && !t.queuedTurns.length);
      assert.equal(runs().length, 3);
      assert.deepEqual(final.turns.filter(t => t.role === "assistant").map(t => t.id), runs().map(t => t.id));
    } finally {
      for (const turn of runs()) complete(turn);
    }
  });
}

test("Claude slot wait survives the stall window, then a silent running turn times out", async () => {
  const thread = makeThread("slot", {activeProvider:"claude", nativeSessions:{claude:"session-slot"},
    liveRun:{status:"starting",provider:"claude",items:[]}});
  let release, acquiredAt;
  const seen = [];
  const started = Date.now();
  await client.executeTurn(thread,"work","claude","test-model",null,()=>{
    const turn = nativeTurns.find(t=>t.id===thread.liveRun.turnId);
    if (!turn) return;
    if (!turn.items.length) {
      const item = {type:"dynamicToolCall",tool:"AcquireExecutionSlot",nativeToolCallId:"runner-slot:job-0123456789ab",status:"inProgress"};
      turn.items.push(item);
      release = setTimeout(()=>{ acquiredAt=Date.now(); item.status="completed"; },400);
    }
    seen.push(!!thread.liveRun.waitingForSlot);
  },{pollIntervalMs:50,stallTimeoutMs:150});
  clearTimeout(release);
  assert.ok(seen.includes(true));
  assert.ok(acquiredAt >= started + 350);
  assert.ok(Date.now() - acquiredAt >= 145);
  assert.equal(seen.at(-1),false);
  assert.equal(thread.liveRun.status,"unknown");
});

test("a slot deadline cannot become a successful Claude reply", async () => {
  const item = {type:"dynamicToolCall",tool:"AcquireExecutionSlot",nativeToolCallId:"runner-slot:job-123456789abc",
    status:"failed",aggregatedOutput:"queue_timeout"};
  nativeTurns.push({id:"expired",threadId:"session-expired",status:"completed",items:[item]});
  const t = {turns:[],liveRun:{provider:"claude",threadId:"session-expired",turnId:"expired",status:"running"}};
  await client.recoverTurn(t);
  assert.equal(t.liveRun.status,"failed");
  assert.match(t.liveRun.error,/排队超时/);
  assert.equal(t.turns.length,0);
});
