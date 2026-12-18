import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

test("restart repairs recent bound completed turns without replaying side effects", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-completed-"));
  const file = path.join(dir, "store.json");
  const now = new Date().toISOString();
  const cases = {
    recent: {}, empty: {}, transient: {}, mismatch: {}, wrongOuter: {}, wrongSession: {}, swapped: { threadId:"other" }, noItems: {}, old: { completedAt: new Date(Date.now()-3600000).toISOString() },
    undated: { completedAt: null }, paused: { status:"paused" }, unknown: { status:"unknown" },
    cancelled: { status:"interrupted" }, failed: { status:"failed" }, unbound: { threadId:null },
    noRequest: { clientRequestId:null }, already: { items:[] }, nativeError: { error:"interrupted" },
  };
  const threads = Object.entries(cases).map(([id, changes]) => ({
    id, workspaceId:"w", title:id, activeProvider:"claude", activeModel:"test",
    createdAt:now, updatedAt:now, nativeSessions:{claude:id}, turns:[],
    queuedTurns:[{ id:"q", clientRequestId:"next", content:"must stay queued", provider:"claude", model:"test" }],
    liveRun:{ status:"completed", provider:"claude", threadId:id, turnId:id, clientRequestId:id, completedAt:now, ...changes },
  }));
  fs.writeFileSync(file, JSON.stringify({workspaces:[{id:"w",path:dir}],threads}));
  const reads = [], effects = [];
  const mock = http.createServer(async (req,res) => {
    if (req.url === "/notify") effects.push("notification");
    if (req.url !== "/api/rpc") return res.end('{"runs":[]}');
    let body = "";
    for await (const chunk of req) body += chunk;
    const {method,params} = JSON.parse(body);
    if (method.endsWith("turn/start")) effects.push(method);
    const id = params.threadId;
    if (method.endsWith("thread/read")) reads.push(id);
    if (id === "transient" && reads.filter(x => x === id).length === 1) { res.writeHead(503); return res.end("{}"); }
    const turn = {id,status:id === "mismatch" ? "inProgress" : "completed"};
    if (id === "wrongSession") turn.threadId = "other";
    if (id !== "noItems") turn.items = [{type:"agentMessage", text:"completed reply"}];
    if (id === "empty" && reads.filter(x => x === id).length === 1) turn.items = [];
    res.end(JSON.stringify({type:"rpc/result",result:{thread:{id:id === "wrongOuter" ? "other" : id,turns:[turn]}}}));
  });
  mock.listen(0,"127.0.0.1");
  await once(mock,"listening");
  const upstream = "http://127.0.0.1:" + mock.address().port;
  let child;
  const stop = async () => {
    if (child && child.exitCode == null && child.signalCode == null) {
      const exited = once(child,"exit");
      child.kill();
      await exited;
    }
  };
  t.after(async () => { await stop(); mock.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  const boot = async () => {
    child = spawn(process.execPath, ["scripts/fixture-server.mjs"], {cwd:new URL("../",import.meta.url),env:{
      PATH:process.env.PATH, HOME:dir, HOST:"127.0.0.1", PORT:"0", DATA_DIR:dir, DEFAULT_WORKSPACE_PATH:dir,
      WORKBENCH_URL:upstream, WORKBENCH_ACCESS_TOKEN:"test", HERMES_API_URL:upstream, FEISHU_NOTIFY_WEBHOOK:upstream+"/notify",
    }});
    await Promise.race([once(child.stdout,"data"),once(child,"exit").then(()=>{throw Error("startup failed")})]);
  };
  const rows = () => Object.fromEntries(JSON.parse(fs.readFileSync(file)).threads.map(row=>[row.id,row]));
  await boot();
  for (let i=0;i<100 && (!rows().recent.turns.length || !reads.includes("noItems"));i++) await delay(30);
  assert.equal(rows().recent.turns[0]?.content,"completed reply");
  for (let i=0;i<160 && !rows().transient.turns.length;i++) await delay(30);
  for (const id of ["empty", "transient"]) {
    assert.equal(rows()[id].turns[0]?.content, "completed reply");
    assert.equal(reads.filter(x => x === id).length, 2);
  }
  await stop();
  await boot();
  for (let i=0;i<100 && reads.filter(id=>id==="noItems").length<2;i++) await delay(30);
  await delay(150);
  const saved = rows();
  assert.deepEqual(effects,[]);
  assert.equal(saved.recent.turns.length,1);
  assert.equal(saved.recent.liveRun.items[0].text,"completed reply");
  assert.equal(saved.recent.liveRun.completedAt,now);
  assert.equal(saved.recent.liveRun.finalizedFor,undefined);
  assert.equal(saved.recent.queuedTurns.length,1);
  assert.equal(reads.filter(id => id === "recent").length, 1);
  assert.ok(reads.every(id => ["recent","transient","empty","mismatch","noItems","wrongOuter","wrongSession"].includes(id)));
  for (const id of ["mismatch","noItems","wrongOuter","wrongSession"]) {
    assert.equal(saved[id].liveRun.status,"completed");
    assert.equal(saved[id].liveRun.items,undefined);
    assert.equal(saved[id].turns.length,0);
  }
});
