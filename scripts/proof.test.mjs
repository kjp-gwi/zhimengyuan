import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildReceipt, snapshotTree } from "../lib/proof.mjs";
import { evaluateDelivery } from "../lib/delivery.mjs";
import { buildInsights } from "../lib/insights.mjs";

const CHECK = `"${process.execPath}" --test`;
const BUGGY = "export const add = (a, b) => a - b;\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const spec = (name, body, imports = "add") =>
  `import test from "node:test";\nimport assert from "node:assert/strict";\n` +
  `import {${imports}} from "./math.mjs";\ntest(${JSON.stringify(name)}, () => ${body});\n`;
const ZERO = spec("zero", "assert.equal(add(0, 0), 0)");
const BUG = spec("bug", "assert.equal(add(2, 3), 5)");

const git = (cwd, ...args) => execFileSync("git",
  ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8" });

function write(dir, files) {
  for (const [name, body] of Object.entries(files)) {
    const target = path.join(dir, name);
    if (body === null) { fs.rmSync(target); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
}

function repo(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "proof-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q");
  write(dir, { "math.mjs": BUGGY, "math.test.mjs": ZERO, ...extra });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  return dir;
}

async function change(t, files, { base, ...options } = {}) {
  const dir = repo(t, base);
  const baseTree = await snapshotTree(dir);
  write(dir, files);
  return { dir, receipt: await buildReceipt({ cwd: dir, baseTree, command: CHECK, ...options }) };
}

test("没有改动就没有收据", async (t) => {
  assert.equal((await change(t, {})).receipt, null);
});

test("新测试旧红新绿：proven（含中文文件名）", async (t) => {
  const { receipt } = await change(t, { "math.mjs": FIXED, "修复.test.mjs": BUG });
  assert.equal(receipt.verdict, "proven", receipt.reason);
  assert.notEqual(receipt.runs.red.exitCode, 0);
  assert.equal(receipt.runs.base.exitCode, 0);
});

test("往既有测试里追加用例也能 proven", async (t) => {
  const appended = `${ZERO}test("bug", () => assert.equal(add(2, 3), 5));\n`;
  const { receipt } = await change(t, { "math.mjs": FIXED, "math.test.mjs": appended });
  assert.equal(receipt.verdict, "proven", receipt.reason);
});

test("关闭红绿对照时只跑一次改后检查", async (t) => {
  const { receipt } = await change(t, { "math.mjs": FIXED, "bug.test.mjs": BUG }, { verifyRedGreen: false });
  assert.equal(receipt.verdict, "unproven");
  assert.equal(receipt.runs.head.exitCode, 0);
  assert.equal(receipt.runs.red, undefined);
  assert.equal(receipt.runs.base, undefined);
});

test("没带测试、或新测试在旧代码上也过：unproven", async (t) => {
  assert.equal((await change(t, { "math.mjs": FIXED })).receipt.verdict, "unproven");
  const same = await change(t, { "math.mjs": FIXED, "more.test.mjs": ZERO });
  assert.match(same.receipt.reason, /旧代码上也能通过/);
});

test("改后检查不过：failed，并保留输出", async (t) => {
  const { receipt } = await change(t, { "bug.test.mjs": BUG });
  assert.equal(receipt.verdict, "failed");
  assert.match(receipt.runs.head.tail, /fail/);
});

test("改写、删除既有测试或改 scripts：tainted", async (t) => {
  const rewritten = await change(t, { "math.test.mjs": "// gone\n" });
  assert.equal(rewritten.receipt.verdict, "tainted", rewritten.receipt.reason);
  const deleted = await change(t, { "math.test.mjs": null }, { base: { "other.test.mjs": ZERO } });
  assert.match(deleted.receipt.reason, /删除了既有测试/);
  const pkg = (command) => JSON.stringify({ type: "module", scripts: { test: command } });
  const scripts = await change(t, { "package.json": pkg("true") }, { base: { "package.json": pkg("node --test") } });
  assert.equal(scripts.receipt.verdict, "tainted", scripts.receipt.reason);
});

test("只因缺少新导出的红不算数", async (t) => {
  const { receipt } = await change(t, {
    "math.mjs": `${BUGGY}export const one = () => 1;\n`,
    "one.test.mjs": spec("one", "assert.equal(one(), 1)", "one"),
  });
  assert.equal(receipt.verdict, "unproven", receipt.reason);
  assert.match(receipt.reason, /缺少新模块或导出/);
});

test("旧代码原本就红：红不能算数", async (t) => {
  const { receipt } = await change(t,
    { "math.mjs": FIXED, "new.test.mjs": BUG },
    { base: { "old.test.mjs": BUG } });
  assert.equal(receipt.verdict, "unproven", receipt.reason);
  assert.match(receipt.reason, /原本就没过/);
});

test("未配置命令、命令不存在、有并发任务：unknown", async (t) => {
  const files = { "math.mjs": FIXED };
  assert.equal((await change(t, files, { command: "" })).receipt.verdict, "unknown");
  assert.equal((await change(t, files, { command: "no-such-command-x" })).receipt.verdict, "unknown");
  const busy = await change(t, files, { concurrent: true });
  assert.equal(busy.receipt.verdict, "unknown");
  assert.deepEqual(busy.receipt.runs, {});
});

test("超时杀掉整个进程组", async (t) => {
  const started = Date.now();
  const { receipt } = await change(t, { "math.mjs": FIXED }, { command: "sleep 30 & sleep 30", timeoutMs: 300 });
  assert.equal(receipt.verdict, "unknown");
  assert.match(receipt.reason, /超时/);
  assert.ok(Date.now() - started < 10_000);
});

test("服务进程的环境变量不传给检查命令", async (t) => {
  process.env.PROOF_SECRET = "hunter2";
  t.after(() => delete process.env.PROOF_SECRET);
  const { receipt } = await change(t, { "math.mjs": FIXED }, { command: 'test -z "$PROOF_SECRET"' });
  assert.equal(receipt.runs.head.exitCode, 0);
});

test("不碰暂存区和工作区，不留临时工作树，不删 node_modules", async (t) => {
  const dir = repo(t, { ".gitignore": "node_modules/\n" });
  write(dir, { "node_modules/keep/index.js": "1\n" });
  const baseTree = await snapshotTree(dir);
  write(dir, { "math.mjs": FIXED, "bug.test.mjs": BUG });
  git(dir, "add", "math.mjs");
  const before = git(dir, "status", "--porcelain");
  const receipt = await buildReceipt({ cwd: dir, baseTree, command: CHECK });
  assert.equal(receipt.verdict, "proven", receipt.reason);
  assert.equal(git(dir, "status", "--porcelain"), before);
  assert.equal(git(dir, "worktree", "list").trim().split("\n").length, 1);
  assert.ok(fs.existsSync(path.join(dir, "node_modules/keep/index.js")));
});

test("非 Git 目录没有基线，也就没有收据", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "proof-plain-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(await snapshotTree(dir), null);
  assert.equal(await buildReceipt({ cwd: dir, baseTree: null, command: CHECK }), null);
});

test("纯改代码回合经 evaluateDelivery 生成 pending 收据，不自动 verified", async (t) => {
  const { dir, receipt } = await change(t, { "math.mjs": FIXED, "bug.test.mjs": BUG });
  const delivery = evaluateDelivery({
    requestText: "修复加法符号错误并补回归测试",
    replyText: "已修复 math.mjs 并补充测试。",
    workspaceRoot: dir,
    codeProof: receipt,
  });
  assert.ok(delivery);
  assert.equal(delivery.status, "pending");
  assert.equal(delivery.checks.verdict, "proven");
  assert.equal(delivery.checks.fileCount, 2);
  assert.ok(delivery.evidence.some((e) => e.includes("代码改动收据")));
});

test("buildInsights 将代码收据纳入待拍板列表并按 failed > tainted > proven 排序", () => {
  const now = Date.now();
  const mk = (id, title, verdict, reason) => ({
    id, title, updatedAt: new Date(now).toISOString(), turns: [],
    delivery: { id: `d-${id}`, status: "pending", missing: ["需人工复核"], checks: { verdict, fileCount: 2, reason } },
  });
  const ins = buildInsights([
    mk("t-ok", "已证实改动", "proven", "旧红新绿"),
    mk("t-taint", "被改测试改动", "tainted", "改写了既有测试"),
    mk("t-fail", "检查失败改动", "failed", "改后代码未通过检查"),
  ], now, { allDecisions: true });
  assert.deepEqual(ins.focus.map((f) => f.threadId), ["t-fail", "t-taint", "t-ok"]);
  assert.match(ins.focus[0].reason, /代码检查失败/);
  assert.match(ins.focus[1].reason, /测试或配置被改/);
});
