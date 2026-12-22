import test from 'node:test';
import assert from 'node:assert/strict';
import {createReports} from '../lib/silence.mjs';

test('silence restarts on a real reply, never on polls or tool chatter', t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1_800_000_000_000});
  const events=[], rows=new Map(), reports=createReports(id=>rows.get(id),r=>events.push(r));
  const a={id:'a',liveRun:{status:'running',attemptId:'1',items:[]}};
  rows.set('a',a);
  reports.observe(a);
  const tick=n=>t.mock.timers.tick(n);
  tick(179999);
  a.liveRun.checkedAt=a.liveRun.lastProgressAt=new Date().toISOString();
  a.liveRun.items.push({type:'commandExecution',output:'private'});
  reports.observe(a);
  assert.equal(events.length,0);
  tick(1);
  assert.equal(events.length,1);
  assert.doesNotMatch(JSON.stringify(events),/private/);
  tick(180000);
  assert.equal(events.length,2);
  tick(5000);
  a.liveRun.items.push({type:'agentMessage',text:'新进度'});
  reports.observe(a);
  assert.deepEqual(reports.current(),[]);
  tick(179999);
  assert.equal(events.length,3);
  tick(1);
  assert.equal(events.length,4);
  a.liveRun.status='failed';
  reports.observe(a);
  tick(180000);
  assert.deepEqual(reports.current(),[]);
});
test('async wait does not claim a process is alive and ends on final reply',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1_800_000_000_000});
  const a={id:'a',liveRun:{status:'completed',provider:'agy'},turns:[{role:'assistant',content:'正在后台推进最终批次，完成后我将立即验收'}]};
  const reports=createReports(()=>a,()=>{});
  reports.observe(a);
  t.mock.timers.tick(180000);
  assert.match(reports.current()[0].text,/后台结果待确认/);
  a.turns.push({id:'async-x',role:'assistant',content:'已完成'});
  reports.observe(a);
  t.mock.timers.tick(180000);
  assert.deepEqual(reports.current(),[]);
});

test('concurrent tasks have independent deadlines and stale callbacks recheck the store',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1_800_000_000_000});
  const a={id:'a',liveRun:{status:'running',provider:'claude',waitingForSlot:true}};
  const b={id:'b',liveRun:{status:'running',hermesRunId:'h',connectionError:'offline'}};
  const reports=createReports(id=>id==='a'?a:b,()=>{});
  reports.observe(a);
  t.mock.timers.tick(1000);
  reports.observe(b);
  t.mock.timers.tick(179000);
  assert.match(reports.current()[0].text,/排队/);
  assert.equal(reports.current().length,1);
  t.mock.timers.tick(1000);
  assert.match(reports.current()[1].text,/连接异常/);
  a.liveRun.status='paused';
  b.liveRun.status='interrupted';
  t.mock.timers.tick(180000);
  assert.deepEqual(reports.current(),[]);
});

test('background survives 15m, rotates to review, stops on confirmation and ignores stale signals',t=>{
  const now=1_800_000_000_000;
  t.mock.timers.enable({apis:['setTimeout','Date'],now});
  const a={id:'a',liveRun:{status:'completed',threadId:'agy:s',turnId:'t',acceptedAt:new Date(now).toISOString()},
    turns:[{id:'t',role:'assistant',content:'Codex CLI 在后台执行，完成后会自动唤醒我进行验收。'}],
    delivery:{status:'pending',turnId:'t'}};
  const reports=createReports(()=>a,()=>{});
  reports.observe(a);
  reports.signal('agy:s','interrupted',now-1);
  reports.signal('agy:other','interrupted',now);
  assert.deepEqual(reports.current(),[]);
  for(let i=1;i<=8;i++){
    t.mock.timers.tick(180000);
    assert.match(reports.current()[0].text,new RegExp('^'+(3*i)+' 分钟'));
  }
  reports.signal('agy:s','interrupted',Date.now());
  const alert=reports.current()[0];
  assert.match(alert.text,/中断/);
  t.mock.timers.tick(180000);
  assert.equal(reports.current()[0],alert);
  a.turns.push({id:'async-x',role:'assistant',content:'施工完成，待验收'});
  reports.observe(a);
  t.mock.timers.tick(180000);
  assert.match(reports.current()[0].text,/待验收/);
  a.delivery.status='confirmed';
  reports.observe(a);
  assert.deepEqual(reports.current(),[]);
});

test('SQLite selects old outstanding promises, not ordinary stale sessions',async t=>{
  const {initialize,createSqliteStore}=await import('../lib/sqlite-store.mjs');
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const dir=mkdtempSync(tmpdir()+'/followup-');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=dir+'/store.sqlite', updatedAt=new Date(Date.now()-7200000).toISOString();
  const threads=['正在后台施工','处理完毕'].map((content,i)=>({id:'t'+i,updatedAt,
    nativeSessions:{agy:'agy:'+i},liveRun:{status:'completed',provider:'agy'},
    turns:[{role:'assistant',content,createdAt:updatedAt}]}));
  initialize(file,{threads,workspaces:[]});
  const store=createSqliteStore({file});
  try {assert.deepEqual(store.readFollowupThreads(Date.now()).map(x=>x.id),['t0']);}
  finally {store.close();}
});
