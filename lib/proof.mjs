// 代码改动收据：只认仓库状态和本进程亲自跑出的退出码，不看请求措辞，不听模型自述。
// 只产出核验数据；不改交付状态，不授予任何验收或发布权限。
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { redactSecrets } from "./delivery.mjs";

const exec = promisify(execFile);
const TEST_RE = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(py|go)$|(^|\/)test_[^/]+\.py$/;
const CONFIG_RE = /(^|\/)((vitest|jest|playwright|eslint)\.config\.[cm]?[jt]s|\.eslintrc[^/]*|tsconfig[^/]*\.json|pytest\.ini)$/;
// 旧代码上只是缺模块或缺导出，不能证明行为差异
const LOAD_ERROR_RE = /ERR_MODULE_NOT_FOUND|Cannot find (module|package)|does not provide an export named|ModuleNotFoundError|ImportError/;
const IDENTITY = {
  GIT_AUTHOR_NAME: "proof", GIT_AUTHOR_EMAIL: "proof@localhost",
  GIT_COMMITTER_NAME: "proof", GIT_COMMITTER_EMAIL: "proof@localhost",
};
const TAIL = 2000;
const SNAPSHOT_TIMEOUT_MS = 8000;

/** 收件箱排序：越靠前越该先看。 */
export const VERDICTS = ["failed", "tainted", "unknown", "unproven", "proven"];

async function git(cwd, args, env = {}, timeout = 0) {
  const opts = { cwd, env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024 };
  if (timeout > 0) opts.timeout = timeout;
  const { stdout } = await exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], opts);
  return stdout;
}

const toplevel = async (cwd, timeout = 0) => (await git(cwd, ["rev-parse", "--show-toplevel"], {}, timeout)).trim();

/** 清理因进程异常中断可能残留的临时 worktree 引用。 */
export async function pruneProofWorktrees(cwd) {
  try {
    const root = await toplevel(cwd, SNAPSHOT_TIMEOUT_MS);
    await git(root, ["worktree", "prune"], {}, SNAPSHOT_TIMEOUT_MS);
  } catch { /* 非 Git 目录或无需清理 */ }
}

/**
 * 工作区当前内容（含未跟踪、不含被忽略文件）的树哈希。非 Git 目录或超时返回 null。
 * 用临时索引，不碰暂存区和工作区。必须在指令发给执行端之前 await 完。
 */
export async function snapshotTree(cwd, { timeoutMs = SNAPSHOT_TIMEOUT_MS } = {}) {
  let root;
  try { root = await toplevel(cwd, timeoutMs); } catch { return null; }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "proof-index-"));
  const env = { GIT_INDEX_FILE: path.join(dir, "index") };
  try {
    const hasHead = await git(root, ["rev-parse", "--verify", "-q", "HEAD"], {}, timeoutMs).then(Boolean, () => false);
    if (hasHead) await git(root, ["read-tree", "HEAD"], env, timeoutMs);
    await git(root, ["add", "-A"], env, timeoutMs);
    return (await git(root, ["write-tree"], env, timeoutMs)).trim();
  } catch {
    return null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function changedFiles(root, base, head) {
  const diff = async (format) =>
    (await git(root, ["diff-tree", "-r", "--no-renames", "-z", format, base, head])).split("\0").filter(Boolean);
  const removed = new Map((await diff("--numstat")).map((line) => {
    const [, count, ...name] = line.split("\t");
    return [name.join("\t"), count];
  }));
  const status = await diff("--name-status");
  const files = [];
  for (let i = 0; i < status.length; i += 2) {
    files.push({ status: status[i], path: status[i + 1], removed: removed.get(status[i + 1]) });
  }
  return files;
}

/** 裁判有没有被改过。新增测试和纯追加不算。 */
async function tampering(root, base, head, files, command) {
  const reasons = [];
  const tokens = command.split(/\s+/).map((t) => t.replace(/^\.\//, ""));
  for (const f of files) {
    if (TEST_RE.test(f.path) && (f.status === "D" || (f.status === "M" && f.removed !== "0"))) {
      reasons.push(`${f.status === "D" ? "删除" : "改写"}了既有测试 ${f.path}`);
    } else if (CONFIG_RE.test(f.path) || tokens.includes(f.path)) {
      reasons.push(`改了检查配置 ${f.path}`);
    } else if (/(^|\/)package\.json$/.test(f.path)) {
      const scripts = async (tree) => {
        try {
          return JSON.stringify(JSON.parse(await git(root, ["cat-file", "blob", `${tree}:${f.path}`])).scripts ?? {});
        } catch { return "{}"; }
      };
      if (await scripts(base) !== await scripts(head)) reasons.push(`改了 ${f.path} 的 scripts`);
    }
  }
  return reasons;
}

function runCheck(command, cwd, home, timeoutMs) {
  // 白名单环境变量：服务进程里的令牌和密码不传给被测代码
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: "C.UTF-8", CI: "1", ...IDENTITY };
  return new Promise((resolve) => {
    const started = Date.now();
    let tail = "", loadError = false, timedOut = false, done = false, grace;
    const child = spawn("/bin/sh", ["-c", command], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const killGroup = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 已退出 */ } };
    const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeoutMs);
    const collect = (chunk) => {
      const joined = tail + chunk;
      loadError ||= LOAD_ERROR_RE.test(joined);
      tail = joined.slice(-TAIL);
    };
    const finish = (exitCode) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      // 通过的运行不留输出，避免撑大线程记录
      resolve({ exitCode, timedOut, loadError, ms: Date.now() - started, tail: exitCode === 0 ? "" : redactSecrets(tail) });
    };
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", collect);
    child.on("error", (error) => { collect(error.message); finish(null); });
    child.on("exit", (code) => {
      killGroup();
      // 脱离进程组的孙进程可能一直占着管道
      grace = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); finish(code); }, 2000);
    });
    child.on("close", finish);
  });
}

/** 把某棵树检出到临时工作树里跑检查；overlay 是从另一棵树盖过来的文件。 */
async function runOnTree({ root, sub, command, timeoutMs, links }, tree, overlay) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "proof-run-"));
  const work = path.join(dir, "tree");
  const home = path.join(dir, "home");
  const commit = async (t) => (await git(root, ["commit-tree", t, "-m", "proof"], IDENTITY)).trim();
  try {
    await fs.mkdir(home);
    await git(root, ["worktree", "add", "--detach", "--quiet", work, await commit(tree)]);
    if (overlay) {
      await git(work, ["--literal-pathspecs", "checkout", "--quiet", await commit(overlay.tree), "--", ...overlay.files]);
    }
    for (const name of links) {
      const source = path.join(root, name);
      await fs.access(source).then(() => fs.symlink(source, path.join(work, name))).catch(() => {});
    }
    return await runCheck(command, path.join(work, sub), home, timeoutMs);
  } finally {
    await git(root, ["worktree", "remove", "--force", work]).catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const unusable = (r) => r.timedOut || r.exitCode === null || r.exitCode === 126 || r.exitCode === 127;

/**
 * 回合结束后调用。工作区没有变化返回 null。
 * command 只能来自用户在界面里填的工作区设置，不能从仓库或模型回复里读。
 */
export async function buildReceipt({
  cwd, baseTree, command, concurrent = false, timeoutMs = 300_000,
  links = ["node_modules"], verifyRedGreen = true,
}) {
  if (!baseTree) return null;
  let root;
  try { root = await toplevel(cwd, SNAPSHOT_TIMEOUT_MS); } catch { return null; }
  const headTree = await snapshotTree(root);
  if (!headTree || headTree === baseTree) return null;
  const files = await changedFiles(root, baseTree, headTree);
  const receipt = {
    verdict: "unknown", reason: "", baseTree, headTree, fileCount: files.length,
    files: files.slice(0, 200).map(({ status, path: name }) => ({ status, path: name })),
    runs: {}, checkedAt: new Date().toISOString(),
  };
  const done = (verdict, reason) => Object.assign(receipt, { verdict, reason });
  if (concurrent) return done("unknown", "同一目录有其他任务并行，改动归属不明");
  if (!command?.trim()) return done("unknown", "工作区未配置检查命令");

  try {
    const sub = path.relative(await fs.realpath(root), await fs.realpath(cwd));
    const context = { root, sub, command, timeoutMs, links };

    const head = receipt.runs.head = await runOnTree(context, headTree);
    if (unusable(head)) return done("unknown", head.timedOut ? "检查超时" : "检查命令无法执行");
    if (head.exitCode !== 0) return done("failed", "改后代码未通过检查");

    const tampered = await tampering(root, baseTree, headTree, files, command);
    if (tampered.length) return done("tainted", tampered.join("；"));

    const tests = files.filter((f) => f.status !== "D" && TEST_RE.test(f.path)).map((f) => f.path);
    if (!tests.length) return done("unproven", "没有新增或改动测试，未证明新行为");
    if (!verifyRedGreen) return done("unproven", "已通过改后检查（未开启旧代码红绿对照）");

    const red = receipt.runs.red = await runOnTree(context, baseTree, { tree: headTree, files: tests });
    if (unusable(red)) return done("unknown", "旧代码上的对照没有跑完");
    if (red.exitCode === 0) return done("unproven", "新测试在旧代码上也能通过");

    // 旧代码本身就红的话，上面那次红什么也说明不了
    const base = receipt.runs.base = await runOnTree(context, baseTree);
    if (unusable(base) || base.exitCode !== 0) return done("unproven", "旧代码原本就没过检查，红不能算数");
    if (red.loadError && !base.loadError) return done("unproven", "旧代码只是缺少新模块或导出，不能证明行为差异");

    return done("proven", "新测试在旧代码上失败，在新代码上通过");
  } catch (error) {
    return done("unknown", `核验出错：${redactSecrets(String(error.message)).slice(0, 200)}`);
  }
}
