import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createServer as httpServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

async function listen(server, t) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

test("fanout requires independent Git trees and native cwd readback before accepting work", async t => {
  const root = fs.mkdtempSync(join(tmpdir(), "zmy-fanout-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const sessions = new Map(), turns = [];
  let mode = "ok";
  const upstream = await listen(httpServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { method = "", params } = JSON.parse(body || "{}");
    let result = {};
    if (method.endsWith("model/list")) result.data = [{ id: "sample", isDefault: true }];
    if (method.endsWith("thread/start")) {
      const id = "s" + sessions.size;
      sessions.set(id, params.cwd);
      result.thread = { id, cwd: params.cwd };
    }
    if (method.endsWith("thread/read")) {
      const id = params.threadId;
      const cwd = sessions.get(id);
      if (mode === "dirty" && params.executor === "codex") fs.writeFileSync(join(cwd, "keep"), "mine");
      result.thread = { id, cwd: mode !== "ok" && params.executor === "codex" ? repo : cwd,
        turns: turns.filter(t => t.threadId === id) };
    }
    if (method.endsWith("turn/start")) {
      const { threadId, cwd } = params;
      fs.writeFileSync(join(cwd, "probe"), threadId);
      result.turn = { id: "t" + turns.length, threadId, cwd, status: "completed", items: [{ type: "agentMessage", text: "ok" }] };
      turns.push(result.turn);
    }
    res.end(JSON.stringify({ type: "rpc/result", result }));
  }), t);
  Object.assign(process.env, {
    DATA_DIR: root, DEFAULT_WORKSPACE_PATH: repo, WORKTREES_ROOT: join(root, "worktrees"),
    WORKBENCH_URL: upstream, WORKBENCH_ACCESS_TOKEN: "test", HERMES_API_URL: upstream,
    FEISHU_NOTIFY_WEBHOOK: "", FEISHU_BOT_WEBHOOK: "", TURN_POLL_INTERVAL_MS: "50",
  });
  const { createServer } = await import("../server.mjs");
  const url = await listen(createServer(), t);
  const post = async (path, data) => {
    const res = await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    return { status: res.status, ...await res.json() };
  };
  const compare = (extra = {}) => post("/api/threads/fanout", { prompt: "test", ...extra });
  const summary = async () => (await (await fetch(url + "/api/threads?view=summary")).json()).threads;

  assert.equal((await compare()).status, 409);
  git("init", "-q");
  assert.equal((await compare()).status, 409);
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "seed");
  assert.equal((await compare({ createWorktrees: false })).status, 409);
  assert.equal((await compare({ targets: [{ provider: "codex" }, { provider: "invalid" }] })).status, 400);
  assert.equal(sessions.size, 0);
  mode = "wrong";
  const failed = await compare();
  assert.equal(failed.status, 409);
  assert.match(failed.failedTargetId, /-2-codex$/);
  assert.deepEqual(failed.retained, []);
  assert.equal(git("worktree", "list").split("\n").length, 1);
  assert.equal(git("branch", "--list", "compare/*"), "");
  mode = "dirty";
  const dirty = await compare();
  assert.equal(dirty.retained.length, 1);
  assert.equal(fs.readFileSync(join([...sessions.values()].at(-1), "keep"), "utf8"), "mine");
  assert.deepEqual(await summary(), []);
  assert.equal(turns.length, 0);

  mode = "ok";
  const { threads, status, worktreesCreated } = await compare({ targets: [{ provider: "codex" }, { provider: "codex" }] });
  assert.equal(status, 201);
  assert.equal(worktreesCreated, true);
  assert.equal(new Set(threads.map(th => th.worktreePath)).size, 2);
  const restored = await summary();
  assert.equal(restored.length, 2);
  for (const th of restored) {
    assert.equal(th.compareBase, git("rev-parse", "HEAD"));
    assert.equal(th.compareGroupId, threads[0].compareGroupId);
    assert.ok(th.compareCwdVerifiedAt);
    assert.equal(th.worktreePath, threads.find(t => t.id === th.id).worktreePath);
  }
  const send = (thread, provider = "codex") => post("/api/threads/" + thread.id + "/turns", { content: "probe", provider });
  assert.equal((await send(threads[0], "claude")).status, 409);
  assert.deepEqual((await Promise.all(threads.map(th => send(th)))).map(r => r.status), [202, 202]);
  for (let i = 0; turns.length < 2 && i < 100; i++) await delay(20);
  assert.equal(turns.length, 2);
  for (const th of threads) assert.equal(fs.readFileSync(join(th.worktreePath, "probe"), "utf8"), th.nativeSessions.codex);
  assert.equal(fs.existsSync(join(repo, "probe")), false);
  const pair = await compare();
  assert.equal(pair.status, 201);
  mode = "wrong";
  assert.equal((await send(pair.threads[1])).status, 202);
  let target;
  for (let i = 0; i < 100; i++) {
    target = (await summary()).find(th => th.id === pair.threads[1].id);
    if (target.liveRun?.status === "failed") break;
    await delay(20);
  }
  assert.equal(target.liveRun.status, "failed");
  assert.equal(turns.length, 2);
});

test("a second branch collision preserves the pre-existing branch and starts no native session", async t => {
  const root = fs.mkdtempSync(join(tmpdir(), "zmy-partial-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "seed");
  git("branch", "compare/second");
  const { prepareComparison } = await import("../backend/comparison.mjs");
  const targets = ["first", "second"].map(compareTargetId => ({ compareTargetId, compareRole: "codex" }));
  let calls = 0;
  const failure = await prepareComparison(repo, join(root, "trees"), targets, async () => { calls++; });
  assert.equal(failure.failedTargetId, "second");
  assert.deepEqual(failure.retained, []);
  assert.equal(calls, 0);
  assert.equal(git("worktree", "list").split("\n").length, 1);
  assert.equal(git("branch", "--list", "compare/*"), "compare/second");
});
