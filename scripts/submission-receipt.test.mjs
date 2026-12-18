import test from "node:test";
import assert from "node:assert/strict";
import { createReceipts, draftUnchanged, receiptState } from "../public/js/submission-receipts.js";

test("receipt follows queue, removal, and history by ID only", () => {
  const item = { clientRequestId: "a", content: "same" };
  const thread = { turns: [{ ...item, role: "assistant" }], queuedTurns: [{ ...item, clientRequestId: "b" }] };
  assert.equal(receiptState(thread, "a"), "unknown");
  thread.queuedTurns.push(item);
  assert.equal(receiptState(thread, "a"), "queued");
  thread.deletedQueuedTurns = [item];
  assert.equal(receiptState(thread, "a"), "deleted");
  thread.deletedQueuedTurns = [];
  thread.turns.push({ ...item, role: "user" });
  assert.equal(receiptState(thread, "a"), "accepted");
  assert.equal(receiptState({}, "a"), "unknown");
});

test("reload retains independent locks and no private draft data", () => {
  const data = new Map();
  const storage = () => ({ setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k), getItem: k => data.get(k) });
  const tab = createReceipts("key", storage);
  const first = { threadId: "t", requestId: "1", rawDraft: "private", attachments: ["private"] };
  tab.begin(first);
  assert.throws(() => tab.begin(first));
  tab.begin({ threadId: "u", requestId: "2" });
  assert.deepEqual(JSON.parse(data.get("key")), [["t","1"],["u","2"]]);
  const reload = createReceipts("key", storage);
  assert.equal(reload.get("t").uncertain, true);
  assert.equal(reload.finish(first), false);
  reload.finish(reload.get("t"));
  assert.equal(reload.get("u").requestId, "2");
  reload.finish(reload.get("u"));
  assert.equal(data.size, 0);
});

test("storage failure keeps memory guard and late completion cannot unlock newer send", () => {
  const tab = createReceipts("key", () => { throw Error("blocked"); });
  const old = { threadId: "t", requestId: "1" };
  tab.begin(old);
  tab.finish(old);
  tab.begin({ ...old, requestId: "2" });
  assert.equal(tab.finish(old), false);
  assert.equal(tab.get("t").requestId, "2");
});

test("a receipt cannot clear edited text, changed uploads or a post-reload draft", () => {
  const attachment = { id: "file" };
  const pending = { rawDraft: "", attachments: [attachment] };
  assert.equal(draftUnchanged(pending, "", [attachment]), true);
  assert.equal(draftUnchanged(pending, "next", [attachment]), false);
  assert.equal(draftUnchanged(pending, "", [{ ...attachment }]), false);
  assert.equal(draftUnchanged({}, "", []), false);
});
