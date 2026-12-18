import test from "node:test";
import assert from "node:assert/strict";
import { reconcileReplies } from "../lib/queued-replies.mjs";

const date = t => new Date(t*1000).toISOString();
const thread = () => ({
  nativeSessions:{claude:"c"},
  liveRun:{status:"completed",provider:"claude",threadId:"other",turnId:"new",acceptedAt:date(1),completedAt:date(5)},
  turns:[...["a","b"].map((content,i)=>({role:"user",provider:"claude",executorQueued:true,content,queueId:content,createdAt:date(i+2)})),
    {role:"assistant",id:"parent",provider:"claude",nativeThreadId:"c",createdAt:date(5)},
    {role:"user",id:"new",content:"next",createdAt:date(10)}],
});
const reply = (id,status) => ({id,status,createdAt:6,items:[
  {type:"userMessage",content:[{type:"text",text:id}]},{type:"agentMessage",text:"reply "+id}
]});
const parent = reply("parent","completed");

test("track both inherited follow-ups and import only completed responses exactly once",()=>{
  const t=thread(), n={id:"c",turns:[parent,reply("a","inProgress")]};
  assert.ok(reconcileReplies(t,n,"parent"));
  assert.equal(t.turns[0].followupStatus,"inProgress");
  assert.equal(t.turns.length,4);
  n.turns[1].status="completed";
  n.turns.push(reply("b","completed"));
  assert.ok(reconcileReplies(t,n,"parent"));
  assert.equal(reconcileReplies(t,n,"parent"),false);
  assert.equal(t.turns.at(-1).id,"new");
  assert.deepEqual(t.turns.slice(3,5).map(r=>r.content),["reply a","reply b"]);
});
test("never attach an unrelated result or treat an unknown outcome as complete",()=>{
  for(const n of [{id:"other",turns:[parent,reply("a","completed")]},{id:"c",turns:[reply("a","completed")]},
    {id:"c",turns:[parent,reply("b","completed")]}]) assert.equal(reconcileReplies(thread(),n,"parent"),false);
  const t=thread();
  reconcileReplies(t,{id:"c",turns:[parent,{...reply("a","failed"),outcomeUnknown:true}]},"parent");
  assert.equal(t.turns[0].followupStatus,"unknown");
  assert.equal(t.turns.length,4);
});
