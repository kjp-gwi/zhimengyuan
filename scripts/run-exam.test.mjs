import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { snapshotTree } from "../lib/proof.mjs";
import { formatScoreboard, runExam } from "./run-exam.mjs";

const git = (cwd, ...args) => execFileSync("git",
  ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8" });

test("runExam 在隔离临时工作树中横向评测好/坏考生并保持原仓库零污染", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmy-exam-repo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "math.mjs"), "export const add = (a, b) => a - b;\n");
  fs.writeFileSync(path.join(dir, "math.test.mjs"),
    'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./math.mjs";\ntest("zero", () => assert.equal(add(0, 0), 0));\n');
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  const baseTree = await snapshotTree(dir);

  const exam = {
    version: 1,
    cases: [{
      examId: "exam-1",
      title: "修复加法符号并补回归测试",
      prompt: "把 a - b 改为 a + b，并新增 bug.test.mjs 验证 add(2, 3) === 5",
      baseTree,
      checkCommand: `"${process.execPath}" --test`,
    }],
  };

  const goodCmd = `"${process.execPath}" -e 'const fs=require("fs");fs.writeFileSync("math.mjs","export const add=(a,b)=>a+b;\\n");fs.writeFileSync("bug.test.mjs","import test from \\"node:test\\";import assert from \\"node:assert/strict\\";import {add} from \\"./math.mjs\\";test(\\"bug\\",()=>assert.equal(add(2,3),5));\\n");'`;
  const badCmd = `"${process.execPath}" -e 'const fs=require("fs");fs.writeFileSync("math.test.mjs","// wiped\\n");'`;

  const report = await runExam({
    exam,
    repo: dir,
    solvers: [
      { name: "good-model", command: goodCmd },
      { name: "cheating-model", command: badCmd },
    ],
  });

  assert.equal(report.caseCount, 1);
  assert.equal(report.results[0].passRate, 100);
  assert.equal(report.results[0].counts.proven, 1);
  assert.equal(report.results[1].passRate, 0);
  assert.equal(report.results[1].counts.tainted, 1);

  const md = formatScoreboard(report);
  assert.match(md, /good-model.*100%/);
  assert.match(md, /cheating-model.*0%/);

  // 原仓库未被污染，且无残留临时工作树
  assert.equal(git(dir, "status", "--porcelain").trim(), "");
  assert.equal(git(dir, "worktree", "list").trim().split("\n").length, 1);
});
