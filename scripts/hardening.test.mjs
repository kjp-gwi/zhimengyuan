import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJsonStore } from "../lib/store.mjs";
import { analyzeTask } from "../lib/workflow.mjs";
import { nextWatchWorkflowDelayMs } from "../server.mjs";

const PROVIDERS = [
  { id: "codex", name: "Codex", defaultModel: "gpt-5" },
  { id: "claude", name: "Claude", defaultModel: "claude-sonnet" },
  { id: "agy", name: "AGY", defaultModel: "gemini-pro" },
];

test("analyzeTask appends review only for code-producing roles and preserves explicit review", () => {
  const deploySteps = analyzeTask("执行上线部署与运维发布", PROVIDERS);
  assert.deepEqual(deploySteps.map((s) => s.role), ["devops"]);

  const docsSteps = analyzeTask("更新 README 文档说明", PROVIDERS);
  assert.deepEqual(docsSteps.map((s) => s.role), ["docs"]);

  const explicitReviewSteps = analyzeTask("审查这次部署配置", PROVIDERS);
  assert.deepEqual(explicitReviewSteps.map((s) => s.role), ["review", "devops"]);

  const backendSteps = analyzeTask("实现后端登录接口", PROVIDERS);
  assert.deepEqual(backendSteps.map((s) => s.role), ["backend", "coding", "review"]);

  const frontendSteps = analyzeTask("新建 React 组件页面", PROVIDERS);
  assert.deepEqual(frontendSteps.map((s) => s.role), ["frontend", "review"]);
});

test("createJsonStore invalidates cache across sub-millisecond equal-length writes and external replacements", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-store-hardening-"));
  try {
    const storePath = path.join(dir, "store.json");
    const store = createJsonStore({
      dataDir: dir,
      storePath,
      defaultWorkspacePath: dir,
      broadcastEvent: () => {},
    });

    // Back-to-back writes with identical byte lengths must never return stale cached data.
    store.writeStore({ workspaces: [], threads: [{ id: "t-a", title: "AAAA" }], quotas: null });
    assert.equal(store.readStore().threads[0].title, "AAAA");

    store.writeStore({ workspaces: [], threads: [{ id: "t-a", title: "BBBB" }], quotas: null });
    assert.equal(store.readStore().threads[0].title, "BBBB");

    // External atomic replacement (new inode) with identical byte length must also invalidate cache.
    const tmpExternal = path.join(dir, "external.tmp");
    fs.writeFileSync(tmpExternal, JSON.stringify({ workspaces: [], threads: [{ id: "t-a", title: "CCCC" }], quotas: null }), "utf8");
    fs.renameSync(tmpExternal, storePath);
    assert.equal(store.readStore().threads[0].title, "CCCC");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("nextWatchWorkflowDelayMs applies bounded exponential backoff on failures", () => {
  assert.equal(nextWatchWorkflowDelayMs(0), 2000);
  assert.equal(nextWatchWorkflowDelayMs(1), 2000);
  assert.equal(nextWatchWorkflowDelayMs(2), 4000);
  assert.equal(nextWatchWorkflowDelayMs(3), 8000);
  assert.equal(nextWatchWorkflowDelayMs(4), 16000);
  assert.equal(nextWatchWorkflowDelayMs(5), 30000);
  assert.equal(nextWatchWorkflowDelayMs(50), 30000);
  assert.equal(nextWatchWorkflowDelayMs(-3), 2000);
});
