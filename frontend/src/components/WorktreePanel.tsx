import React, { useEffect, useState } from "react";
import { GitBranch, Plus, Trash2, FolderCheck } from "lucide-react";
import { useStudioStore } from "../stores/studioStore";

interface WorktreeItem {
  path: string;
  head: string;
  branch: string;
}

export const WorktreePanel: React.FC = () => {
  const { activeCwd, setActiveCwd } = useStudioStore();
  const [worktrees, setWorktrees] = useState<WorktreeItem[]>([]);
  const [worktreesRoot, setWorktreesRoot] = useState("");
  const [branch, setBranch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/zhimengyuan/api/worktrees");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setWorktrees(data.worktrees || []);
      setWorktreesRoot(data.worktreesRoot || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleCreate = async () => {
    if (!branch.trim()) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/zhimengyuan/api/worktrees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch: branch.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setBranch("");
      setActiveCwd(data.path);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleRemove = async (wtPath: string) => {
    const dialogModule = "/zhimengyuan/js/confirm-dialog.js";
    const { showConfirmDialog } = await import(/* @vite-ignore */ dialogModule);
    if (!await showConfirmDialog({ title: "确认操作", message: `确定移除受管 Worktree：\n${wtPath}？`, tone: "danger" })) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/zhimengyuan/api/worktrees", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ worktreePath: wtPath, force: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (activeCwd === wtPath) setActiveCwd("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="zmy-pane">
      <div className="zmy-row">
        <input
          className="zmy-input"
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          placeholder="新建隔离分支名 (e.g. feat/zmy-review)"
        />
        <button type="button" className="zmy-primary-btn" disabled={loading || !branch.trim()} onClick={() => void handleCreate()}>
          <Plus size={14} />
          <span>创建 Worktree</span>
        </button>
      </div>
      {worktreesRoot && <div className="zmy-hint">受管目录：{worktreesRoot}</div>}
      {error && <div className="zmy-error">{error}</div>}
      <div className="zmy-list">
        {worktrees.map((wt) => {
          const isManaged = worktreesRoot && wt.path.startsWith(worktreesRoot);
          const isActive = activeCwd === wt.path || (!activeCwd && !isManaged);
          return (
            <div key={wt.path} className={`zmy-card ${isActive ? "active" : ""}`}>
              <div className="zmy-card-main">
                <div className="zmy-card-title">
                  <GitBranch size={14} />
                  <span>{wt.branch || "(detached)"}</span>
                </div>
                <div className="zmy-card-sub">{wt.path}</div>
              </div>
              <div className="zmy-card-actions">
                <button
                  type="button"
                  className="zmy-icon-btn"
                  title="切换 Diff/终端到此目录"
                  onClick={() => setActiveCwd(wt.path)}
                >
                  <FolderCheck size={14} />
                </button>
                {isManaged && (
                  <button
                    type="button"
                    className="zmy-icon-btn danger"
                    title="删除受管 Worktree"
                    onClick={() => void handleRemove(wt.path)}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
