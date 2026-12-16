import test from "node:test";
import assert from "node:assert/strict";
import { upsertHermesSyncThread } from "../lib/hermes-sync.mjs";

function makeStore() {
  return {
    workspaces: [{ id: "ws-default", name: "默认工作区" }],
    threads: [],
  };
}

test("upsertHermesSyncThread creates a new WebUI thread for a Hermes Feishu conversation", () => {
  const store = makeStore();
  const res = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_test_chat:om_root_001",
    source: "hermes-feishu",
    message: { id: "msg-1", role: "user", content: "请帮我检查测试环境的日志" },
  });

  assert.equal(res.created, true);
  assert.equal(res.appendedCount, 1);
  assert.equal(store.threads.length, 1);
  assert.equal(store.threads[0].id, res.thread.id);
  assert.match(store.threads[0].title, /^📨 请帮我检查测试环境的日志/);
  assert.equal(store.threads[0].externalSync.conversationKey, "feishu:oc_test_chat:om_root_001");
  assert.equal(store.threads[0].liveRun.status, "running");
  assert.equal(store.threads[0].turns.length, 1);
  assert.equal(store.threads[0].turns[0].role, "user");
});

test("follow-up messages in the same conversationKey append to the same thread and dedupe by id", () => {
  const store = makeStore();
  const first = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_test_chat:om_root_002",
    message: { id: "m-1", role: "user", content: "第一条问题" },
  });
  const reply = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_test_chat:om_root_002",
    message: { id: "m-2", role: "assistant", content: "第一条回复" },
  });
  const followup = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_test_chat:om_root_002",
    message: { id: "m-3", role: "user", content: "继续追问一下细节" },
  });
  // Replay same message id: must not duplicate
  const dup = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_test_chat:om_root_002",
    message: { id: "m-3", role: "user", content: "继续追问一下细节" },
  });

  assert.equal(store.threads.length, 1);
  assert.equal(reply.created, false);
  assert.equal(reply.thread.id, first.thread.id);
  assert.equal(followup.thread.id, first.thread.id);
  assert.equal(dup.appendedCount, 0);
  assert.equal(store.threads[0].turns.length, 3);
  assert.deepEqual(
    store.threads[0].turns.map((t) => [t.role, t.content]),
    [
      ["user", "第一条问题"],
      ["assistant", "第一条回复"],
      ["user", "继续追问一下细节"],
    ],
  );
  assert.equal(store.threads[0].liveRun.status, "running");
});

test("separate conversationKeys create separate threads and follow-up bubbles its thread to top", () => {
  const store = makeStore();
  const convA = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_chat:topic_A",
    message: { id: "a-1", role: "user", content: "话题 A" },
  });
  const convB = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_chat:topic_B",
    message: { id: "b-1", role: "user", content: "话题 B" },
  });

  assert.equal(store.threads.length, 2);
  assert.equal(store.threads[0].id, convB.thread.id);

  // Follow-up in topic A should stay in convA and bubble convA to the top
  upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_chat:topic_A",
    message: { id: "a-2", role: "assistant", content: "话题 A 回复" },
  });

  assert.equal(store.threads.length, 2);
  assert.equal(store.threads[0].id, convA.thread.id);
  assert.equal(store.threads[0].turns.length, 2);
  assert.equal(store.threads[0].liveRun.status, "completed");
  assert.equal(store.threads[1].turns.length, 1);
});

test("missing conversationKey returns 400 error", () => {
  const store = makeStore();
  const res = upsertHermesSyncThread(store, {
    message: { role: "user", content: "无 key" },
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.error, /conversationKey/);
  assert.equal(store.threads.length, 0);
});

test("liveItem updates execution progress and completion marks inProgress items completed", () => {
  const store = makeStore();
  upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_prog:topic_1",
    message: { id: "u-1", role: "user", content: "执行巡检" },
    status: "running",
  });
  upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_prog:topic_1",
    status: "running",
    liveItem: { id: "tool-1", type: "commandExecution", status: "inProgress", command: "terminal: ls -la" },
  });
  assert.equal(store.threads[0].liveRun.items.length, 1);
  assert.equal(store.threads[0].liveRun.items[0].status, "inProgress");

  upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_prog:topic_1",
    message: { id: "a-1", role: "assistant", content: "巡检完成" },
    status: "completed",
  });
  assert.equal(store.threads[0].liveRun.status, "completed");
  assert.equal(store.threads[0].liveRun.items[0].status, "completed");
});

test("follow-up on an archived Feishu thread unarchives it instead of creating a new thread", () => {
  const store = makeStore();
  const first = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_arch:topic_1",
    message: { id: "u-1", role: "user", content: "任务一" },
  });
  first.thread.archived = true;

  const followup = upsertHermesSyncThread(store, {
    conversationKey: "feishu:oc_arch:topic_1",
    message: { id: "u-2", role: "user", content: "继续任务二" },
  });
  assert.equal(followup.created, false);
  assert.equal(followup.thread.id, first.thread.id);
  assert.equal(followup.thread.archived, false);
  assert.equal(store.threads.length, 1);
  assert.equal(followup.thread.turns.length, 2);
});
