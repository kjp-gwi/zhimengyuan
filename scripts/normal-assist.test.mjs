import test from "node:test";
import assert from "node:assert/strict";
import { assistantChoices, shouldAssist, prepareAssistance, observeAssistant, applyObservation } from "../lib/normal-assist.mjs";

const catalog = [{id:"codex", models:["gpt-6.3-astra","gpt-6.2-sol","gpt-6.1-sol","gpt-6.1-terra","gpt-6-luna","unlisted-sol"]},
  {id:"agy",models:["gemini-4-neon","gemini-4-carbon","gemini-4-hydrogen","gemini-helium","gemini-pro-orchestrator","claude-sonnet-5-5","claude-opus-5-5"]},
  {id:"claude",models:["opus","default","sonnet","haiku","claude-haiku-5-5","claude-opus-5-5","claude-sonnet-5-5"]}];
const text = "提取甲馆的预约规则，再撰写开馆公告";
const primary = () => ({workspaceId:"w",activeModel:"gemini-4-neon",activeProvider:"agy",activeEffort:"high",
  nativeSessions:{agy:"existing"},turns:[{role:"user",content:"不应传出的旧消息"}],
  liveRun:{status:"starting",clientRequestId:"request",attemptId:"primary"}});
const eligible = (content, overrides={}, thread={})=>shouldAssist(thread,{autoAssist:true,content,...overrides});

test("a request must be eligible and enabled, with explicit single-model and private context exclusions", () => {
  for (const task of [text, "只用自家模型自动分工，"+text, "开发一个完整网站","设计登录界面，再写测试","Plan and implement the app, then test it"]) assert(eligible(task),task);
  for (const task of ["今天星期几？","介绍一下模型","不要自动分工，"+text,"只用主模型"+text,"Do not delegate. "+text,
    text+"\n[[私人笔记]]","这是机密。"+text,"password=value "+text,"/review "+text]) assert(!eligible(task),task);
  for (const patch of [{autoAssist:false},{autoAssist:undefined},{autoAssist:"yes"},{quotedTurn:{id:"q"}},{attachments:[{}]},{knowledgeRefs:["x"]}]) {
    assert(!eligible(text,patch));
  }
  for (const scope of [{workflow:{}},{compareGroupId:"g"},{worktreePath:"x"},{goal:{status:"running"}}]) assert(!eligible(text,{},scope));
});

test("only available role models distinct from the main model are picked", () => {
  const choices=assistantChoices(catalog,"codex","gpt-6.1-sol");
  assert.equal(choices.get("coding").model,"gpt-6.2-sol");
  assert.equal(choices.get("review").model,"gpt-6.2-sol");
  assert.equal(choices.get("decision").model,"gpt-6.3-astra");
  assert.equal(choices.get("visual").model,"gpt-6.1-terra");
  assert.equal(choices.get("extract").model,"gpt-6-luna");
  assert.equal(assistantChoices([{id:"codex",models:["gpt-6-luna","fake-sol"] }],"codex","gpt-6-luna").size,0);
});

function simulate(answers,main=primary()) {
  const calls=[];
  return prepareAssistance(main,text,catalog,()=>{},undefined,async (t,prompt,provider,model,effort,sync)=>{
    assert.deepEqual(t.nativeSessions,{});
    assert.deepEqual(t.turns,[]);
    assert(!prompt.includes("不应传出的旧消息"));
    calls.push({prompt,provider,model,effort});
    const reply=answers[calls.length-1];
    if (typeof reply==="function") return reply(t.liveRun,sync);
    t.liveRun.status="completed";
    t.liveRun.items=[{type:"agentMessage",text:reply}];
  }).then(result=>({result,calls,main}));
}
test("selected AGY lead chooses ordered roles and gets both drafts without sharing its session", async () => {
  const {result,calls,main}=await simulate(['```json\n{"roles":["extract","visual"]}\n```',"事实A","草稿B"]);
  assert.deepEqual(calls.map(c=>[c.provider,c.model]),[["agy","gemini-4-neon"],["agy","gemini-4-hydrogen"],["agy","gemini-helium"]]);
  assert.equal(calls[0].effort,"high");
  assert(calls[2].prompt.includes("事实A"));
  assert(result.includes("事实A") && result.includes("草稿B"));
  assert.deepEqual(main.nativeSessions,{agy:"existing"});
  assert(!JSON.stringify(main.liveRun).includes("事实A"));
});
test("an empty, invalid, repeated, unknown or excessive role plan cannot dispatch helpers",async()=>{
  for(const plan of ['{"roles":[]}',"invalid",'{"roles":["__proto__"]}','{"roles":["extract","extract"]}',
    '{"roles":["extract","review","coding"]}','{"roles":[{"model":"arbitrary"}]}']){
    const {calls,result}=await simulate([plan]);
    assert.equal(calls.length,1);
    assert.equal(result,"");
  }
});
test("a definitively failed or unusable result cannot masquerade as a draft",async()=>{
  for(const failure of [
    r=>{r.status="failed";r.items=[{type:"agentMessage",text:"false success"}];},
    r=>{r.submittedAt="now";throw Object.assign(Error("rejected"),{definitive:true});},
    "password=value",
  ]){
    const {main,result}=await simulate(['{"roles":["extract"]}',failure]);
    assert.equal(main.liveRun.status,"starting");
    assert(!main.liveRun.assistantRun);
    assert.equal(result,"");
  }
});
test("lost child receipt holds the parent, observation never launches or completes the main task",async()=>{
  const {main,calls}=await simulate(['{"roles":["extract","visual"]}',(r,sync)=>{
    Object.assign(r,{threadId:"child",submittedAt:"now"});sync();throw Error("lost");
  }]);
  assert.equal(calls.length,2);
  const run=main.liveRun;
  assert.equal(run.status,"unknown");
  assert.equal(run.assistantRun.threadId,"child");
  assert(!applyObservation(run,{attemptId:"wrong",status:"completed"}));
  const checked=await observeAssistant(structuredClone(run),async t=>{
    assert.equal(t.liveRun.threadId,"child");
    assert.equal(t.liveRun.attemptId,run.stages[1].attemptId);
    Object.assign(t.liveRun,{status:"completed",turnId:"found",outcomeUnknown:false});
    return true;
  });
  assert(applyObservation(run,checked));
  assert.equal(run.status,"failed");
  assert.equal(main.turns.length,1);
  assert(!run.assistantRun);
});

test("mixed catalogues, aliases and missing options never route across vendors or CLIs",()=>{
  for(const [provider,lead,prefix] of [
    ["codex","gpt-6.3-astra","gpt-"],["agy","gemini-4-carbon","gemini-"],
    ["agy","claude-opus-5-5","claude-"],["claude","opus","claude-"],["claude","default","claude-"]]){
    const choices=assistantChoices(catalog,provider,lead);
    assert(choices.size>0);
    for(const option of choices.values()){
      assert.equal(option.provider,provider);
      assert(option.model.startsWith(prefix));
      assert.notEqual(option.model,lead);
      assert(!option.model.includes("orchestrator"));
      if(lead==="opus")assert(!option.model.includes("opus"));
    }
  }
  const mixed=[...catalog.filter(c=>c.id!=="agy"),{id:"agy",models:["gemini-4-neon","claude-sonnet-5-5","gemini-pro-orchestrator"]}];
  assert.equal(assistantChoices(mixed,"agy","gemini-4-neon").size,0);
  assert.equal(assistantChoices(mixed,"agy","gemini-pro-orchestrator").size,0);
  assert.equal(assistantChoices(mixed,"agy","gemini-helium").size,0);
  assert.equal(assistantChoices(mixed,"other","default").size,0);
});

test("summary stages report child progress without publishing drafts or replacing the lead", async () => {
  const thread = primary(), snapshots = [];
  await prepareAssistance(thread,text,catalog,()=>snapshots.push(structuredClone(thread.liveRun)),undefined,
    async ({liveRun:child},prompt,provider,model,effort,sync)=>{
      Object.assign(child,{status:"running",turnId:"child",waitingForSlot:true,items:[{type:"agentMessage",text:"hidden draft"}]});
      sync();
      child.waitingForSlot=false;
      child.connectionError="hidden diagnostics";
      sync();
      child.connectionError=null;
      sync();
      child.status="completed";
      child.items[0].text='{"roles":[]}';
    });
  assert.deepEqual(snapshots.map(r=>r.stages[0].phase),["starting","queued","syncing","running",undefined]);
  assert(snapshots.every(r=>r.status==="starting" && !r.turnId && !JSON.stringify(r).includes("hidden")));
  assert.equal(thread.liveRun.stages[0].status,"completed");
});

test("requests depending on local files go straight to the lead, preserving explicit delegation", () => {
  const local = "先读取 /srv/demo/config.yaml 并检查日志，再修改配置并运行验证";
  for (const request of [local, "查阅目录 /data/apps/current/，复核测试，输出结果", "Read /var/log/demo.log, then analyze and fix it"]) {
    assert.equal(eligible(request),false,request);
  }
  for (const request of ["自动分工，"+local,"多模型协作，"+local,"分析 https://example.org/news/latest 并编写摘要","设计 /api/v1/orders 的接口，再写测试"]) {
    assert.equal(eligible(request),true,request);
  }
  assert(!eligible("不要自动分工，"+local));
  assert(!eligible("自动分工，"+local,{attachments:[{}]}));
});
