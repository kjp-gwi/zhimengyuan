import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function realLocation(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    const parent = path.dirname(target);
    if (parent === target) return target;
    return path.join(realLocation(parent), path.basename(target));
  }
}

export function isFilesystemRoot(directory) {
  return path.dirname(directory) === directory;
}

/**
 * Mirrors pingdotgg/t3code apps/server/src/worktreesDirectory.ts:
 * Client paths/branches are untrusted; allow only normalized absolute paths
 * resolving under a managed worktrees root.
 */
export function isManagedWorktreePath(worktreePath, worktreesRoot) {
  if (!worktreePath || !worktreesRoot) return false;
  if (!path.isAbsolute(worktreePath) || !path.isAbsolute(worktreesRoot)) return false;
  if (path.resolve(worktreePath) !== worktreePath) return false;
  const realRoot = realLocation(worktreesRoot);
  if (isFilesystemRoot(realRoot)) return false;
  const candidate = realLocation(worktreePath);
  const relative = path.relative(realRoot, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return false;
  return true;
}

async function runGit(cwd, args, { maxBuffer = 8 * 1024 * 1024 } = {}) {
  const { stdout, stderr } = await execFileAsync("git", args, {
    cwd,
    maxBuffer,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return { stdout, stderr };
}

export async function getGitStatus(cwd, { countOnly = false } = {}) {
  if (countOnly) {
    const { stdout } = await runGit(cwd, ["status", "--porcelain=v1", "-uall"]);
    return { count: stdout.split("\n").filter(Boolean).length };
  }
  const { stdout: branchOut } = await runGit(cwd, ["branch", "--show-current"]);
  const branch = branchOut.trim() || "HEAD";
  // Porcelain -z preserves whitespace and UTF-8. Renames put the new name first.
  const { stdout: statusOut } = await runGit(cwd, ["status", "--porcelain=v1", "-z", "-uall"]);
  const entries = statusOut.split("\0");
  const files = [];
  for (let i = 0; i < entries.length && entries[i]; i++) {
    const xy = entries[i].slice(0, 2);
    files.push({
      path: entries[i].slice(3),
      indexStatus: xy[0],
      worktreeStatus: xy[1],
      staged: xy[0] !== " " && xy[0] !== "?",
      untracked: xy === "??",
    });
    if (/[RC]/.test(xy)) i++;
  }
  let recentCommits = [];
  try {
    const { stdout: logOut } = await runGit(cwd, [
      "log",
      "-n",
      "12",
      "--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%ar",
    ]);
    recentCommits = logOut
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha, shortSha, subject, author, relativeDate] = line.split("\x1f");
        return { sha, shortSha, subject, author, relativeDate };
      });
  } catch {}
  return { cwd, branch, files, recentCommits };
}

const digest = value => createHash("sha256").update(value).digest("hex");

async function commitId(cwd, ref) {
  return (await runGit(cwd, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"])).stdout.trim();
}

async function diffRange(cwd, scope, ref, sha) {
  if (scope === "commit") {
    if (!/^[0-9a-fA-F]{4,64}$/.test(sha)) throw new Error("请选择有效提交");
    const head = await commitId(cwd, sha);
    const parents = (await runGit(cwd, ["rev-list", "--parents", "-n1", head])).stdout.trim().split(" ").slice(1);
    return { head, base: parents.join(" ") || "root", args: ["show", "--format=", head] };
  }
  if (scope === "branch") {
    if (!/^(?!-)[a-zA-Z0-9._/~^-]+$/.test(ref)) throw new Error("无效的比较基线");
    const [head, from] = await Promise.all([worktreeHead(cwd), commitId(cwd, ref)]);
    const base = (await runGit(cwd, ["merge-base", from, head])).stdout.trim();
    return { base, head, args: ["diff", base, head] };
  }
  if (scope !== "unstaged") throw new Error("无效的比较范围");
  // An unborn branch can already have staged files. --full-index pins the
  // prior object IDs in the patch, including index changes on the same HEAD.
  const head = await runGit(cwd, ["rev-parse", "--verify", "-q", "HEAD"]).then(
    result => result.stdout.trim(),
    error => { if (error.code === 1) return "unborn"; throw error; },
  );
  return { head, base: "index", args: ["diff"] };
}

export async function getGitDiff(cwd, { scope = "unstaged", baseRef = "", sha = "", filePath = "" } = {}) {
  const relative = path.relative(cwd, path.resolve(cwd, filePath));
  if (filePath && (path.isAbsolute(filePath) || !relative || relative === ".." || relative.startsWith(`..${path.sep}`))) {
    throw new Error("filePath must be relative to the workspace");
  }
  const ref = scope === "branch" ? baseRef || "HEAD~1" : "";
  const [{ head, base, args }, { stdout: branch }] = await Promise.all([
    diffRange(cwd, scope, ref, sha),
    runGit(cwd, ["branch", "--show-current"]),
  ]);
  const root = fs.realpathSync(cwd);
  const { dev, ino } = fs.statSync(root, { bigint: true });
  const worktree = digest(JSON.stringify([root, String(dev), String(ino)]));
  const { stdout: diff } = await runGit(root, [
    "-c", "core.quotePath=false", "--literal-pathspecs", ...args,
    "--no-color", "--no-ext-diff", "--no-textconv", "--full-index", "--relative",
    "--src-prefix=a/", "--dst-prefix=b/", "--", ...(relative ? [relative] : []),
  ]);
  const binding = { worktree, branch: branch.trim() || null, scope, base, head, baseRef: ref || null,
    sha: scope === "commit" ? sha : null, filePath: relative || null };
  return { ...binding, diff, version: digest(JSON.stringify([binding, diff])) };
}

export async function commitGitChanges(cwd, { message, files = [] } = {}) {
  const msg = String(message || "").trim();
  if (!msg) throw new Error("Commit message is required");
  if (Array.isArray(files) && files.length > 0) {
    await runGit(cwd, ["add", "--", ...files]);
  } else {
    await runGit(cwd, ["add", "-A"]);
  }
  const { stdout } = await runGit(cwd, ["commit", "-m", msg]);
  const { stdout: shaOut } = await runGit(cwd, ["rev-parse", "--short", "HEAD"]);
  return { ok: true, sha: shaOut.trim(), output: stdout.trim() };
}

export async function listWorktrees(cwd) {
  const { stdout } = await runGit(cwd, ["worktree", "list", "--porcelain"]);
  const entries = [];
  let current = null;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current) entries.push(current);
      current = { path: line.slice(9).trim(), head: "", branch: "" };
    } else if (current && line.startsWith("HEAD ")) {
      current.head = line.slice(5).trim();
    } else if (current && line.startsWith("branch ")) {
      current.branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
    }
  }
  if (current) entries.push(current);
  return entries;
}

export async function createWorktree(cwd, { branch, worktreesRoot, baseCommit }) {
  const cleanBranch = String(branch || "").trim().replace(/[^a-zA-Z0-9._/-]/g, "-");
  if (!cleanBranch || cleanBranch.includes("..")) throw new Error("Invalid branch name");
  const repoName = path.basename(cwd).replace(/[^a-zA-Z0-9._-]/g, "_") || "repo";
  const safeDirName = cleanBranch.replace(/\//g, "__");
  const targetPath = path.resolve(worktreesRoot, repoName, safeDirName);
  if (!isManagedWorktreePath(targetPath, worktreesRoot)) {
    throw new Error("Target worktree path is outside managed worktrees directory");
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  if (baseCommit && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseCommit)) throw new Error("Invalid commit");
  await runGit(cwd, ["worktree", "add", "-b", cleanBranch, targetPath, ...(baseCommit ? [baseCommit] : [])]);
  return { path: targetPath, branch: cleanBranch };
}

export async function removeWorktree(cwd, { worktreePath, worktreesRoot, force = false }) {
  if (!isManagedWorktreePath(worktreePath, worktreesRoot)) {
    throw new Error("Refusing to remove unmanaged worktree path");
  }
  const args = ["worktree", "remove"];
  if (force) args.push("--force");
  args.push(worktreePath);
  await runGit(cwd, args);
  return { ok: true, removed: worktreePath };
}

export async function worktreeHead(cwd) {
  return (await runGit(cwd, ["rev-parse", "--verify", "HEAD^{commit}"])).stdout.trim();
}

export async function verifyComparisonTree(thread) {
  const cwd = thread.worktreePath;
  const { stdout } = await runGit(cwd, ["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"]);
  const [root, branch] = stdout.trimEnd().split("\n");
  if (fs.realpathSync(root) !== fs.realpathSync(cwd) || branch !== thread.worktreeBranch) {
    throw new Error("工作树或分支已变更");
  }
}

// Only called before publishing a group. Preserve ignored and untracked files too.
export async function discardUnusedTree(repo, thread, worktreesRoot) {
  const worktreePath = thread.worktreePath;
  await verifyComparisonTree(thread);
  if (await worktreeHead(worktreePath) !== thread.compareBase) return false;
  const { stdout } = await runGit(worktreePath, ["status", "--porcelain", "--ignored", "--untracked-files=all"]);
  if (stdout) return false;
  await removeWorktree(repo, { worktreePath, worktreesRoot });
  await runGit(repo, ["branch", "-d", "--", thread.worktreeBranch]);
  return true;
}
