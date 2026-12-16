import { normalizeSummary } from "../backend/deployment.mjs";
import {review,decide} from "./workday-review.mjs";
import fs from "node:fs";
import { readJsonBody, sendJson } from "./http-utils.mjs";
import { buildInsights } from "./insights.mjs";

const MIN = 60000;
const modes = ["command","continuous","proactive","managed"];
const busy = new Set(["starting","running","queued","planning"]);
const held = new Set(["paused","cancelled","canceled","stopped","cancel_requested"]);
const uncertain = new Set(["unknown","interrupted","timeout","timed_out"]);
const names = {main:"主实例",remote:"远端",business:"商业实例"};
const expected = {main:["zhimengyuan","zhimengyuan-executor","zhimengyuan-gateway","hermes-feishu","hermes-orchestrator"],
  business:["commercial-hermes-control","zhishi","zhimengyuanwebui-archive"],remote:["zhimengyuan","remote-local-watchdog.timer"]};
const validAt = (r,t,ttl=12*MIN) => Number.isSafeInteger(r?.at) && r.at <= t+MIN && t-r.at <= ttl;
const count = n => Number.isSafeInteger(n) && n>=0 ? n : null;
const ver = v => typeof v==="string" && /^[a-z0-9.-]{1,32}$/i.test(v) ? v : null;
const text = (v,n) => typeof v==="string" ? v.trim().slice(0,n) : "";
const requireOk = (condition,msg="信息不完整",code=400) => {
  if (!condition) throw Object.assign(new Error(msg),{codeForUser:code});
};

export function inspect(src,now) {
  const s=src || {};
  const fresh = validAt(s,now);
  const nodes=Object.entries(names).map(([key,name])=>{
    const r=s[key], current=fresh && validAt(r,now);
    const snap=r?.snapshot;
    const watch=key!=="remote" ? true :
      validAt(r?.watch,now,5*MIN) && typeof r.watch.ok==="boolean" ? r.watch.ok : null;
    const services=expected[key].map(id=>({id,ok:current && typeof r.services?.[id]==="boolean" ? r.services[id] : null}));
    const ok = !current ? null : watch===false || services.some(x=>x.ok===false) ? false :
      !ver(r.version) || watch===null || services.some(x=>x.ok===null) ? null : true;
    return {key,name,ok,services,version:ver(r?.version),build:ver(r?.build),at:count(r?.at),
      zhishi:ver(r?.zhishi),backupAt:count(snap?.at),
      backup:current && validAt(snap,now,27*60*MIN) && typeof snap.ok==="boolean" ? snap.ok : null};
  });
  const o = s.business?.office;
  const mailAt=count(o?.mailAt);
  const mailState=count(o?.inbox)===null ? "off" : o.mailState==="failed" ? "failed" :
    o.mailState!=="ok" || !mailAt || mailAt>now+MIN ? "unknown" : now-mailAt>40*MIN ? "stale" : "ok";
  const office = fresh && validAt(s.business,now) && o && ["open","due","unknown"].every(k=>count(o[k])!=null) && o.due<=o.open
    ? {open:o.open,due:o.due,unknown:o.unknown,mailState,mailAt:mailState==="off"?null:mailAt,inbox:mailState==="ok"?o.inbox:null,checked:s.officeChecked===true} : null;
  const a=s.audit,h=s.hermes;
  const audit=fresh && validAt(a,now,27*60*MIN) && Array.isArray(a.failed) && typeof a.ok==="boolean"
    ? {ok:a.ok,at:a.at,failed:a.failed.map(ver).filter(Boolean),drift:count(a.drift)} : null;
  const oa=fresh && validAt(s.oa,now) ? {at:s.oa.at,ok:s.oa.ok===true && s.oa.code==="200",
    code:ver(s.oa.code?.replaceAll?.("_","-"))} : null;
  const bool = value=>typeof value==="boolean" ? value : null;
  const m=s.monitor, e=s.erp;
  const monitor=fresh && validAt(m,now) && [m.jobs,m.failed,m.issues].every(n=>count(n)!=null) && m.failed<=m.jobs
    ? {at:m.at, gateway:bool(m.gateway),ownership:bool(m.ownership),jobs:m.jobs,failed:m.failed,
       issues:m.issues,pending:bool(m.pending)} : null;
  const erp=fresh && validAt(e,now,40*MIN) ? {at:e.at,crm:bool(e.crm),oa:bool(e.oa),bip:bool(e.bip)} : null;
  return {nodes,office,audit,oa,monitor,erp,at:count(s.at),fresh,
    hermes:fresh && h?.ok===true ? {version:ver(h.version),live:count(h.liveRuns),reserve:count(h.pinReserve)} : null};
}

// The landing panel and proactive trackers use the same evidence and expiry rules.
export function operationalAlerts(facts) {
  const alerts=[];
  const m=facts.monitor;
  if(!m)alerts.push("个人助手巡检待核对");
  else {
    if(!m.gateway)alerts.push("个人助手网关待核对");
    if(!m.ownership)alerts.push("个人助手数据库属主待核对");
    if(m.failed)alerts.push("个人定时任务异常");
    if(m.pending)alerts.push("执行器正在等待恢复核验");
    if(m.issues)alerts.push("巡检发现异常");
  }
  for(const source of ["crm","oa","bip"]){
    const ok=facts.erp?.[source];
    if(!ok)alerts.push(source.toUpperCase()+(ok===false?" 同步异常":" 同步待核对"));
  }
  if(!facts.hermes)alerts.push("编排器待核对");
  if(!facts.audit?.ok || facts.audit.drift!==0)alerts.push("系统巡检待核对");
  for(const n of facts.nodes){
    if(!n.ok)alerts.push(n.name+"服务待核对");
    if(!n.backup)alerts.push(n.name+"快照待核对");
  }
  return alerts;
}

const statuses = t => [t.liveRun?.status,t.goal?.status,t.workflow?.status].filter(Boolean);
const blocked=t=>statuses(t).some(s=>held.has(s));
const unclear=t=>statuses(t).some(s=>uncertain.has(s));
const running=t=>statuses(t).some(s=>busy.has(s)) || !!t.queuedTurns?.length;
function history(w,id,action,at,note=""){
  w.log=[{id,action,at,note},...w.log].slice(0,200);
}
function sample(w,j,t,now,facts){
  const prev=j.state;
  const alerts=[];
  if (unclear(t)) { j.state="unknown"; alerts.push("原执行结果未知，先查原单，禁止重发"); }
  else if (blocked(t)) {j.state="paused";alerts.push("原任务暂停或取消");}
  else if (running(t)) j.state="running";
  else if (statuses(t).includes("failed") || t.delivery?.status==="rejected") {j.state="review"; alerts.push("执行失败或已退回，先查原因");}
  else if (j.waiting) j.state="waiting";
  else j.state="review";
  if (j.due && now>=j.due) alerts.push("已到最晚行动时间");
  if (j.mode==="proactive" || j.mode==="managed"){
    if (!facts.oa?.ok) alerts.push("OA 来源未核实");
    if (!facts.office) alerts.push("执事数据不可用");
    else if (facts.office.unknown) alerts.push("执事有待回读事项");
    if (facts.office && !["ok","off"].includes(facts.office.mailState)) alerts.push("邮箱完整同步待核实");
    alerts.push(...operationalAlerts(facts));
  }
  const turn=t.liveRun?.turnId || t.turns?.at(-1)?.id;
  const stamp=[j.state,turn,t.delivery?.status,alerts.join("|"),j.next].join("/");
  if (j.stamp!==stamp) {
    history(w,j.id,"check",now,j.state);
    j.draft=j.mode==="managed" && !["unknown","paused","running"].includes(j.state)
      ? "只读核对当前对话的办理依据。下一步："+j.next+"。列出来源、证据和缺口。未知先查，禁止提交、外发或重复执行。" : "";
    j.stamp=stamp;
  }
  j.alerts=alerts;
  j.last=now;
  j.checkAt=j.mode==="command" || ["unknown","paused"].includes(j.state) ? null : now+j.minutes*MIN;
  if (j.due>now && j.checkAt) j.checkAt=Math.min(j.checkAt,j.due);
  if (prev!==j.state) j.changed=now;
}

export function detachTracking(d,id,deleted,now=Date.now(),reason="对话归档"){
  const w=d.workday,j=w?.jobs.find(x=>x.id===id);
  if(!j)return;
  if(deleted){
    w.jobs=w.jobs.filter(x=>x.id!==id);
    w.log=w.log.filter(x=>x.id!==id);
  } else {
    if(["paused","closed"].includes(j.state))return;
    j.beforePause=j.state;j.stamp=null;j.state="paused";j.checkAt=null;j.draft="";
    history(w,id,"pause",now,reason);
  }
  w.rev++;
}
export function runChecks(d,now,src){
  const w=d.workday;
  if(!w?.jobs?.length) return false;
  let changed=false;
  const facts=inspect(src,now);
  for (const j of w.jobs){
    const t=d.threads.find(x=>x.id===j.id && !x.archived);
    if(!t || !j.checkAt || j.checkAt>now || ["paused","unknown","closed"].includes(j.state)) continue;
    sample(w,j,t,now,facts);changed=true;
  }
  if(changed) w.rev++;
  return changed;
}

export function update(d,b,now,src){
  const w=d.workday ||= {rev:0,jobs:[],log:[],decisions:[]};
  requireOk(b && b.rev===w.rev,"记录已变化，请刷新。未重做上一次操作。",409);
  if(b.action==="schedule"){
    w.schedule=validateSchedule(b.schedule);
    w.rev++;
    return;
  }
  if(b.action==="decide"){
    const facts=inspect(src,now);
    return decide(w,b,review(buildInsights(d.threads.filter(t=>!t.archived),now),facts,now),now,requireOk);
  }
  const t=d.threads.find(t=>t.id===b.id && !t.archived);
  requireOk(t,"请先选择未归档的对话",404);
  let j=w.jobs.find(x=>x.id===b.id);
  const note=text(b.note,180);
  if (b.action==="save"){
    requireOk(!blocked(t) && !["paused","unknown"].includes(j?.state),"须先核对或解除暂停",409);
    requireOk(modes.includes(b.mode) && [5,15,60,240,1440].includes(b.minutes) && text(b.next,180) && text(b.owner,36));
    requireOk(b.due==null || (Number.isSafeInteger(b.due) && b.due>0 && b.due<8640000000000000));
    if(!j){ j={id:t.id};w.jobs.push(j); }
    Object.assign(j,{mode:b.mode,owner:text(b.owner,36),next:text(b.next,180),minutes:b.minutes,
      waiting:b.waiting===true,due:b.due??null,stamp:null,created:now});
    sample(w,j,t,now,inspect(src,now));
  }else {
    requireOk(j,"跟踪记录不存在",404);
    switch(b.action){
      case "pause":
        requireOk(!["paused","closed"].includes(j.state));
        return detachTracking(d,t.id,false,now,"");
      case "resume":
        requireOk(j.state==="paused" && j.beforePause!=="unknown" && !blocked(t) && !unclear(t),"原任务待核或仍暂停",409);
        sample(w,j,t,now,inspect(src,now));break;
      case "check":
        requireOk(!["closed","paused","unknown"].includes(j.state),"不可自动重试",409);
        sample(w,j,t,now,inspect(src,now));break;
      case "reconcile":
        requireOk(j.state!=="closed" && (unclear(t) || j.state==="unknown" || (j.state==="paused" && j.beforePause==="unknown")) && note,"请记录原单核对依据");
        j.state="closed";j.checkAt=null;j.draft="";break;
      case "close":
        requireOk(!["unknown","closed"].includes(j.state) && !(j.state==="paused" && j.beforePause==="unknown") && !unclear(t) && note,"请先核对原单并记录依据");
        j.state="closed";j.checkAt=null;j.draft="";break;
      default:requireOk(false);
    }
  }
  history(w,t.id,b.action,now,note);w.rev++;
}

export function overview(d,src,now){
  const threads=d.threads.filter(t=>!t.archived);
  const insight=buildInsights(threads,now);
  const w=d.workday || {jobs:[],rev:0,log:[]};
  const ids=new Map(threads.map(t=>[t.id,t]));
  const jobs=w.jobs.filter(j=>ids.has(j.id)).map(j=>{
    const t=ids.get(j.id);
    const restricted=unclear(t)||blocked(t)||running(t);
    return {...j,title:text(t.title,88),draft:restricted?"":j.draft,originalHeld:blocked(t),originalUnknown:unclear(t),
            overdue:!!j.due && j.due<=now && j.state!=="closed"};
  });
  const facts=inspect(src,now);
  return {rev:w.rev,at:now,jobs,operationalAlerts:operationalAlerts(facts),schedule:w.schedule??defaultSchedule,defaultSchedule,log:w.log.filter(x=>ids.has(x.id)).slice(0,25),facts,
    ...review(insight,facts,now),decisions:w.decisions||[],
    stats:insight.stats,outcomes:insight.outcomes,focus:insight.focus,
    threads:threads.map(t=>({id:t.id,title:text(t.title,88)||"未命名",state:unclear(t)?"unknown":blocked(t)?"paused":running(t)?"running":t.delivery?.status||"idle"}))};
}

function readExamples(){
  // Private, host-local documents are never added to a release or forwarded to a model.
  try {
    const rows=JSON.parse(fs.readFileSync(process.env.WORKDAY_EXAMPLES,"utf8"));
    return rows.slice(0,6).map(x=>({title:text(x.title,90),body:text(x.body,560)}));
  } catch { return []; }
}
function readFacts(){
  try { return normalizeSummary(JSON.parse(fs.readFileSync(process.env.WORKDAY_SUMMARY,"utf8"))); }
  catch { return null; } // A lost collector must never report zero work.
}
const defaultSchedule=[
  {enabled:true,start:"06:00",end:"12:00"},
  {enabled:true,start:"20:00",end:"00:00"},
];
const validTime=s=>typeof s==="string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
const contains=({start,end},time)=>start<end ? start<=time && time<end : time>=start || time<end;
function validateSchedule(input){
  requireOk(Array.isArray(input) && input.length===2,"请设置两个时段，可单独关闭。");
  const slots=input.map(row=>{
    requireOk(typeof row?.enabled==="boolean" && validTime(row.start) && validTime(row.end),"请选择有效时间。");
    requireOk(row.start!==row.end,"开始和结束时间不能相同。");
    return {enabled:row.enabled,start:row.start,end:row.end};
  });
  const [a,b]=slots;
  requireOk(!a.enabled || !b.enabled || (!contains(a,b.start) && !contains(b,a.start)),"两个时段不能重叠。");
  return slots;
}

// A night window belongs to its start date. Claim each slot independently so
// editing the times or opening a second device cannot replay the same reminder.
function claimArrival(readStore,writeStore,now){
  const local=now+8*60*MIN;
  const time=new Date(local).toISOString().slice(11,16);
  const d=readStore();
  const slots=d.workday?.schedule??defaultSchedule;
  const i=slots.findIndex(slot=>slot.enabled && contains(slot,time));
  if(i<0)return false;
  const w=d.workday ||= {rev:0,jobs:[],log:[],decisions:[]};
  const date=new Date(local-(time<slots[i].start ? 86400000 : 0)).toISOString().slice(0,10);
  const period=i===0?"am":"pm";
  const key=date+"/"+period;
  if(w.lastArrival===key || w.arrivals?.[period]>=date)return false;
  const arrivals=w.arrivals ||= {};
  if(/^\d{4}-\d{2}-\d{2}\/(am|pm)$/.test(w.lastArrival)){
    const [last,slot]=w.lastArrival.split("/");
    arrivals[slot]=last;
  }
  arrivals[period]=date;
  w.lastArrival=key;
  writeStore(d);
  return true;
}

export function createToday({readStore,readWorkday,writeStore,authorized,clock=Date.now,source=readFacts,examples=source===readFacts?readExamples:()=>[]}){
  return {
    tick(){
      const now=clock();
      const due=w=>w?.jobs?.some(j=>j.checkAt && j.checkAt<=now);
      if(readWorkday && !due(readWorkday()))return;
      const d=readStore();
      if(due(d.workday) && runChecks(d,now,source()))writeStore(d);
    },
    async handle(req,res){
      if(!authorized(req)) return sendJson(res,403,{error:"请从本人工作台进入"});
      if(req.method!=="GET" && req.method!=="POST") return sendJson(res,405,{error:"方法不支持"});
      const post=req.method==="POST";
      if(post && (req.headers["x-workday"]!=="1" || req.headers["sec-fetch-site"]==="cross-site"))
        return sendJson(res,403,{error:"请在工作台内操作"});
      const b=post ? await readJsonBody(req) : null;
      const now=clock();
      try {
        if(post && b?.action==="arrival")
          return sendJson(res,200,{open:claimArrival(readStore,writeStore,now)});
        const src=source(),d=readStore();
        if(post){update(d,b,now,src);writeStore(d);}
        return sendJson(res,200,{...overview(d,src,now),examples:examples()});
      } catch(e){
        if(e.codeForUser) return sendJson(res,e.codeForUser,{error:e.message});
        if(e.statusCode===409) return sendJson(res,409,{error:"状态已更改，请刷新重新核对"});
        throw e;
      }
    }
  };
}
