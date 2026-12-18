import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyThreadStatus,
  matchesStatusFilter,
  countThreadStatuses,
} from "../public/js/thread-status.js";
import { getExternalBookmarkletCode } from "../public/js/design-inspector.js";
import { listTerminalSessions } from "../backend/terminal-service.mjs";

test("classifyThreadStatus classifies running, failed, waiting, done, and idle threads", () => {
  assert.equal(classifyThreadStatus({ id: "t1", liveRun: { status: "running" } }), "running");
  assert.equal(classifyThreadStatus({ id: "t2", liveRun: { status: "starting" } }), "running");
  assert.equal(classifyThreadStatus({ id: "t3", liveRun: { status: "failed" } }), "failed");
  assert.equal(classifyThreadStatus({ id: "t4", liveRun: { status: "waiting" } }), "waiting");
  assert.equal(classifyThreadStatus({ id: "t5", turnCount: 2 }, new Set(["t5"])), "done");
  assert.equal(classifyThreadStatus({ id: "t6", turnCount: 3 }), "done");
  assert.equal(classifyThreadStatus({ id: "t7", turns: [] }), "idle");
});

test("matchesStatusFilter and countThreadStatuses aggregate active threads accurately", () => {
  const unread = new Set(["t-unread"]);
  const threads = [
    { id: "t-run", liveRun: { status: "running" } },
    { id: "t-fail", liveRun: { status: "failed" } },
    { id: "t-unread", turnCount: 1 },
    { id: "t-done", turnCount: 2 },
    { id: "t-arch", archived: true, turnCount: 5 },
  ];
  const counts = countThreadStatuses(threads, unread);
  assert.deepEqual(counts, { all: 4, running: 1, attention: 1, done: 2 });
  assert.equal(matchesStatusFilter(threads[0], "running", unread), true);
  assert.equal(matchesStatusFilter(threads[1], "attention", unread), true);
  assert.equal(matchesStatusFilter(threads[2], "attention", unread), false);
  assert.equal(matchesStatusFilter(threads[2], "unread", unread), true);
  assert.equal(matchesStatusFilter(threads[3], "done", unread), true);
  assert.equal(matchesStatusFilter(threads[3], "running", unread), false);
});

test("getExternalBookmarkletCode returns a valid javascript: bookmarklet", () => {
  const code = getExternalBookmarkletCode();
  assert.ok(code.startsWith("javascript:"));
  assert.ok(code.includes("Design Mode"));
});

test("listTerminalSessions returns an array", () => {
  const list = listTerminalSessions();
  assert.ok(Array.isArray(list));
});
