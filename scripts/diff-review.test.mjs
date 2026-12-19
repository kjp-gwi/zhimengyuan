import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getGitDiff, getGitStatus } from "../backend/git-service.mjs";
import { parseDiffLines, lineLabel } from "../frontend/src/review/patch.ts";

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "garden-diff-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Review test");
  git("config", "commit.gpgsign", "false");
  const put = (path, content) => writeFileSync(join(cwd, path), content);
  const commit = () => { git("add", "-A"); git("commit", "-qm", "fixture"); return git("rev-parse", "HEAD"); };
  return { cwd, git, put, commit };
}

test("review reads both Git coordinates, preserves quoted names and treats +++ inside a hunk as code", async t => {
  const { cwd, put, commit } = fixture(t);
  const file = '含 空格 "引号"\t.txt';
  const before = ["first", "old", "last", ...Array.from({length:16}, (_,i) => String(i)), "keep"];
  put(file, before.join("\n"));
  put("del.txt", "deleted\nonly");
  const head = commit();
  before[1] = "new";
  put(file, [...before, "++ b/surprise"].join("\n"));
  unlinkSync(join(cwd,"del.txt"));
  const snapshot = await getGitDiff(cwd);
  assert.equal(snapshot.head, head);
  assert.ok((await getGitStatus(cwd)).files.some(f => f.path === file));
  const rows = parseDiffLines(snapshot.diff);
  const positions = Object.fromEntries(rows.filter(r => r.newPath === file && (r.newLine || r.oldLine))
    .map(r => [r.text, [r.oldLine, r.newLine]]));
  assert.deepEqual(positions[" first"], [1,1]);
  assert.deepEqual(positions["-old"], [2,null]);
  assert.deepEqual(positions["+new"], [null,2]);
  assert.deepEqual(positions[" last"], [3,3]);
  // The last context line without a trailing newline becomes a deletion and an insertion.
  assert.deepEqual(positions["+keep"], [null,20]);
  assert.deepEqual(positions["+++ b/surprise"], [null,21]);
  const removed = rows.filter(r => r.oldPath === "del.txt" && r.kind === "del");
  assert.deepEqual(removed.map(r => [r.oldLine,r.newLine]), [[1,null],[2,null]]);
  assert.equal(lineLabel(removed[1]), "del.txt · 旧 2");
  assert.ok(rows.some(r => r.text.startsWith("\\ ") && r.kind === "meta" && !r.oldLine && !r.newLine));
  assert.equal((await getGitDiff(cwd, {filePath:file})).filePath, file);
});

test("versions distinguish worktrees, baseline, edited text, selected file and scope", async t => {
  const { cwd, put, git, commit } = fixture(t);
  put("a.txt", "old\n");
  const base = commit();
  put("a.txt", "new\n");
  const one = await getGitDiff(cwd);
  assert.equal((await getGitDiff(cwd)).version, one.version);
  git("checkout", "-qb", "other-branch");
  const switched = await getGitDiff(cwd);
  assert.equal(switched.diff, one.diff);
  assert.notEqual(switched.version, one.version);
  const selected = await getGitDiff(cwd, { filePath:"a.txt" });
  assert.notEqual(selected.version, switched.version);
  assert.equal(selected.diff, one.diff);
  put("a.txt", "another\n");
  assert.notEqual((await getGitDiff(cwd)).version, switched.version);
  put("a.txt", "new\n");
  const head = commit();
  const byCommit = await getGitDiff(cwd,{scope:"commit", sha:head});
  const branch = await getGitDiff(cwd,{scope:"branch",baseRef:"HEAD~1"});
  assert.equal(branch.base, base);
  assert.equal(byCommit.base, base);
  assert.equal(byCommit.diff, branch.diff);
  assert.notEqual(byCommit.version, branch.version);
  git("worktree", "add", "--detach", "other", head);
  const other = await getGitDiff(join(cwd,"other"), {scope:"commit",sha:head});
  assert.equal(other.diff, byCommit.diff);
  assert.notEqual(other.worktree, byCommit.worktree);
  assert.notEqual(other.version, byCommit.version);
  await assert.rejects(getGitDiff(cwd,{scope:"commit"}));
  await assert.rejects(getGitDiff(cwd,{scope:"branch",baseRef:"--all"}));
  await assert.rejects(getGitDiff(cwd,{filePath:"../outside"}));
});

test("rename, binary, combined and incomplete diffs do not invent line numbers", async t => {
  const { cwd, put, commit } = fixture(t);
  put("旧 文件.txt", "same\n");
  put("blob.bin", Buffer.from([0,1,2]));
  commit();
  renameSync(join(cwd,"旧 文件.txt"),join(cwd,"新 文件.txt"));
  put("blob.bin", Buffer.from([0,1,3]));
  const sha = commit();
  const rows = parseDiffLines((await getGitDiff(cwd,{scope:"commit",sha})).diff);
  assert.ok(rows.some(r => r.kind === "file" && r.newPath === "新 文件.txt" && r.oldPath === "旧 文件.txt"));
  assert.ok(rows.some(r => r.kind === "file" && r.newPath === "blob.bin"));
  assert.ok(rows.every(r => !r.oldLine && !r.newLine));
  for (const invalid of [
    "diff --git a/x b/x\n@@ -1,3 +1,3 @@\n incomplete",
    "diff --git a/x b/x\n@@ -0,0 +1 @@\n+added\n+extra",
    "diff --cc x\n@@@ -1,1 -1,1 +1,1 @@@\n++new",
  ]) {
    const section = parseDiffLines(invalid);
    assert.equal(section[0].kind, "file");
    assert.ok(section.every(r => r.oldLine === null && r.newLine === null));
  }
});

test("an unborn branch has a readable index, even for a literal pathspec", async t => {
  const { cwd, put, git } = fixture(t);
  put("a*.txt", "old\n");
  put("abc.txt", "first\n");
  git("add", "-A");
  put("a*.txt", "new\n");
  put("abc.txt", "second\n");
  const one = await getGitDiff(cwd, { filePath: "a*.txt" });
  assert.equal(one.head, "unborn");
  assert.equal(one.base, "index");
  const rows = parseDiffLines(one.diff);
  assert.deepEqual(rows.filter(r => r.kind === "file").map(r => r.newPath), ["a*.txt"]);
  assert.equal(rows.find(r => r.kind === "add").text, "+new");
});

test("a new hunk resets both coordinates away from the start of the file", () => {
  const rows = parseDiffLines([
    "diff --git a/x b/x", "@@ -1 +1,2 @@", " unchanged", "+extra",
    "@@ -100,2 +101,2 @@", " earlier", "-deleted", "+inserted",
  ].join("\n"));
  assert.deepEqual(rows.slice(-3).map(r => [r.oldLine, r.newLine]), [[100,101],[101,null],[null,102]]);
});
