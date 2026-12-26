import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { snapshotTree } from "../lib/proof.mjs";
import {
  buildPersonalExam,
  collectActiveDecisions,
  projectDecisionsToFile,
  recordOutcome,
  summarizeLedger,
} from "../lib/ledger.mjs";
import { createReceiptsRouter } from "../routes/receipts.mjs";

const git = (cwd, ...args) => execFileSync("git",
  ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8" });

test("固定决定投影幂等替换受管区块，保留手写内容并拒绝越界路径", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-proj-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const agents = path.join(dir, "AGENTS.md");
  fs.writeFileSync(agents, "# My Rules\n\nHandwritten rule.\n");

  const threads = [
    {
      id: "t1", workspaceId: "ws-1", title: "时区约定",
      decisions: [
        { id: "d1", version: 1, text: "旧决定：用 UTC", next: "d2", createdAt: "2026-12-01T00:00:00Z" },
        { id: "d2", version: 2, text: "导出日期统一使用北京时间", next: null, createdAt: "2026-12-02T00:00:00Z" },
      ],
    },
    {
      id: "t2", workspaceId: "ws-1", title: "已归档", archived: true,
      decisions: [{ id: "d3", version: 1, text: "不应出现", next: null }],
    },
  ];
  const active = collectActiveDecisions(threads, "ws-1");
  assert.equal(active.length, 1);
  assert.equal(active[0].id, "d2");

  const r1 = await projectDecisionsToFile(dir, "AGENTS.md", active);
  assert.equal(r1.changed, true);
  const content1 = fs.readFileSync(agents, "utf8");
  assert.match(content1, /Handwritten rule\./);
  assert.match(content1, /导出日期统一使用北京时间/);
  assert.doesNotMatch(content1, /用 UTC/);

  // 再次投影幂等无变更
  const r2 = await projectDecisionsToFile(dir, "AGENTS.md", active);
  assert.equal(r2.changed, false);

  await assert.rejects(() => projectDecisionsToFile(dir, "../escape.md", active), /仅支持投影到/);
});

test("14 天结局账本统计各执行端返工率并导出脱敏个人考卷", () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  const oldIso = new Date(now - 16 * 86_400_000).toISOString();
  const t1 = {
    id: "t1", workspaceId: "ws-1", title: "修复登录鉴权", activeProvider: "claude", updatedAt: oldIso,
    turns: [{ id: "u1", role: "user", content: "修复登录鉴权，不要泄露 sk-ant-1234567890abcdef123456" }],
    delivery: { id: "dlv-1", status: "confirmed", updatedAt: oldIso, checks: { verdict: "proven", baseTree: "a".repeat(40), files: [{ status: "M", path: "auth.mjs" }] } },
  };
  const t2 = {
    id: "t2", workspaceId: "ws-1", title: "重构队列", activeProvider: "codex", updatedAt: oldIso,
    turns: [{ id: "u2", role: "user", content: "重构队列" }],
    delivery: { id: "dlv-2", status: "confirmed", updatedAt: oldIso },
  };
  const t3 = {
    id: "t3", workspaceId: "ws-1", title: "16天未回看", activeProvider: "agy", updatedAt: oldIso,
    turns: [], delivery: { id: "dlv-3", status: "confirmed", updatedAt: oldIso, summary: "已核验" },
  };

  assert.equal(recordOutcome(t1, { deliveryId: "dlv-1", status: "reworked", note: "边界漏测" }).ok, true);
  assert.equal(recordOutcome(t2, { deliveryId: "dlv-2", status: "held", note: "稳定运行" }).ok, true);
  assert.equal(recordOutcome(t2, { status: "invalid" }).ok, false);

  const ledger = summarizeLedger([t1, t2, t3], now);
  assert.equal(ledger.byProvider.claude.reworkRate, 100);
  assert.equal(ledger.byProvider.codex.reworkRate, 0);
  assert.equal(ledger.dueCount, 1);
  assert.equal(ledger.dueReview[0].threadId, "t3");

  const exam = buildPersonalExam([t1, t2, t3], [{ id: "ws-1", checkCommand: "npm test" }], { workspaceId: "ws-1", now: new Date(now) });
  assert.equal(exam.count, 1);
  assert.equal(exam.cases[0].threadId, "t1");
  assert.equal(exam.cases[0].checkCommand, "npm test");
  assert.doesNotMatch(exam.cases[0].prompt, /sk-ant-123456/);
});

test("POST /api/receipts/hook 拒绝未托管路径并异步为托管仓库生成 pending 收据", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-hook-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "a.mjs"), "export const x = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  const baseTree = await snapshotTree(dir);
  fs.writeFileSync(path.join(dir, "a.mjs"), "export const x = 2;\n");

  const store = {
    workspaces: [{ id: "ws-1", path: dir, checkCommand: `"${process.execPath}" -e "process.exit(0)"`, verifyRedGreen: false }],
    threads: [],
  };
  let pendingTask = Promise.resolve();
  const router = createReceiptsRouter({
    readStore: () => store,
    writeStore: () => {},
    sendJson: (res, status, body) => { res.status = status; res.body = body; },
    readJsonBody: async (req) => req.body,
    enqueueProofCheck: (_root, fn) => { pendingTask = fn(); return pendingTask; },
    hasConcurrentActiveRun: () => false,
  });

  // 1. 拒绝未托管路径，且路由明确返回 true 防止后续重复写响应头
  const resBad = {};
  const handledBad = await router({ method: "POST", body: { cwd: os.tmpdir(), baseTree } }, resBad, "/api/receipts/hook", new URLSearchParams());
  assert.equal(handledBad, true);
  assert.equal(resBad.status, 403);

  // 2. 合法托管路径异步入箱
  const resOk = {};
  const handledOk = await router({ method: "POST", body: { cwd: dir, baseTree, title: "CLI 外部修改", provider: "codex" } }, resOk, "/api/receipts/hook", new URLSearchParams());
  assert.equal(handledOk, true);
  assert.equal(resOk.status, 202);
  await pendingTask;
  assert.equal(store.threads.length, 1);
  assert.equal(store.threads[0].delivery.status, "pending");
  assert.equal(store.threads[0].delivery.checks.verdict, "unproven");
  assert.equal(store.threads[0].delivery.checks.fileCount, 1);
});
