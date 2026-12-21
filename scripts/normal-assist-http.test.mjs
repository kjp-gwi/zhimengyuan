import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { initialize } from "../lib/sqlite-store.mjs";

const task = {
  clientRequestId: "assist-request", provider: "claude", model: "claude-haiku-5-5", autoAssist: true,
  content: "先分析需求，再设计方案并编写代码，最后审查和测试",
};
const replies = {
  "helper-1": JSON.stringify({roles:["coding", "review"]}),
  "helper-2": "编码建议：使用 mapById 校验重复键",
  "helper-3": "审查建议：补齐 missingId 的边界测试",
  original: "主模型已汇总两份建议",
};

async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await sleep(40);
  }
  assert.fail("Waiting for " + predicate);
}

async function fixture(t,{beforeDispatch=false,direct=false}={}) {
  const dir = mkdtempSync(join(tmpdir(), "normal-assist-"));
  const file = join(dir, "store.sqlite");
  const now = new Date().toISOString();
  initialize(file, {
    workspaces: [{id:"w", name:"isolated", path:dir}],
    threads: [{id:"chat", title:"test", workspaceId:"w", createdAt:now, updatedAt:now,
      activeProvider:"claude", activeModel:"claude-haiku-5-5", nativeSessions:{claude:"original"}, turns:[], queuedTurns:[],
      ...(beforeDispatch ? {liveRun:{attemptId:"catalog",clientRequestId:"r",provider:"claude",acceptedAt:now,status:"starting",stages:[]}} : {})}],
  });
  writeFileSync(file + ".active", "0".repeat(64));
  const db = new DatabaseSync(file, {readOnly:true});
  const row = () => JSON.parse(db.prepare("SELECT body FROM records WHERE key='t:chat'").get().body);
  const starts = [], interrupts = [], reads = [], planningRequests = [];
  let nextId = 0, codingStatus = "inProgress";
  function reply(method, p) {
    const tid = p.threadId;
    if (method.endsWith("model/list")) {
      const id = p.executor === "claude" ? "claude-haiku-5-5" : "gpt-6.1-sol";
      const data = p.executor === "antigravity" ? [] : [{id, isDefault:true}];
      if (p.executor === "claude") data.push({id:"claude-opus-5-5"},{id:"claude-sonnet-5-5"});
      return {data};
    }
    if (method.endsWith("thread/start")) return {thread:{id:"helper-" + (++nextId)}};
    if (method.endsWith("turn/start")) {
      starts.push(p);
      return {threadId:tid, turn:{id:tid + "-turn"}};
    }
    if (method.endsWith("turn/interrupt")) {
      interrupts.push(p);
      if (tid === "helper-2" && p.turnId === "helper-2-turn") codingStatus = "interrupted";
      return {cancelRequested:true};
    }
    if (method.endsWith("attempt/read")) return {attemptId:p.attemptId, threadId:tid, turnId:tid+"-turn"};
    if (method.endsWith("thread/read") || method.endsWith("thread/turns/list")) {
      const status = tid === "helper-2" ? codingStatus : "completed";
      const turns = starts.some(s => s.threadId === tid) ? [{
        id:tid+"-turn", threadId:tid, status,
        items:status === "completed" ? [{type:"agentMessage", text:replies[tid]}] : [],
      }] : [];
      if (method.endsWith("thread/turns/list")) return {data:turns};
      reads.push({tid, status});
      return {thread:{id:tid, turns}};
    }
    return {};
  }
  const upstream = createServer(async (req,res) => {
    if (req.url === "/v1/plan") planningRequests.push(req.url);
    if (req.url !== "/api/rpc") return res.end('{"runs":[]}');
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const {method,params} = JSON.parse(raw);
    res.end(JSON.stringify({type:"rpc/result", result:reply(method, params)}));
  });
  let child, port;
  async function shutdown() {
    if (child && child.exitCode == null && child.signalCode == null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
  t.after(async () => {
    await shutdown();
    upstream.close();
    db.close();
    rmSync(dir, {recursive:true, force:true});
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const url = "http://127.0.0.1:" + upstream.address().port;
  async function boot() {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    port = String(probe.address().port);
    await new Promise(resolve => probe.close(resolve));
    child = spawn(process.execPath, ["scripts/fixture-server.mjs"], {
      cwd:new URL("../", import.meta.url),
      env:{PATH:process.env.PATH, HOME:dir, DATA_DIR:dir, DEFAULT_WORKSPACE_PATH:dir, HOST:"127.0.0.1", PORT:port,
        WORKBENCH_URL:url, HERMES_API_URL:url, WORKBENCH_ACCESS_TOKEN:"test", TURN_POLL_INTERVAL_MS:"70"},
    });
    let error = "";
    child.stderr.on("data", chunk => { error += chunk; });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(() => {throw Error(error || "server exit");})]);
  }
  async function post(path = "turns", body = task) {
    const res = await fetch("http://127.0.0.1:" + port + "/api/threads/chat/" + path, {
      method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body),
    });
    return {http:res.status, ...await res.json()};
  }
  function verifyMain() {
    const chat = row();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM records WHERE key LIKE 't:%'").get().n, 1);
    assert.deepEqual(chat.nativeSessions, {claude:"original"});
    assert.equal(chat.activeProvider, "claude");
    assert.equal(chat.activeModel, "claude-haiku-5-5");
    assert.ok(!chat.workflow);
  }
  await boot();
  if (beforeDispatch || direct) return {row,starts,post,verifyMain};
  const receipt = await post();
  assert.equal(receipt.http, 202, receipt.error);
  await until(() => row().liveRun?.assistantRun?.turnId === "helper-2-turn");
  verifyMain();
  assert.deepEqual(row().turns.map(t => t.role), ["user"]);
  return {row, starts, interrupts, reads, post, shutdown, boot, verifyMain, planningRequests,
    suggest:async (mode, text) => {
      const res = await fetch("http://127.0.0.1:" + port + "/api/workflows/suggest", {
        method:"POST", headers:{"content-type":"application/json"},
        body:JSON.stringify({task:text, mode, localOnly:true}),
      });
      return res.json();
    },
    finishCoding() { codingStatus = "completed"; }};
}

test("ordinary auto-assist keeps one visible conversation and replays a request without repeating any stage", async t => {
  const f = await fixture(t);
  assert.equal((await f.post()).replayed, true);
  for (const mode of [undefined, "normal", "goal", "workflow"]) {
    assert.equal((await f.suggest(mode, "hi")).reason, "small");
    assert.equal((await f.suggest(mode, task.content.repeat(25))).reason, "local-rules");
  }
  assert.equal(f.planningRequests.length,0);
  assert.equal((await f.post("turns",{...task,autoAssist:false})).http,409);
  f.finishCoding();
  await until(() => f.row().liveRun.status === "completed");
  assert.equal((await f.post()).replayed, true);
  f.verifyMain();
  assert.deepEqual(f.starts.map(s => [s.threadId, s.executor, s.model]), [
    ["helper-1","claude","claude-haiku-5-5"], ["helper-2","claude","claude-opus-5-5"],
    ["helper-3","claude","claude-sonnet-5-5"], ["original","claude","claude-haiku-5-5"],
  ]);
  assert.ok(f.starts.every(s => s.attemptId));
  assert.equal(new Set(f.starts.map(s => s.attemptId)).size, 4);
  const prompt = f.starts.at(-1).input.map(i => i.text).join("");
  assert.ok(prompt.includes(task.content));
  assert.match(prompt, /mapById/);
  assert.match(prompt, /missingId/);
  const {turns, liveRun} = f.row();
  assert.ok(!liveRun.assistantRun);
  assert.equal(liveRun.threadId, "original");
  assert.deepEqual(turns.map(t => [t.role,t.content]), [["user",task.content],["assistant",replies.original]]);
  assert.deepEqual(turns[0].execution.stages.map(s => s.role), ["plan","coding","review"]);
});

test("stopping an ordinary task cancels its active assistant and prevents the remaining dispatches", async t => {
  const f = await fixture(t);
  const {attemptId,clientRequestId} = f.row().liveRun;
  const stop = await f.post("stop?protocol=2", {attemptId, clientRequestId});
  assert.ok([200,202].includes(stop.http), stop.error);
  await until(() => f.row().liveRun.status === "interrupted");
  assert.deepEqual(f.interrupts.map(p => [p.threadId,p.turnId]), [["helper-2","helper-2-turn"]]);
  assert.deepEqual(f.starts.map(s => s.threadId), ["helper-1","helper-2"]);
  assert.deepEqual(f.row().turns.map(t => t.role), ["user"]);
  assert.ok(!f.row().liveRun.assistantRun);
  f.verifyMain();
});

test("restart observes a previously submitted assistant without publishing it or dispatching another turn", async t => {
  const f = await fixture(t);
  await f.shutdown();
  f.finishCoding();
  await f.boot();
  await until(() => f.reads.some(r => r.tid === "helper-2" && r.status === "completed"));
  await until(() => !f.row().liveRun.assistantRun);
  assert.notEqual(f.row().liveRun.status, "completed");
  assert.deepEqual(f.starts.map(s => s.threadId), ["helper-1","helper-2"]);
  assert.deepEqual(f.row().turns.map(t => t.role), ["user"]);
  f.verifyMain();
});

test("restart before any stage was submitted does not leave the queue permanently blocked", async t => {
  const f = await fixture(t,{beforeDispatch:true});
  await until(() => f.row().liveRun.status === "failed");
  assert.equal(f.starts.length,0);
  assert.equal((await f.post("turns",{...task,autoAssist:false})).http,202);
  await until(() => f.row().liveRun.status === "completed");
  assert.deepEqual(f.starts.map(s=>s.threadId),["original"]);
  assert.equal(f.starts[0].input[0].text,task.content);
});

test("local inspection starts only the original session and retains the request and answer", async t => {
  const f = await fixture(t,{direct:true});
  const local = {...task, content:"先检查 /srv/example/app.log 再修复报错，运行验证"};
  assert.equal((await f.post("turns",local)).http, 202);
  await until(() => f.row().liveRun?.status === "completed");
  assert.equal((await f.post("turns",local)).replayed,true);
  f.verifyMain();
  assert.deepEqual(f.starts.map(s=>s.threadId),["original"]);
  assert.deepEqual(f.row().turns.map(s=>[s.role,s.content]),[["user",local.content],["assistant",replies.original]]);
});
