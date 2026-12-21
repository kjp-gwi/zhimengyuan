import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {initialize,createSqliteStore} from '../lib/sqlite-store.mjs';
import {detachTracking,runChecks, update, overview, inspect, createToday} from '../lib/today.mjs';
const now=Date.UTC(2026,11,16,6);
const source={at:now,oa:{ok:false,at:now,code:'REDIRECT_UNVERIFIED'},business:{at:now,office:{open:2,due:1,inbox:6,unknown:1,mailAt:now,mailState:'ok',private:'never'}}};
const data=()=>({workspaces:[],threads:[{id:'t',title:'交付',turns:[],liveRun:{status:'running'}}]});
const input={action:'save',id:'t',owner:'本人',mode:'managed',minutes:15,next:'核对原单',rev:0};
test('a timeout blocks retry across restart and stale edits; paused and archived work is not resumed', t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workday-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'s.db');initialize(file,data());
 let db=createSqliteStore({file}),d=db.readStore();
 update(d,input,now,source);db.writeStore(d);db.close();
 db=createSqliteStore({file});d=db.readStore();const old=d.threads[0];old.liveRun.status='unknown';
 assert.ok(runChecks(d,now+960000,source));
 db.writeStore(d);db.close();db=createSqliteStore({file});d=db.readStore();
 assert.equal(d.workday.jobs[0].state,'unknown');
 assert.throws(()=>update(d,input,now,source));
 assert.throws(()=>update(d,{...input,rev:d.workday.rev},now,source));
 assert.equal(runChecks(d,now+2e6,source),false);
 assert.equal(d.threads[0].turns.length,0);
 update(d,{id:'t',action:'pause',rev:d.workday.rev},now,source);
 assert.equal(runChecks(d,now+3e6,source),false);
 assert.throws(()=>update(d,{id:'t',action:'resume',rev:d.workday.rev},now,source));
 db.close();
});
test('external business data cannot influence health, suggestions or tracking',()=>{
 const clean={at:now,business:{at:now}};
 const a=data(), b=data();
 update(a,input,now,source);update(b,input,now,clean);
 a.workday.jobs[0].alerts=["obsolete"];a.workday.jobs[0].stamp="obsolete";
 assert.deepEqual(overview(a,source,now),overview(b,clean,now));
 assert.deepEqual(inspect(source,now).nodes.find(n=>n.key==='business').services.map(x=>x.id),['commercial-hermes-control','zhimengyuanwebui-archive']);
 assert.equal(inspect(source,now+800000).fresh,false);
});
test('manual checks only on demand, wait is read-only, managed drafts stop after archiving',()=>{
 const d=data();update(d,{...input,mode:'command'},now,source);
 assert.equal(runChecks(d,now+1e6,source),false);
 update(d,{...input,rev:d.workday.rev},now,source);
 d.threads[0].liveRun.status='completed';assert.ok(runChecks(d,now+1e6,source));
 assert.ok(d.workday.jobs[0].draft);const a=JSON.stringify(d);
 assert.equal(runChecks(d,now+1e6,source),false);assert.equal(JSON.stringify(d),a);
 d.threads[0].archived=true;assert.equal(runChecks(d,now+2e6,source),false);
 assert.equal(overview(d,source,now).jobs.length,0);
});
test('deny unauthenticated reads and cross-site changes before touching data', async()=>{
 let calls=0;const result=()=>({writeHead(s){this.status=s},end(){}});
 for(const [method,auth,headers,expected] of [['GET',false,{},403],['POST',true,{'sec-fetch-site':'cross-site','x-workday':'1'},403],['POST',true,{},403]]){
  const routes=createToday({authorized:()=>auth,readStore(){calls++}}),res=result();
  await routes.handle({method,headers},res);assert.equal(res.status,expected);
 }
 assert.equal(calls,0);
});
test('resuming a tracking check restores its draft only after a new read',()=>{
 const d=data();d.threads[0].liveRun.status='completed';
 update(d,input,now,source);
 const j=d.workday.jobs[0];assert.ok(j.draft);
 update(d,{id:'t',action:'pause',rev:1},now+1,source);assert.equal(j.draft,'');
 update(d,{id:'t',action:'resume',rev:2},now+2,source);assert.ok(j.draft);
});
test('weekly research has a Shanghai Monday boundary, counterexamples, a single selection and no model dispatch',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workday-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'s.db');initialize(file,data());
 let db=createSqliteStore({file}),d=db.readStore();
 const current=overview(d,source,now);
 assert.equal(current.week,'2026-12-14');
 assert.equal(current.studies.length,4);assert.ok(current.studies.every(r=>r.trial&&r.stop&&r.against));
 assert.equal(overview(d,null,Date.UTC(2026,11,20,15,59)).week,'2026-12-14');
 assert.equal(overview(d,null,Date.UTC(2026,11,20,16)).week,'2026-12-21');
 const op=(i,choice="accept")=>({action:'decide',id:current.studies[i].id,choice,rev:d.workday?.rev||0,
   fingerprint:current.studies[i].fingerprint,note:"无独立请求，先不推断需求"});
 assert.throws(()=>update(d,{...op(0),fingerprint:"outdated"},now,null),/依据已变化/);
 const b=op(0);update(d,b,now,source);db.writeStore(d);db.close();
 db=createSqliteStore({file});d=db.readStore();
 assert.throws(()=>update(d,b,now,source));
 assert.throws(()=>update(d,op(0),now,source));
 assert.throws(()=>update(d,op(1),now,source));
 update(d,op(0,"withdraw"),now,source);
 update(d,op(1),now,source);update(d,op(2,"reject"),now,source);
 assert.equal(d.workday.decisions.length,4);assert.deepEqual(d.threads,data().threads);db.close();
});
test('stale draft vanishes while the underlying run is active again',()=>{
 const d=data();d.threads[0].liveRun.status='completed';update(d,input,now,source);
 assert.ok(overview(d,source,now).jobs[0].draft);
 d.threads[0].liveRun.status='running';assert.equal(overview(d,source,now).jobs[0].draft,'');
});
test('archiving pauses the tracker even when an incoming update later unarchives the thread',()=>{
 const d=data();update(d,input,now,source);
 detachTracking(d,'t',false,now+1);
 assert.equal(runChecks(d,now+1e6,source),false);
 assert.equal(d.workday.jobs[0].state,'paused');
 detachTracking(d,'t',true);assert.equal(d.workday.jobs.length,0);assert.equal(d.workday.log.length,0);
});
test('delayed response needs a receipt before closing unknown; the same source is never submitted',()=>{
 const d=data();update(d,input,now,source);
 d.threads[0].liveRun.status='timeout';runChecks(d,now+1e6,source);
 d.threads[0].liveRun.status='completed';
 const b={id:'t',rev:d.workday.rev,action:'reconcile'};
 assert.throws(()=>update(d,b,now+2e6,source));
 update(d,{...b,note:'已在原系统看见该笔回执'},now+2e6,source);
 assert.equal(d.workday.jobs[0].state,'closed');assert.equal(d.threads[0].turns.length,0);
});
test('stale Remote watch does not declare an outage',()=>{
 const input=()=>({...source,
   remote:{at:now,version:'2.24.0',watch:{at:now-301000,ok:true},services:{'zhimengyuan':true,'remote-local-watchdog.timer':true}}});
 const r=inspect(input(),now);
 assert.equal(r.nodes.find(n=>n.key==='remote').ok,null);
 const current=input();current.remote.watch={at:now,ok:false};
 assert.equal(inspect(current,now).nodes.find(n=>n.key==='remote').ok,false);
});

test("arrival uses Shanghai mornings and evenings, once per period across sessions", async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"arrival-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,"s.db");initialize(file,data());
  const {Readable}=await import('node:stream');
  let db=createSqliteStore({file}),clock;
  t.after(()=>db.close());
  const reads=()=>db.readStore();
  const route=createToday({readStore:reads,writeStore:d=>db.writeStore(d),authorized:()=>true,
    source:()=>{throw Error("arrival does not need business data")},clock:()=>clock});
  async function arrive(when){
    clock=Date.parse(when+"+08:00");
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({action:"arrival"}))]),{method:"POST",headers:{"x-workday":"1"}});
    let body;
    await route.handle(req,{writeHead(code){assert.equal(code,200)},end(s){body=JSON.parse(s)}});
    return body.open;
  }
  assert.equal(await arrive("2026-12-16T05:59:59"),false);
  assert.deepEqual(await Promise.all([arrive("2026-12-16T06:00:00"),arrive("2026-12-16T06:00:00")]),[true,false]);
  db.close();db=createSqliteStore({file});
  for(const hh of ["11:59:59","12:00:00","19:59:59"])assert.equal(await arrive("2026-12-16T"+hh),false);
  assert.equal(await arrive("2026-12-16T20:00:00"),true);
  assert.equal(await arrive("2026-12-16T23:59:59"),false);
  assert.equal(await arrive("2026-12-17T00:00:00"),false);
  assert.equal(await arrive("2026-12-17T10:15:00"),true);
  const d=reads();assert.equal(d.workday.rev,0);assert.deepEqual(d.workday.jobs,[]);
  assert.deepEqual(d.workday.decisions,[]);assert.equal(d.threads.length,1);
});

test("custom workday windows persist across devices and midnight without repeating a claim", async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"workday-schedule-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,"s.db");
  const seed=data();
  seed.workday={jobs:[],log:[],rev:0,decisions:[],lastArrival:"2026-12-16/am"};
  initialize(file,seed);
  const {Readable}=await import("node:stream");
  let db=createSqliteStore({file}),clock=now;
  t.after(()=>db.close());
  const route=createToday({readStore:()=>db.readStore(),writeStore:d=>db.writeStore(d),
    authorized:()=>true,source:()=>source,clock:()=>clock});
  async function request(body,expected=200){
    const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),
      {method:body?"POST":"GET",headers:{"x-workday":"1"}});
    let result;
    await route.handle(req,{writeHead(code){assert.equal(code,expected)},end(s){result=JSON.parse(s)}});
    return result;
  }
  async function arrive(day,time){
    clock=Date.parse("2026-12-"+day+"T"+time+":00+08:00");
    return (await request({action:"arrival"})).open;
  }
  const defaults=[{enabled:true,start:"06:00",end:"12:00"},{enabled:true,start:"20:00",end:"00:00"}];
  assert.deepEqual((await request()).schedule,defaults);
  const am={enabled:true,start:"07:35",end:"10:25"},pm={enabled:true,start:"21:05",end:"01:15"};
  const save=(schedule,rev,expected=200)=>request({action:"schedule",rev,schedule},expected);
  const stored=await save([am,pm],0);
  assert.equal(stored.rev,1);
  db.close();db=createSqliteStore({file});
  assert.deepEqual((await request()).schedule,[am,pm]);
  await save(defaults,0,409);
  assert.equal(await arrive(16,"07:35"),false);
  assert.equal(await arrive(16,"21:04"),false);
  assert.equal(await arrive(16,"21:05"),true);
  assert.equal(await arrive(17,"00:30"),false);
  assert.equal(await arrive(17,"07:34"),false);
  assert.equal(await arrive(17,"07:35"),true);
  assert.equal(await arrive(17,"07:36"),false);
  assert.equal(await arrive(18,"10:25"),false);
  await save([{...am,enabled:false},{...pm,enabled:false}],1);
  assert.equal(await arrive(18,"21:05"),false);
  assert.equal(await arrive(19,"08:00"),false);
  await save([am,{...pm,enabled:false}],2);
  assert.equal(await arrive(19,"08:05"),true);
  assert.equal(await arrive(19,"22:00"),false);
  await save(defaults,3);
  assert.equal(await arrive(19,"22:05"),true);
  const final=db.readStore();
  assert.equal(final.workday.rev,4);
  assert.deepEqual(final.workday.jobs,[]);
  assert.deepEqual(final.workday.decisions,[]);
});

test("invalid, zero length and overlapping reminders are rejected without changing settings",()=>{
  const d=data(), a={enabled:true,start:"06:00",end:"11:00"},b={enabled:true,start:"20:00",end:"00:00"};
  update(d,{action:"schedule",rev:0,schedule:[a,b]},now,source);
  const before=JSON.stringify(d);
  for(const schedule of [null,[],[a],[a,b,b],[a,null],...[{start:"6:00"},{start:"24:00"},{end:"10:60"},
    {enabled:1},{end:"20:00"},{start:"10:59"},{end:"07:01"},{start:"06:15",end:"06:30"}].map(x=>[a,{...b,...x}])]){
    assert.throws(()=>update(d,{action:"schedule",rev:1,schedule},now,source),e=>e.codeForUser===400);
    assert.equal(JSON.stringify(d),before);
  }
  update(d,{action:"schedule",rev:1,schedule:[a,{...b,start:"11:00"}]},now,source);
  assert.equal(d.workday.rev,2);
});


test("Today hands off only after close and restores its existing contents and focus", async () => {
  const {initToday} = await import("../public/js/today.js");
  const previous = globalThis.document;
  const nodes = {};
  const make = () => ({dataset:{},append(){},replaceChildren(){this.cleared=true;},setAttribute(){},
    focus(){doc.activeElement=this;},addEventListener(type,fn){(this.listeners ||= {})[type]=fn;}});
  const doc = {hidden:true,activeElement:null,createElement:make,addEventListener(){},getElementById:id=>nodes[id]};
  for(const id of ["workday", "workday-open", "workday-mobile", "insights-open-btn"])nodes[id]=make();
  const dlg=nodes.workday, body=make(), status=make(), nav=make(), close=make(), refresh=make();
  const settings=make(), sections=[];
  nav.append=button=>sections.push(button.dataset.key);
  dlg.querySelector=s=>({".wd-body":body,"[role=status]":status,nav,'header [data-key="schedule"]':settings,".wd-close":close,".wd-refresh":refresh})[s];
  dlg.showModal=()=>{assert.equal(reviewOpen,false);dlg.open=true;};
  // Native close is asynchronous: the handoff must wait for its event.
  dlg.close=()=>{dlg.open=false;};
  let reviewOpen=false, dismiss, calls=0;
  globalThis.document=doc;
  try {
    initToday({api:()=>new Promise(()=>{}),closeMenu(){},openInsights(opener,callback){
      assert.equal(dlg.open,false);calls++;reviewOpen=true;dismiss=callback;
    }});
    assert.deepEqual(sections,["now","track","ideas","ops"]);
    assert.equal(typeof settings.onclick,"function");
    nodes["workday-open"].onclick({currentTarget:nodes["workday-open"]});
    body.cleared=false;
    nodes["insights-open-btn"].onclick();
    assert.equal(calls,0);
    dlg.listeners.close();
    assert.equal(calls,1);
    reviewOpen=false;dismiss();
    assert.equal(dlg.open,true);
    assert.equal(body.cleared,false);
    assert.equal(doc.activeElement,nodes["insights-open-btn"]);
    dlg.close();dlg.listeners.close();
    assert.equal(doc.activeElement,nodes["workday-open"]);
  } finally { globalThis.document=previous; }
});

test("only validated monitor facts generate operational alerts",()=>{
 const src={...source,oa:{at:now,ok:true,code:'200'},erp:{at:now,crm:false,oa:true,bip:null,debug:'private-error'},
   monitor:{at:now,gateway:true,ownership:true,jobs:3,failed:1,pending:false,issues:2,raw:'private-error'}};
 const facts=inspect(src,now);
 assert.equal(facts.monitor.failed,1);
 assert.ok(!JSON.stringify(facts).includes('private-error'));
 const d=data();update(d,input,now,src);
 assert.ok(d.workday.jobs[0].alerts.includes("个人定时任务异常"));
 assert.deepEqual(facts,inspect({at:now,business:{at:now},monitor:src.monitor},now));
 assert.equal(inspect({...src,monitor:{...src.monitor,failed:4}},now).monitor,null);
 assert.equal(inspect(src,now+780000).monitor,null);
});
test("an idle minute tick checks only the workday record, then rechecks a due job inside the write snapshot",()=>{
 const d=data();update(d,input,now,source);
 let reads=0,writes=0;
 const day=createToday({readStore:()=>{reads++;return d},writeStore:()=>writes++,clock:()=>now,source:()=>source,
    readWorkday:()=>structuredClone(d.workday)});
 day.tick();assert.equal(reads,0);
 d.workday.jobs[0].checkAt=now;
 day.tick();assert.equal(reads,1);assert.equal(writes,1);
});

test("the handoff view is workspace-local and opening a queued task only navigates", async t=>{
  const {JSDOM}=await import("jsdom");
  const {initToday}=await import("../public/js/today.js");
  const dom=new JSDOM(`<dialog id="workday"><header><button data-key="schedule"></button></header>
    <nav></nav><div class="wd-body"></div><span role="status"></span>
    <button class="wd-close"></button><button class="wd-refresh"></button></dialog>
    <button id="insights-open-btn"></button><button id="workday-open"></button><button id="workday-mobile"></button>`,
    {url:"https://example.test/"});
  for(const key of ["document","Option","location","localStorage"]){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value:dom.window[key]});
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
  }
  const dlg=document.querySelector("dialog"), reads=[], visits=[];
  dlg.showModal=()=>{dlg.open=true};
  dlg.close=()=>{dlg.open=false;dlg.dispatchEvent(new dom.window.Event("close"))};
  t.after(()=>{dlg.close();dom.window.close()});
  const task={id:"a",workspaceId:"w",title:"核对原尝试",liveRun:{status:"interrupted",outcomeUnknown:true,attemptId:"sample-1"},
    queuedTurns:[{content:"第一步"},{content:"第二步"}]};
  initToday({api:async(path,opts)=>{reads.push([path,opts]);return overview(data(),source,now)},
    threadId:()=>"x",selectThread:id=>visits.push(id),trialContext:()=>({workspace:"w",threads:[task,
      {...task,workspaceId:"other",title:"别处"},{...task,archived:true,title:"已归档"}]})});
  document.querySelector("#workday-open").click();
  await new Promise(resolve=>setImmediate(resolve));
  document.querySelector('[data-key="desk"]').click();
  const root=document.querySelector(".wd-body");
  assert.match(root.textContent,/sample-1/);
  const filter=root.querySelector("#wd-desk");
  filter.value="在排队";filter.onchange();
  assert.match(root.textContent,/等第 1 条结束/);
  assert.doesNotMatch(root.textContent,/别处|已归档/);
  root.querySelector(".wd-card button").click();
  assert.deepEqual(visits,["a"]);
  assert.deepEqual(reads,[["/api/today",{}]]);
});
