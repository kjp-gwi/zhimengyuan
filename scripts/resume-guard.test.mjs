import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import { recoveryKey, recoveryText, acceptsRecovery, canRefillRecovery } from "../public/js/recovery.js";

const run = { provider: "codex", status: "failed", clientRequestId: "r", threadId: "old", turnId: "turn" };
const thread = {
  id: "a", updatedAt: "2026-01-01T00:00:00Z", liveRun: run,
  turns: [{ role: "user", clientRequestId: "r", content: "sample" }],
  nativeSessions: { codex: "old", claude: "keep" }, providerThreads: { codex: "old" },
};

test("refill belongs to the failed request and late unlocks cannot replace another run", () => {
  const expected = recoveryKey(thread);
  const result = { ...thread, liveRun: null, updatedAt: "2026-01-01T01:00:00Z" };
  assert.equal(recoveryText(thread), "sample");
  assert.equal(recoveryText({ ...thread, liveRun: { ...run, clientRequestId: "new" } }), "");
  assert.equal(acceptsRecovery(thread, result, expected), true);
  assert.equal(acceptsRecovery(result, result, expected), true);
  for (const current of [{ ...thread, id: "b" }, { ...result, updatedAt: "later" },
    { ...thread, liveRun: { ...run, turnId: "new" } },
    { ...thread, liveRun: { ...run, status: "running" } }]) {
    assert.equal(acceptsRecovery(current, result, expected), false);
  }
});

test("draft edits, switches and existing input prevent delayed refill", () => {
  const before = { threadId: "a", revision: 1, input: {}, empty: true };
  assert.equal(canRefillRecovery(before, { ...before }), true);
  for (const change of [{ threadId: "b" }, { empty: false }, { revision: 2 }, { input: {} }]) {
    assert.equal(canRefillRecovery(before, { ...before, ...change }), false);
    assert.equal(canRefillRecovery({ ...before, ...change }, before), false);
  }
});

test("HTTP resume requires the observed terminal run and leaves conflicts untouched", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resume-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.DATA_DIR = dir;
  let answer = { id: "old", turns: [{ id: "turn", status: "inProgress" }] };
  const executor = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { method, params } = JSON.parse(raw);
    assert.equal(method, "thread/read");
    assert.equal(params.threadId, "old");
    if (!answer) return res.destroy();
    res.end(JSON.stringify({type:"rpc/result", result:{thread:answer}}));
  });
  await new Promise(resolve => executor.listen(0, "127.0.0.1", resolve));
  t.after(() => executor.close());
  process.env.WORKBENCH_URL = "http://127.0.0.1:" + executor.address().port;
  process.env.WORKBENCH_ACCESS_TOKEN = "fixture";
  const file = path.join(dir, "store.json");
  const variants = [
    thread, ...["unknown", "running", "starting", "completed", "paused", "interrupted"]
      .map(status => ({ ...thread, liveRun: { ...run, status, threadId: "old" } })),
    { ...thread, liveRun: { status: "failed" } },
    { ...thread, liveRun: { ...run, deliveryCheck: true } },
    { ...thread, queuedTurns: [{ id: "q" }] },
    { ...thread, liveRun:{ provider:"codex", clientRequestId:"r", status:"failed", startRejected:true } },
  ].map((value, i) => ({ ...value, id: String(i) }));
  fs.writeFileSync(file, JSON.stringify({ threads: variants, workspaces: [] }));
  const { createServer } = await import("../server.mjs");
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const post = (item, expectedRun) => fetch(
    `http://127.0.0.1:${server.address().port}/api/threads/${item.id}/resume`,
    { method: "POST", body: expectedRun === undefined ? undefined : JSON.stringify({ expectedRun }) });
  const first = variants[0];
  const before = fs.readFileSync(file, "utf8");
  for (const item of variants) {
    assert.equal((await post(item)).status, 409);
    assert.equal((await post(item, recoveryKey({ ...item, liveRun: { ...run, turnId: "other" } }))).status, 409);
    if (!["failed", "interrupted"].includes(item.liveRun.status) || item.queuedTurns || item.liveRun.deliveryCheck || (!item.liveRun.turnId && !item.liveRun.startRejected)) {
      assert.equal(recoveryKey(item), null);
      const stale = recoveryKey({ ...item, queuedTurns: [], liveRun: run });
      assert.equal((await post(item, stale)).status, 409);
    }
    if (item.liveRun.status === "interrupted")
      assert.equal((await post(item, recoveryKey({ ...item, liveRun: run }))).status, 409);
  }
  const interrupted = variants[6], key = recoveryKey(interrupted);
  assert(key);
  for (answer of [answer, null, {id:"other",turns:[{id:"turn",status:"interrupted"}]},
    {id:"old",turns:[{id:"turn",status:"interrupted"},{id:"next",status:"inProgress"}]},
    {id:"old",turns:[{id:"turn",status:"completed"}]}]) {
    assert.equal((await post(interrupted,key)).status,409);
    assert.equal((await post(first,recoveryKey(first))).status,409,"a local failure cannot detach an unconfirmed executor turn");
  }
  answer = {id:"old",turns:[{id:"turn",status:"interrupted"}]};
  assert.equal(fs.readFileSync(file, "utf8"), before);
  for (const item of [first, variants[6], variants.at(-1)]) {
    answer = {id:"old",turns:[{id:"turn",status:item.liveRun.status}]};
    const replies = await Promise.all([post(item, recoveryKey(item)), post(item, recoveryKey(item))]);
    assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
    const saved = JSON.parse(fs.readFileSync(file, "utf8")).threads.find(x => x.id === item.id);
    assert.equal(saved.liveRun, null);
    assert.deepEqual(saved.nativeSessions, { claude: "keep" });
    assert.deepEqual(saved.providerThreads, {});
  }
});


test("unknown workflow ownership or an unbound interruption cannot release a session", () => {
  for (const change of [
    {workflow:{status:"running"}}, {workflow:{runId:"w",status:"interrupted"}},
    {liveRun:{...run,hermesRunId:"x"}}, {liveRun:{...run,status:"interrupted",threadId:null}},
    {liveRun:{...run,threadId:null}}, {liveRun:{status:"failed",clientRequestId:"r"}},
    {liveRun:{...run,hermesRunId:"x"},workflow:{runId:"y",status:"failed"}},
  ]) assert.equal(recoveryKey({...thread,...change}), null);
});
