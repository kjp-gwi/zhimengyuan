import assert from "node:assert/strict";
import test from "node:test";
import { eventFrames, sendFrame } from "../lib/event-window.mjs";

const decode = frame => JSON.parse(frame.split("data: ")[1]);
test("expanded and window subscribers agree on every non-history field and terminal status", () => {
  for (const n of [0,30,31,119,308]) {
    const thread = { id:"a", turns:Array.from({length:n},(_,i)=>({id:i,content:"a".repeat(500)})),
      queuedTurns:[{clientRequestId:"queued"}], deletedQueuedTurns:[{clientRequestId:"deleted"}],
      liveRun:{status:"completed",error:"test"}, delivery:{status:"pending"} };
    const {full,recent} = eventFrames("thread.updated",{thread,threadId:"a"});
    assert.deepEqual(decode(full),{thread,threadId:"a"});
    const value = decode(recent);
    assert.equal(value.threadId,"a");
    assert.deepEqual(value.thread,n<=30?thread:{...thread,turns:thread.turns.slice(-30),turnCount:n,hasMoreTurns:true,turnsLoaded:true});
  }
});
test("stalled event reader is disconnected without dropping a fast reader", () => {
  const slow = { writableLength:0, write(data){this.writableLength+=Buffer.byteLength(data)}, destroy(){this.destroyed=true} };
  let count=0;
  const fast = { writableLength:0,write(){count++} };
  for(let i=0;i<200;i++){
    const frame="汉".repeat(10000);
    sendFrame(slow,frame);
    assert.equal(sendFrame(fast,frame),true);
  }
  assert.equal(slow.destroyed,true);
  assert.ok(slow.writableLength<=1024*1024);
  assert.equal(count,200);
});

import { selectFrame } from "../lib/event-window.mjs";
import { createWindowReader } from "../public/js/event-window.js";
test("repeated windows retain changed metadata, reject gaps and isolate connections", () => {
  const view = {recent:true,reuse:true};
  const read = createWindowReader();
  const turns = Array.from({length:40},(_,id)=>({id,content:"通过"}));
  const frame = status => eventFrames("thread.updated",{thread:{id:"a",turns,status}});
  const first = decode(selectFrame(view,frame("running")));
  read(first).turns[0].content = "local";
  const next = decode(selectFrame(view,frame("completed")));
  assert.equal(next.thread.turns,undefined);
  assert.throws(()=>createWindowReader()(next));
  assert.throws(()=>read({...next,windowKey:"stale"}));
  assert.equal(read(next).status,"completed");
  assert.equal(read(next).turns[0].content,"通过");
  turns.at(-1).content="失败";
  const changed=decode(selectFrame(view,frame("completed")));
  assert.equal(changed.reuseWindow,undefined);
  assert.equal(read(changed).turns.at(-1).content,"失败");
  assert.equal(decode(selectFrame({},frame("completed"))).thread.turns.length,40);
});
