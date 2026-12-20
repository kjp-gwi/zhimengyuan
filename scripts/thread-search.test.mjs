import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSnippet, searchThreads } from "../lib/thread-search.mjs";

const sampleThreads = [
  {
    id: "th-title",
    workspaceId: "ws-1",
    title: "飞书免扫码配置",
    activeProvider: "agy",
    pinned: false,
    updatedAt: "2026-12-04T10:00:00.000Z",
    turns: [
      { id: "t1", role: "user", content: "普通聊天记录" },
    ],
  },
  {
    id: "th-content",
    workspaceId: "ws-1",
    title: "日常运维记录",
    activeProvider: "claude",
    pinned: false,
    updatedAt: "2026-12-04T12:00:00.000Z",
    turns: [
      { id: "t2", role: "user", content: "之前聊到免扫码期间会不会被网安设备探到无密码" },
      { id: "t3", role: "assistant", content: "不会算作无密码，因为服务端免扫码靠 Cookie 认人。" },
    ],
  },
  {
    id: "th-other-ws",
    workspaceId: "ws-2",
    title: "另一个工作区",
    activeProvider: "codex",
    pinned: false,
    updatedAt: "2026-12-04T13:00:00.000Z",
    turns: [
      { id: "t4", role: "user", content: "这里也有免扫码关键词" },
    ],
  },
];

test("searchThreads prioritizes title matches over content matches and builds snippets", () => {
  const res = searchThreads(sampleThreads, "免扫码", { workspaceId: "ws-1" });
  assert.equal(res.query, "免扫码");
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].threadId, "th-title");
  assert.equal(res.results[0].matchType, "title");
  assert.equal(res.results[1].threadId, "th-content");
  assert.equal(res.results[1].matchType, "content");
  assert.equal(res.results[1].matchCount, 2);
  assert.deepEqual(res.results[1].matchedTurnIds, ["t2", "t3"]);
  assert.ok(res.results[1].snippet.includes("免扫码"));
});

test("searchThreads handles empty query and case-insensitive English content", () => {
  assert.deepEqual(searchThreads(sampleThreads, "   "), { query: "", results: [] });
  const res = searchThreads(sampleThreads, "cookie");
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].threadId, "th-content");
  assert.ok(res.results[0].snippet.includes("Cookie"));
});

test("buildSnippet collapses whitespace and adds ellipsis when truncated", () => {
  const longText = "a".repeat(60) + "\n\n  KEYWORD  \n\n" + "b".repeat(60);
  const snip = buildSnippet(longText, "keyword", 10);
  assert.ok(snip.startsWith("…"));
  assert.ok(snip.endsWith("…"));
  assert.ok(snip.includes("KEYWORD"));
});

test("mobile ignores saved chat URLs and consumes a Feishu card link once per opening", async () => {
  const { buildFeishuCard } = await import("../lib/feishu.mjs");
  const { consumeThreadLink } = await import("../public/js/api.js");
  const home = "https://example.org/chat/";
  const saved = home + "?thread=old&view=all#top";
  assert.deepEqual(consumeThreadLink(saved, true), { requested: null, cleanUrl: home + "?view=all#top" });
  assert.deepEqual(consumeThreadLink(saved, false), { requested: "old", cleanUrl: saved });

  const id = "chat+1&2";
  const card = buildFeishuCard({ id }, "single", "", home.slice(0, -1));
  const link = card.card.elements.find(el => el.tag === "action").actions[0].url;
  // The sign-in redirect nests the target in ?next= and can split on a second parameter.
  assert.equal(new URL(link).searchParams.size, 1);
  const opened = consumeThreadLink(link, true);
  assert.deepEqual(opened, { requested: id, cleanUrl: home });
  assert.equal(consumeThreadLink(opened.cleanUrl, true).requested, null);
  const desktop = consumeThreadLink(link, false);
  assert.equal(desktop.requested, id);
  assert.equal(new URL(desktop.cleanUrl).searchParams.get("thread"), id);
});

test("mobile starts unselected unless a valid conversation was requested", async () => {
  const { initialThreadId } = await import("../public/js/thread-utils.js");
  const threads = [
    { id: "old", workspaceId: "w", updatedAt: "2026-01-01" },
    { id: "recent", workspaceId: "w", updatedAt: "2026-01-02" },
    { id: "other", workspaceId: "other", updatedAt: "2026-01-03" },
  ];
  for (const requested of [null, "missing"]) {
    assert.equal(initialThreadId(threads, "w", requested, true), null);
    assert.equal(initialThreadId(threads, "w", requested, false), "recent");
  }
  for (const mobile of [true, false]) {
    assert.equal(initialThreadId(threads, "w", "old", mobile), "old");
  }
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteStore, initialize } from "../lib/sqlite-store.mjs";

test("SQLite search respects workspace, revision, editing, and removal across connections", t => {
  const dir = mkdtempSync(join(tmpdir(), "search-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "store.sqlite");
  const threads = ["a", "b"].map(id => ({ id, workspaceId: id, title: "中文", turns:
    Array.from({ length: 55 }, (_, i) => ({ id: String(i), content: "旧ABC" })) }));
  initialize(file, { threads, workspaces: [] });
  const reader = createSqliteStore({ file });
  const writer = createSqliteStore({ file });
  t.after(() => { reader.close(); writer.close(); });
  const options = { snapshotKey: reader.snapshotKey, workspaceId: "a" };
  const lookup = q => searchThreads(reader.readStore().threads, q, options).results;
  for (const q of ["旧", "abc", "中", "不存在"]) {
    assert.deepEqual(lookup(q), searchThreads(threads, q, { workspaceId: "a" }).results);
  }
  const change = writer.readStore();
  change.threads[0].turns[54].content = "新ABC";
  writer.writeStore(change);
  assert.equal(lookup("旧")[0].matchCount, 54);
  assert.deepEqual(lookup("新")[0].matchedTurnIds, ["54"]);
  const local = reader.readStore();
  local.threads.shift();
  reader.writeStore(local);
  assert.deepEqual(lookup("旧"), []);
});
