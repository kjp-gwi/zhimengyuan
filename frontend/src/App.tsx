import React, { useLayoutEffect, useState } from "react";
import { GitCompareArrows, GitBranch, Terminal, X } from "lucide-react";
import { useStudioStore, type StudioTab } from "./stores/studioStore";
import { currentTarget, verifyReview } from "./review/session";
import { DiffPanel } from "./components/DiffPanel";
import { WorktreePanel } from "./components/WorktreePanel";
import { TerminalPanel } from "./components/TerminalPanel";

const TABS: Array<{ id: StudioTab; label: string; icon: React.ReactNode }> = [
  { id: "diff", label: "代码变更", icon: <GitCompareArrows size={14} /> },
  { id: "worktree", label: "Worktree", icon: <GitBranch size={14} /> },
  { id: "terminal", label: "终端", icon: <Terminal size={14} /> },
];

export const StudioApp: React.FC = () => {
  const { open, activeTab, activeCwd, setOpen, setActiveTab } = useStudioStore();
  const [threadId, setThreadId] = useState("");

  useLayoutEffect(() => {
    const onOpenTab = (e: Event) => {
      setThreadId(currentTarget().threadId);
      const tab = (e as CustomEvent<StudioTab>).detail || "diff";
      const cur = useStudioStore.getState();
      if (cur.open && cur.activeTab === tab) cur.setOpen(false);
      else cur.setActiveTab(tab);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && useStudioStore.getState().open) {
        useStudioStore.getState().setOpen(false);
      }
    };
    const onSetCwd = (e: Event) => {
      setThreadId(currentTarget().threadId);
      const cwd = String((e as CustomEvent).detail || "");
      useStudioStore.getState().setActiveCwd(cwd);
    };
    window.addEventListener("zmy-verify-review", verifyReview);
    window.addEventListener("zmy-open-tab", onOpenTab);
    window.addEventListener("zmy-set-cwd", onSetCwd);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("zmy-verify-review", verifyReview);
      window.removeEventListener("zmy-open-tab", onOpenTab);
      window.removeEventListener("zmy-set-cwd", onSetCwd);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  if (!open) return null;

  return (
    <>
      <div className="zmy-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />
      <aside className="zmy-drawer" aria-label="代码与终端工具栏">
        <div className="zmy-header">
          <div className="zmy-tabs">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`zmy-tab ${activeTab === tab.id ? "active" : ""}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>
          <button type="button" className="zmy-icon-btn" onClick={() => setOpen(false)} title="关闭 (Esc)">
            <X size={16} />
          </button>
        </div>
        <div className="zmy-body">
          {activeTab === "diff" && <DiffPanel key={JSON.stringify([threadId, activeCwd])} threadId={threadId} />}
          {activeTab === "worktree" && <WorktreePanel />}
          {activeTab === "terminal" && <TerminalPanel />}
        </div>
      </aside>
    </>
  );
};
