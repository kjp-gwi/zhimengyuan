import test from "node:test";
import assert from "node:assert/strict";
import {executionSummary, needsCheck, stopMessage, checkBody, actionKey, taskNotice} from "../public/js/task-controls.js";
import {runFinishOutcome, classifyThreadStatus} from "../public/js/thread-status.js";
import {readWindowResult, getSource, changeExcerpt, quoteChanged, compareEvidence} from "../public/js/source-reader.js";
import {quotedTurnPayload} from "../public/js/garden.js";
import {createPaintQueue, progressOnly} from "../public/js/paint.js";
import {verifyReview, hasReview} from "../public/js/review-gate.js";
import {canTry, trialDraft, trialUses} from "../public/js/trials.js";

test("cancel acknowledgment, unknown+failed and confirmed interruption are distinct",()=>{
  const running={status:"running",stopRequestedAt:1};
  for(const run of [running,{status:"unknown"},{status:"failed",outcomeUnknown:true},
      {status:"completed",outcomeUnknown:true}]){
    const thread={liveRun:run,delivery:{status:"verified"}};
    assert(needsCheck(run));
    assert.equal(runFinishOutcome(thread),"unknown");
    assert.equal(classifyThreadStatus(thread),"unknown");
    assert.match(stopMessage({thread,stopped:true}),/待核对/);
  }
  const thread=status=>({liveRun:{status}});
  assert.match(stopMessage({thread:thread("interrupted"),stopped:true,remoteCanceled:true}),/^已停止/);
  assert.doesNotMatch(stopMessage({thread:thread("interrupted"),stopped:true,remoteCanceled:false}),/^已停止/);
  assert.match(stopMessage({thread:thread("completed"),stopped:false}),/任务已完成/);
  assert.match(stopMessage({thread:thread("failed"),stopped:false}),/执行失败/);
});

test("risk acceptance binds to the current attempt and queue, separate from rechecking",()=>{
  const q={id:"a",workspaceId:"w",liveRun:{status:"unknown",clientRequestId:"c",acceptedAt:"x",checkedAt:"y"},queuedTurns:[{id:"q"}]};
  const scope={workspaceId:"w",worktreePath:"",queueIds:["q"],attemptId:undefined};
  assert.deepEqual(checkBody(q,"release"),{...scope,releaseTurnId:"c",clientRequestId:"c",acceptedAt:"x",acceptRisk:true});
  assert.deepEqual(checkBody(q,"check"),{check:true});
  assert.match(taskNotice(q,s=>s),/待执行 1 条.*最近核对 y/);
  for (const patch of [{workflow:{}},{goal:{status:"running"}},{liveRun:{status:"running",turnId:"id"}}, {liveRun:{...q.liveRun,deliveryCheck:{}}}]) {
    assert.equal(checkBody({...q,...patch},"release"),null);
  }
  for (const patch of [{id:"b"},{workspaceId:"w2"},{liveRun:{...q.liveRun,attemptId:"b"}},{queuedTurns:[{id:"q2"}]}]) {
    assert.notEqual(actionKey(q),actionKey({...q,...patch}));
  }
  const resumed={...q,workflow:{runId:"legacy"},liveRun:{...q.liveRun,attemptId:"native"}};
  assert.equal(checkBody(resumed,"release").releaseTurnId,"c");
  const old={...q,queueBlockReason:"历史队列等待手动确认"};
  assert.equal(checkBody(old,"resume"),null);
  assert.deepEqual(checkBody({...old,liveRun:null},"resume"),{...scope,resumeQueueId:"q"});
});

test("reader rejects wrong scope, absent anchors, duplicate ids, late windows and explicit denied/missing sources",async()=>{
  const row={id:"original",content:"确定时间"};
  const thread={id:"a",workspaceId:"w",turns:[row]};
  const data={thread,around:row.id,total:300,offset:5};
  const read=(patch={},workspace="w")=>readWindowResult({...data,...patch},thread.id,row.id,workspace);
  assert.equal(read().selected,row);
  assert.throws(()=>read({},"other"),/工作区/);
  assert.throws(()=>read({thread:{...thread,id:"other"}}),/工作区/);
  for(const patch of [{offset:-1},{total:5},{around:"stale"},{thread:{...thread,turns:[row,row]}}])assert.throws(()=>read(patch),/范围/);
  assert.throws(()=>read({thread:{...thread,turns:[]}}),/不存在/);
  for (const [status,re] of [[403,/无权/],[404,/不存在/]]) {
    await assert.rejects(()=>getSource(async url=>{
      assert.equal(url,"/api/threads/a/window?around=original&limit=30");
      throw Object.assign(new Error("failure"),{status});
    },"a","original","w"),re);
  }
});

test("a changed suffix is visible and SHA travels even when quote text exceeds the inline limit",()=>{
  const common="共".repeat(1800);
  const quote={id:"o",role:"user",content:common+"甲",sha256:"aaa"};
  const updated={id:"o",content:common+"乙",sourceHash:"bbb"};
  assert(quoteChanged(quote,updated));
  assert.match(changeExcerpt(quote,updated.content),/甲.*→.*乙/);
  const payload=quotedTurnPayload(quote);
  assert.equal(payload.sha256,"aaa");
  assert.equal(payload.content,undefined);
  assert(!quoteChanged(quote,{id:"o",content:quote.content}));
});

test("comparisons exclude evidence and ongoing work from unrelated requests",()=>{
  const target={id:"t",role:"user",clientRequestId:"fanout-a"};
  const delivery={id:"d",requestId:"fanout-a",status:"rejected"};
  const row={compareTargetId:"a",turns:[target,{delivery}],liveRun:{clientRequestId:"later",status:"completed"},
    delivery:{id:"other",requestId:"later",status:"verified"}};
  assert.deepEqual(compareEvidence(row),{turn:target,delivery,run:null});
  assert(!compareEvidence({...row,compareTargetId:"b"}).delivery);
});

test("review draft needs a live check in the same thread, checkout, and revision",async()=>{
  const text="【执梦园代码批注 1】";
  assert(hasReview(text));
  let target={threadId:"a",cwd:"tree",revision:1};
  const verify=fn=>verifyReview(text,()=>target,fn);
  await assert.rejects(verify(()=>{}),/重新打开/);
  await assert.rejects(verify(d=>{d.promise=Promise.reject(new Error("已过期"));}),/已过期/);
  for(const patch of [{threadId:"b"},{cwd:"new"},{revision:2}]) {
    await assert.rejects(verify(d=>{d.promise=Promise.resolve().then(()=>{target={...target,...patch};});}),/已变化/);
  }
  await verify(d=>{assert.equal(d.content,text); d.promise=Promise.resolve();});
});

test("only repeated agent progress is batched and a terminal update flushes every dirty conversation",()=>{
  const run={status:"running",turnId:"t",items:[{id:"i",type:"agentMessage",text:"a"}]};
  const before={liveRun:run,turns:[{id:"base"}]};
  const after={...before,liveRun:{...run,items:[{...run.items[0],text:"b"}]}};
  assert(progressOnly(before,after));
  for(const patch of [{status:"completed"},{turnId:"next"},{items:[]},{stopRequestedAt:1},{outcomeUnknown:true},{checkingDelivery:true}])
    assert(!progressOnly(before,{liveRun:{...run,...patch},turns:before.turns}));
  const scheduled=new Map(), painted=[];
  let id=0;
  const queue=createPaintQueue({schedule:fn=>{scheduled.set(++id,fn);return id;}, cancel:key=>scheduled.delete(key),render:ids=>painted.push([...ids])});
  queue("a",true);queue("a",true);queue("b",true);
  assert.equal(scheduled.size,1);
  queue("b",false);
  assert.equal(scheduled.size,0);
  assert.deepEqual(painted,[["a","b"]]);
  queue("a",true);scheduled.get(id)();
  assert.deepEqual(painted.at(-1),["a"]);
});

test("an idea decision alone cannot prove use or a successful outcome",()=>{
  const choice={id:"idea-1",choice:"accept",threadIds:["a"],at:10,fingerprint:"v1",trial:"step",against:"against",stop:"stop"};
  const thread={workspaceId:"w",id:"a",turns:[]};
  const uses=(turns,liveRun)=>trialUses(choice,[{...thread,turns,liveRun}],"w");
  assert(canTry(choice,choice,[thread],"w"));
  assert(!canTry(choice,{...choice,fingerprint:null},[thread],"w"));
  assert(!canTry(choice,{...choice,fingerprint:"v2"},[thread],"w"));
  assert(!canTry(choice,{...choice,choice:"withdraw"},[thread],"w"));
  assert(!canTry(choice,choice,[thread],"other"));
  assert.deepEqual(uses([]),[]);
  const turn={role:"user",id:"u",content:trialDraft(choice),createdAt:11,clientRequestId:"req"};
  const answer={id:"ans",role:"assistant",delivery:{id:"d",requestId:"req",turnId:"ans",status:"verified"}};
  for (const patch of [{role:"assistant"},{quotedTurn:{}},{createdAt:9},{content:"edited"},{clientRequestId:null}])
    assert.deepEqual(uses([{...turn,...patch},answer]),[]);
  assert.equal(uses([turn,turn,answer]).length,1);
  assert.equal(uses([turn,answer])[0].status,"verified");
  assert.equal(uses([turn,answer],{clientRequestId:"req",status:"interrupted"})[0].status,"interrupted");
  assert.equal(uses([turn,{...answer,id:"other"}])[0].status,"unknown");
  assert.equal(uses([turn,{...answer,delivery:{...answer.delivery,status:"rejected"}}])[0].status,"rejected");
});

test("timing evidence preserves missing observations separately from observed zero",()=>{
  const data=executionSummary({status:"unknown",queueMs:0,firstProgressMs:1000,verificationMs:null});
  assert.match(data.state,/待核对/);
  assert.match(data.durations,/排队 0 ms.*首次进度 1.0 s.*交付核验 —/);
});

test("progress follows delegation, handoff and the lead without confusing receipts",async()=>{
  const {runProgress}=await import("../public/js/task-controls.js");
  const stage={label:"复杂决策",model:"gemini-4-carbon",status:"running"};
  const run={status:"starting",stages:[{label:"主模型分工",status:"completed"},stage]};
  const view=()=>runProgress({liveRun:run,activeModel:"gemini-4-neon"});
  assert.equal(view().label,"复杂决策 · 执行中");
  assert.match(view().detail,/gemini-4-carbon/);
  assert.match(view().hint,/主模型分工 · 已完成/);
  stage.phase="queued";
  assert(view().queued);
  assert.match(view().label,/等待执行/);
  stage.phase="syncing";
  assert.match(view().label,/同步/);
  delete stage.phase;
  stage.status="completed";
  assert.match(view().label,/主模型/);
  assert.doesNotMatch(view().detail,/执行中|主模型执行/);
  Object.assign(run,{turnId:"lead",status:"running"});
  assert.match(view().detail,/主模型执行 · gemini-4-neon/);
  assert.equal(view().label,"执行中");
});

test("stopped, uncertain and terminal runs never advertise pending steps",async()=>{
  const {runProgress}=await import("../public/js/task-controls.js");
  for (const [status,label] of Object.entries({paused:"已暂停",waiting:"等待输入",failed:"失败",completed:"已完成",interrupted:"已中断",unknown:"结果待核对"})) {
    const v=runProgress({liveRun:{status,waitingForSlot:true}});
    assert(v.label.includes(label));
    assert(!v.queued && !v.hint.includes("等待执行器"));
  }
  const run={status:"starting",stages:[{status:"running",phase:"queued"}],stopRequestedAt:"now"};
  assert.equal(runProgress({liveRun:run}).label,"结果待核对");
  assert.equal(runProgress({liveRun:{status:"starting"}}).label,"正在连接执行器");
});

test("an explicit refusal is distinct from a missing result and holds queued instructions",async()=>{
  const {runProgress}=await import("../public/js/task-controls.js");
  const thread={liveRun:{status:"failed",startRejected:true,attemptId:"a"},
    queueBlockReason:"任务未启动，后续队列等待手动确认",queuedTurns:[{id:"q"}]};
  assert.equal(runProgress(thread).label,"任务未启动");
  assert.equal(executionSummary({status:"failed",reason:"startRejected"}).state,"任务未启动");
  assert.equal(checkBody(thread,"resume").resumeQueueId,"q");
  assert.equal(checkBody(thread,"release"),null);
});
