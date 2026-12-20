import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { initialize } from "../lib/sqlite-store.mjs";
import { activeSnapshot } from "../lib/active-snapshot.mjs";
import { eventFrames } from "../lib/event-window.mjs";
import { recordState } from "../lib/execution-state.mjs";

test("archive pages keep selected and unresolved threads, and tail frames retain receipts", () => {
  const rows = Array.from({length:80},(_,i)=>({id:String(i),archived:true}));
  rows[78].liveRun = {status:"unknown"};
  rows[76].archived = false;
  const first = activeSnapshot(rows,"79");
  assert.deepEqual(first.threads.slice(0,3).map(t=>t.id),["76","78","79"]);
  assert.equal(activeSnapshot(rows,"79",first.cursor).threads[0].id,"30");
  assert.equal(activeSnapshot(rows,"79","missing"),null);
  const data = {thread:{turns:rows,liveRun:{clientRequestId:"receipt"}}};
  const all = eventFrames("thread.updated",data);
  const partial = eventFrames("thread.updated",data,true);
  assert.equal(partial.full,undefined);
  assert.equal(all.recent,partial.recent);
  assert.equal(all.reuse,partial.reuse);
  assert.equal(eventFrames("thread.updated",{thread:{turns:[]}},true).full.includes("turns"),true);
});

test("restart dispatches only unclaimed v2 work, replay and stale cancellation cannot start a second turn", async t => {
  const dir = mkdtempSync(join(tmpdir(),"dispatch-"));
  const file = join(dir,"store.sqlite");
  const now = new Date().toISOString();
  const rows = ["ready","legacy","changed","missing","cancelLost","conflict","paused","race","blocked","prior","again","early"].map(id=>{
    const active = id === "cancelLost" || id === "missing" || id === "paused";
    const row = {id,workspaceId:"w",title:id,activeProvider:"claude",activeModel:"sample",
      nativeSessions:{claude:id},updatedAt:now,createdAt:now,
      turns:Array.from({length:60},(_,i)=>({role:"user",id:String(i),content:"row "+i,createdAt:now})),
      liveRun:{threadId:id,status:id==="paused"?"paused":active?"starting":"completed",items:[],
        attemptId:"id-"+id,clientRequestId:"a",provider:"claude",acceptedAt:now,finalizedFor:"a"},
      queuedTurns:["conflict","race","blocked","prior","again","early"].includes(id)?[]:[{id:"next",protocol:id==="legacy"?1:2,clientRequestId:"b",content:"go",model:"sample",provider:"claude"}]};
    if (id==="prior" || id==="again") {
      row.liveRun=null;
      row.releasedAttempts=["lost","denied"].map((key,i)=>({
        clientRequestId:key,attemptId:key,provider:"claude",workspaceId:"w",threadId:id,
        status:"unknown",submittedAt:now,releasedAt:now,
        ...(i ? {error:"This conversation already has an unfinished or unknown task"} : {turnId:"lost-turn"})
      }));
      for(const {attemptId} of row.releasedAttempts) row.turns.push({
        role:"user",id:attemptId,clientRequestId:attemptId,content:"never-replay-"+attemptId,
        execution:{status:"unknown",reason:"unknown",attemptId}
      });
    }
    if (id==="early") row.nativeSessions={};
    if (id==="again") {
      row.liveRun={...row.releasedAttempts[1],clientRequestId:"latest",attemptId:"latest",
        submittedAt:now,outcomeUnknown:true,error:"AGY conversation has an unfinished or unknown task"};
      delete row.liveRun.releasedAt;
      row.turns.push({role:"user",id:"latest",clientRequestId:"latest",content:"latest"});
    }
    if (id==="changed") {
      row.queuedTurns[0].quotedTurn={id:"6",sha256:"old-content"};
      Object.assign(row.liveRun,{status:"running",provider:"codex",turnId:"changed-turn"});
    }
    if (id==="cancelLost") row.liveRun.stopRequestedAt = now;
    recordState(row);
    return row;
  });
  const data = {threads:rows,workspaces:[{id:"w",name:"test",path:dir}]};
  initialize(file,data);
  writeFileSync(file+".active","0".repeat(64));
  const db=new DatabaseSync(file,{readOnly:true});
  const row=id=>JSON.parse(db.prepare("SELECT body FROM records WHERE key=?").get("t:"+id).body);
  const calls=[];
  let ended=false;
  const starting = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const upstream=createServer(async(req,res)=>{
    if(req.url!=="/api/rpc")return res.end('{"runs":[]}');
    let raw="";
    for await(const part of req)raw+=part;
    const {method,params:p}=JSON.parse(raw);
    calls.push({method,...p});
    let result={};
    if(method.endsWith("model/list"))result={data:[{id:"sample",isDefault:true}]};
    if(method.endsWith("attempt/read"))result={attemptId:p.attemptId,threadId:p.threadId,turnId:"found"};
    if(method.endsWith("thread/start")){
      if(count("fresh")){
        starting.resolve();
        await proceed.promise;
        result={thread:{id:"before-send"}};
      }else result={thread:{id:"fresh"}};
    }
    if(method.endsWith("turn/start")){
      if(p.threadId==="blocked")return res.end(JSON.stringify({type:"rpc/error",code:"codex_error",
        error:"This conversation already has an unfinished or unknown task"}));
      if(p.threadId==="conflict"){res.writeHead(409);return res.end('{"error":"unfinished or unknown task"}');}
      result={turn:{id:p.threadId+"-turn"}};
    }
    if(method.endsWith("thread/read")){
      const done=p.threadId==="missing" || (ended && p.threadId==="race");
      result={thread:{id:p.threadId,turns:[{id:["cancelLost","missing"].includes(p.threadId)?"found":p.threadId+"-turn",
        status:done?"completed":"inProgress",items:done?[{type:"agentMessage",text:"done"}]:[]}]}};
    }
    if(method.endsWith("turn/interrupt"))result={cancelRequested:true};
    res.end(JSON.stringify({type:"rpc/result",result}));
  });
  upstream.listen(0,"127.0.0.1"); await once(upstream,"listening");
  const url="http://127.0.0.1:"+upstream.address().port;
  const probe=createServer().listen(0,"127.0.0.1");await once(probe,"listening");
  const port=String(probe.address().port); await new Promise(resolve=>probe.close(resolve));
  const child=spawn(process.execPath,["scripts/fixture-server.mjs"],{env:{
    PATH:process.env.PATH,HOME:dir,HOST:"127.0.0.1",DATA_DIR:dir,PORT:port,DEFAULT_WORKSPACE_PATH:dir,
    WORKBENCH_URL:url,HERMES_API_URL:url,WORKBENCH_ACCESS_TOKEN:"test",TURN_POLL_INTERVAL_MS:"80"}});
  t.after(async()=>{
    if (child.exitCode==null) {const exited=once(child,"exit");child.kill();await exited;}
    db.close();upstream.close();rmSync(dir,{recursive:true,force:true});
  });
  await Promise.race([once(child.stdout,"data"),once(child,"exit").then(()=>{throw Error("server exit")})]);
  async function api(path,body) {
    const res=await fetch("http://127.0.0.1:"+port+"/api/threads/"+path,body?{method:"POST",body:JSON.stringify(body)}:{});
    return {http:res.status,...await res.json()};
  }
  const count=(id,method="turn/start")=>calls.filter(c=>c.threadId===id&&c.method.endsWith(method)).length;
  async function until(predicate) {
    for(let i=0;i<150;i++){if(predicate())return;await sleep(40);}
    assert.fail(String(predicate));
  }
  await until(()=>count("ready")===1 && count("missing")===1);
  assert.equal(row("missing").turns.filter(x=>x.id==="found").length,1);
  assert.equal(count("missing","attempt/read"),1);
  const view=await api("legacy/window?around=6&limit=30");
  assert.equal(view.thread.turns.length,30);
  assert.equal(view.thread.turns[6].sourceHash.length,64);
  assert.equal((await api("legacy/window?around=gone")).http,404);
  const submit={content:"next",provider:"claude",model:"sample",clientRequestId:"c"};
  assert.equal((await api("legacy/turns",submit)).queued,true);
  assert.deepEqual(row("legacy").queuedTurns.map(t=>t.clientRequestId),["b","c"]);
  assert.equal(count("legacy"),0);
  const scope = {workspaceId:"w",worktreePath:"",attemptId:"id-legacy",resumeQueueId:"next"};
  assert.equal((await api("legacy/recover",{...scope,queueIds:["next"]})).http,409);
  assert.equal(count("legacy"),0);
  assert.equal((await api("legacy/recover",{...scope,queueIds:row("legacy").queuedTurns.map(q=>q.id)})).http,200);
  await until(()=>count("legacy")===1);
  assert.equal(row("legacy").liveRun.clientRequestId,"b");
  assert.equal((await api("conflict/turns",submit)).http,202);
  await until(()=>row("conflict").liveRun.status==="unknown");
  assert.equal(row("conflict").nativeSessions.claude,"conflict");
  assert.equal(count("conflict"),1);
  const unknown = row("conflict").liveRun;
  const release={workspaceId:"w",worktreePath:"",queueIds:[],attemptId:unknown.attemptId,clientRequestId:"c",
    releaseTurnId:"c",acceptedAt:unknown.acceptedAt,acceptRisk:true};
  await sleep(100);
  assert.equal((await api("conflict/recover",{...release,workspaceId:"other"})).http,409);
  assert.equal((await api("conflict/recover",release)).http,200);
  assert.equal(row("conflict").releasedAttempts[0].status,"unknown");
  assert.equal(row("conflict").liveRun,null);
  assert.equal(count("conflict"),1);
  assert.equal(calls.filter(c=>c.method.endsWith("thread/start")).length,0);
  assert.equal(row("conflict").nativeSessions.claude,undefined);
  assert.equal((await api("blocked/turns",submit)).http,202);
  await until(()=>["failed","unknown"].includes(row("blocked").liveRun.status));
  const rejected=row("blocked");
  assert.equal(rejected.liveRun.status,"failed");
  assert.equal(rejected.liveRun.startRejected,true);
  assert.equal(rejected.turns.at(-1).execution.reason,"startRejected");
  assert.equal(count("blocked","attempt/read"),0);
  assert.equal((await api("blocked/turns",submit)).replayed,true);
  assert.equal(count("blocked"),1);
  assert.equal((await api("prior/turns",submit)).http,202);
  await until(()=>count("fresh")===1);
  assert.equal(count("prior"),0);
  assert.equal(row("prior").releasedAttempts[0].status,"unknown");
  assert.equal(row("prior").turns.at(-3).execution.reason,"unknown");
  assert.equal(row("prior").turns.at(-2).execution.reason,"startRejected");
  const sent=calls.find(c=>c.threadId==="fresh"&&c.method.endsWith("turn/start")).input[0].text;
  assert.match(sent,/row 59/);
  assert.doesNotMatch(sent,/never-replay/);
  assert.equal(row("prior").nativeSessions.claude,"fresh");
  const again=row("again");
  assert.equal(again.liveRun.status,"failed");
  assert.equal(again.liveRun.outcomeUnknown,false);
  assert.equal(again.liveRun.startRejected,true);
  assert.equal(again.nativeSessions.claude,undefined);
  assert.equal(again.turns.at(-1).execution.reason,"startRejected");
  assert.equal(count("again"),0);
  assert.equal(count("again","attempt/read"),0);
  assert.equal((await api("blocked/turns",{...submit,clientRequestId:"d"})).queued,true);
  const held=row("blocked");
  assert.equal(held.dispatchPending,false);
  assert.match(held.queueBlockReason,/手动确认/);
  assert.equal(count("blocked"),1);
  assert.equal((await api("early/turns",submit)).http,202);
  await Promise.race([starting.promise,sleep(3000,undefined,{ref:false})]);
  const early=row("early").liveRun;
  const pending=await api("early/stop?protocol=2",{attemptId:early.attemptId});
  proceed.resolve();
  assert.equal(pending.pending,true);
  await until(()=>row("early").liveRun.status==="interrupted");
  assert.equal(count("before-send"),0);
  assert.equal(row("early").turns.at(-1).execution.reason,"stopRequested");
  const results=await Promise.all([api("race/turns",submit),api("race/turns",submit)]);
  assert.equal(results.filter(x=>x.replayed).length,1);
  await until(()=>row("race").liveRun.status==="running");
  assert.equal((await api("race/stop?protocol=2",{turnId:"other"})).http,409);
  const stop=await api("race/stop?protocol=2",{turnId:"race-turn"});
  assert.equal(stop.stopped,false);
  assert.equal(stop.http,202);
  await api("race/stop?protocol=2",{turnId:"race-turn"});
  assert.equal(count("race","turn/interrupt"),1);
  ended=true;
  await until(()=>row("race").liveRun.status==="completed");
  assert.equal(count("race"),1);
  assert.equal(count("ready"),1);
  assert.equal((await api("changed/queue/next/steer",{})).http,409);
  assert.equal(count("changed","turn/steer"),0);
  assert.equal(count("paused"),0);
  await until(()=>count("cancelLost","turn/interrupt")===1);
  assert.equal(count("cancelLost"),0);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
});

test("old workflow receipts cannot overwrite a native attempt or reopen a cancelled workflow", async () => {
  const {applyRun} = await import("../integrations/hermes-client.mjs");
  const thread={workflow:{runId:"old"},turns:[],liveRun:{provider:"codex",status:"running",attemptId:"new"}};
  const before=structuredClone(thread);
  applyRun(thread,{id:"old",status:"completed"});
  assert.deepEqual(thread,before);
  thread.liveRun={provider:"hermes",hermesRunId:"old",status:"running"};
  assert.equal(applyRun(thread,{id:"old",status:"cancelled"}),true);
  applyRun(thread,{id:"old",status:"running"});
  assert.equal(thread.liveRun.status,"interrupted");
  assert.match(thread.turns[0].content,/已取消/);
  applyRun(thread,{id:"old",status:"completed"});
  assert.equal(thread.liveRun.status,"unknown");
});
