import test from "node:test";
import assert from "node:assert/strict";
import { classifyThreadStatus, matchesStatusFilter } from "../public/js/thread-status.js";
import { overview } from "../lib/today.mjs";
import { buildInsights } from "../lib/insights.mjs";

test("Unread is orthogonal to decisions, verification, and pauses", () => {
  const unread = new Set(["t"]);
  for (const [extra, expected, filter] of [
    [{ delivery:{status:"pending"} }, "review", "attention"],
    [{ delivery:{status:"rejected"} }, "rejected", "attention"],
    [{ delivery:{status:"verified"} }, "verified", "done"],
    [{ liveRun:{status:"paused"} }, "paused", "attention"],
    [{ liveRun:{status:"completed",checkingDelivery:true} }, "checking", "running"],
    [{ liveRun:{status:"completed",deliveryCheck:{id:"d"}} }, "checking", "running"],
    [{ liveRun:{status:"waiting"} }, "waiting", "attention"],
    [{ liveRun:{status:"completed"} }, "done", "done"],
  ]) {
    const row={ id:"t",turnCount:2,...extra };
    assert.equal(classifyThreadStatus(row, unread),expected);
    assert(matchesStatusFilter(row, filter, unread));
    assert(matchesStatusFilter(row,"unread",unread));
    assert(!matchesStatusFilter(row,"unread",new Set()));
    assert.equal(matchesStatusFilter(row,"done",unread),filter==="done");
  }
});

test("Today counts every unique decision, insights retains its three-item preview", () => {
  const threads=Array.from({length:16},(_,i)=>({id:String(i),title:"T"+i,turns:[],
    archived:i===15,liveRun:{status:"failed"},delivery:i===2?{id:"d",status:"pending"}:undefined}));
  const now=Date.now();
  const result=overview({threads},null,now);
  assert.equal(result.focus.length,15);
  assert.equal(new Set(result.focus.map(r=>r.threadId)).size,15);
  assert.equal(result.threads.find(t=>t.id==="4").state,"review");
  assert.deepEqual(result.focus.slice(0,3),buildInsights(threads,now).focus);
});
