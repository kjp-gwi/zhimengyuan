import { createWorktree, discardUnusedTree, verifyComparisonTree, worktreeHead } from "./git-service.mjs";
import { verifyNativeDirectory } from "../integrations/workbench-client.mjs";

// No prompt or turn/start is sent before every target has passed both checks.
export async function prepareComparison(repo, worktreesRoot, threads, rpc) {
  let phase = "请先在 Git 仓库提交基准版本";
  let target;
  try {
    const base = await worktreeHead(repo);
    phase = "工作树创建或基准核对失败";
    for (const thread of threads) {
      target = thread;
      const branch = `compare/${thread.compareTargetId}`;
      const tree = await createWorktree(repo, { branch, worktreesRoot, baseCommit: base });
      Object.assign(thread, { worktreePath: tree.path, worktreeBranch: branch, compareBase: base });
      await verifyComparisonTree(thread);
      if (await worktreeHead(tree.path) !== base) throw new Error("HEAD mismatch");
    }
    phase = "执行器未确认独立工作目录";
    for (const thread of threads) {
      target = thread;
      const provider = thread.compareRole;
      const executor = provider === "agy" ? "antigravity" : provider;
      const prefix = provider === "codex" ? "" : "agent/";
      const { thread: native } = await rpc(prefix + "thread/start", {
        executor, model: thread.activeModel, cwd: thread.worktreePath,
      }, 8000);
      if (!native?.id || (native.cwd && native.cwd !== thread.worktreePath)
          || threads.some(t => t.nativeSessions?.[provider] === native.id)) throw new Error("Unexpected session");
      await verifyNativeDirectory(thread, provider, native.id, undefined, rpc);
      thread.nativeSessions = { [provider]: native.id };
      thread.compareCwdVerifiedAt = new Date().toISOString();
    }
    return null;
  } catch {
    const retained = [];
    for (const thread of threads) {
      if (!thread.worktreePath) continue;
      if (!await discardUnusedTree(repo, thread, worktreesRoot).catch(() => false)) retained.push(thread.worktreeBranch);
    }
    const label = target ? `目标 ${threads.indexOf(target) + 1}（${target.compareRole}）` : "";
    return {
      error: label + phase + (retained.length ? "，请检查保留的资源 " + retained.join("、") : ""),
      failedTargetId: target?.compareTargetId, retained, worktreesCreated: false,
    };
  }
}
