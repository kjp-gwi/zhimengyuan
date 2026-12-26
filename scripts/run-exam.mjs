#!/usr/bin/env node
// 个人考卷自动阅卷器：从考卷 JSON 的 baseTree 检出隔离临时工作树，依次派给各考生命令作答，
// 复用 lib/proof.mjs 客观判卷（proven / unproven / failed / tainted / unknown），输出横向成绩单。
// 用法：
//   node scripts/run-exam.mjs <exam.json> --repo <gitDir> --solver "name=shellCmd" [--solver ...] [--out report.json] [--no-red-green]
import { execFile, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildReceipt } from "../lib/proof.mjs";

const exec = promisify(execFile);
const IDENTITY = {
  GIT_AUTHOR_NAME: "exam", GIT_AUTHOR_EMAIL: "exam@localhost",
  GIT_COMMITTER_NAME: "exam", GIT_COMMITTER_EMAIL: "exam@localhost",
};

async function git(cwd, args) {
  const { stdout } = await exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
    cwd, env: { ...process.env, ...IDENTITY }, maxBuffer: 32 * 1024 * 1024,
  });
  return stdout.trim();
}

function runSolver(command, cwd, envExtra, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    let timedOut = false, done = false;
    const child = spawn("/bin/sh", ["-c", command], {
      cwd, env: { ...process.env, ...envExtra }, detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    const killGroup = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* exited */ } };
    const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeoutMs);
    let tail = "";
    const collect = (c) => { tail = (tail + c).slice(-1200); };
    for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", collect);
    const finish = (exitCode) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ exitCode, timedOut, ms: Date.now() - started, tail });
    };
    child.on("error", (e) => { collect(e.message); finish(null); });
    child.on("close", finish);
  });
}

/** 对单个考生运行整套考卷，不触碰原仓库工作区与暂存区。 */
export async function runExam({ exam, repo, solvers, timeoutMs = 300_000, verifyRedGreen = true, links = ["node_modules"] }) {
  const root = await git(repo, ["rev-parse", "--show-toplevel"]);
  const runnable = (exam.cases || []).filter((c) => /^[0-9a-f]{40}$/i.test(String(c.baseTree || "")));
  const results = [];

  for (const solver of solvers) {
    const rows = [];
    for (const item of runnable) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zmy-exam-"));
      const work = path.join(dir, "work");
      const promptFile = path.join(dir, "prompt.txt");
      try {
        const commit = await git(root, ["commit-tree", item.baseTree, "-m", "exam-base"]);
        await git(root, ["worktree", "add", "--detach", "--quiet", work, commit]);
        for (const name of links) {
          const src = path.join(root, name);
          await fs.access(src).then(() => fs.symlink(src, path.join(work, name))).catch(() => {});
        }
        await fs.writeFile(promptFile, `${item.title || ""}\n\n${item.prompt || ""}\n`, "utf8");
        const solveRun = await runSolver(solver.command, work, {
          EXAM_ID: String(item.examId || ""),
          EXAM_TITLE: String(item.title || ""),
          EXAM_PROMPT_FILE: promptFile,
          EXAM_CWD: work,
        }, timeoutMs);
        const receipt = await buildReceipt({
          cwd: work,
          baseTree: item.baseTree,
          command: item.checkCommand || "",
          timeoutMs,
          links,
          verifyRedGreen,
        });
        rows.push({
          examId: item.examId,
          title: item.title,
          solverExit: solveRun.exitCode,
          solverMs: solveRun.ms,
          verdict: receipt ? receipt.verdict : "no_change",
          reason: receipt ? receipt.reason : "考生未修改任何文件",
          fileCount: receipt?.fileCount ?? 0,
        });
      } finally {
        await git(root, ["worktree", "remove", "--force", work]).catch(() => {});
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
    const counts = { proven: 0, unproven: 0, failed: 0, tainted: 0, unknown: 0, no_change: 0 };
    for (const r of rows) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
    const total = rows.length;
    const passRate = total ? Number(((counts.proven / total) * 100).toFixed(1)) : 0;
    results.push({ solver: solver.name, total, passRate, counts, rows });
  }
  return { ranAt: new Date().toISOString(), repo: root, caseCount: runnable.length, results };
}

export function formatScoreboard(report) {
  const lines = [
    `# 个人考卷横向成绩单（共 ${report.caseCount} 题）`,
    "",
    "| 考生 | 已证实 (proven) | 未证明 | 失败 | 篡改测试 (tainted) | 未知/无改动 | 证实率 |",
    "| :--- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const r of report.results) {
    const c = r.counts;
    lines.push(`| ${r.solver} | ${c.proven} | ${c.unproven} | ${c.failed} | ${c.tainted} | ${c.unknown + c.no_change} | ${r.passRate}% |`);
  }
  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const opts = { examPath: "", repo: process.cwd(), solvers: [], out: "", verifyRedGreen: true, timeoutMs: 300_000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") opts.repo = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--no-red-green") opts.verifyRedGreen = false;
    else if (a === "--timeout") opts.timeoutMs = Number(argv[++i]) || 300_000;
    else if (a === "--solver") {
      const raw = String(argv[++i] || "");
      const eq = raw.indexOf("=");
      if (eq <= 0) throw new Error("--solver 格式应为 name=command");
      opts.solvers.push({ name: raw.slice(0, eq), command: raw.slice(eq + 1) });
    } else if (!opts.examPath) opts.examPath = a;
  }
  return opts;
}

const isMain = process.argv[1] && (() => {
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); }
  catch { return false; }
})();

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.examPath || !opts.solvers.length) {
    console.error('Usage: node scripts/run-exam.mjs <exam.json> --repo <gitDir> --solver "name=cmd" [--out report.json]');
    process.exit(2);
  }
  const exam = JSON.parse(await fs.readFile(opts.examPath, "utf8"));
  const report = await runExam({
    exam, repo: opts.repo, solvers: opts.solvers,
    timeoutMs: opts.timeoutMs, verifyRedGreen: opts.verifyRedGreen,
  });
  if (opts.out) await fs.writeFile(opts.out, JSON.stringify(report, null, 2) + "\n", "utf8");
  process.stdout.write(formatScoreboard(report));
}
