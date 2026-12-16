import React, { useEffect, useMemo, useState } from "react";
import { GitCommitHorizontal, RefreshCw, FileCode2, MessageSquarePlus, Send, Trash2 } from "lucide-react";
import { useStudioStore } from "../stores/studioStore";

interface GitFile {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  untracked: boolean;
}

interface CommitItem {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  relativeDate: string;
}

interface ParsedDiffLine {
  index: number;
  text: string;
  filePath: string;
  lineNo: number | null;
  kind: "add" | "del" | "hunk" | "meta" | "ctx";
}

interface DiffAnnotation {
  id: string;
  filePath: string;
  lineNo: number | null;
  lineText: string;
  comment: string;
}

function parseDiffLines(diffText: string, fallbackFile: string): ParsedDiffLine[] {
  if (!diffText) return [];
  const raw = diffText.split("\n");
  let currentFile = fallbackFile || "";
  let newLine = 0;
  return raw.map((text, index) => {
    if (text.startsWith("+++ b/")) {
      currentFile = text.slice(6).trim();
      return { index, text, filePath: currentFile, lineNo: null, kind: "meta" };
    }
    if (text.startsWith("--- ") || text.startsWith("diff --git ") || text.startsWith("index ")) {
      return { index, text, filePath: currentFile, lineNo: null, kind: "meta" };
    }
    if (text.startsWith("@@")) {
      const m = text.match(/\+(\d+)/);
      if (m) newLine = Number(m[1]) - 1;
      return { index, text, filePath: currentFile, lineNo: null, kind: "hunk" };
    }
    if (text.startsWith("+")) {
      newLine += 1;
      return { index, text, filePath: currentFile, lineNo: newLine, kind: "add" };
    }
    if (text.startsWith("-")) {
      return { index, text, filePath: currentFile, lineNo: newLine > 0 ? newLine : null, kind: "del" };
    }
    if (newLine > 0) newLine += 1;
    return { index, text, filePath: currentFile, lineNo: newLine > 0 ? newLine : null, kind: "ctx" };
  });
}

export const DiffPanel: React.FC = () => {
  const { diffScope, baseRef, selectedSha, selectedFile, activeCwd, setDiffScope, setBaseRef, setSelectedSha, setSelectedFile } = useStudioStore();
  const [branch, setBranch] = useState("");
  const [files, setFiles] = useState<GitFile[]>([]);
  const [commits, setCommits] = useState<CommitItem[]>([]);
  const [diffText, setDiffText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [commitMsg, setCommitMsg] = useState("");
  const [committing, setCommitting] = useState(false);

  // Line-level diff review annotations (ORCA-inspired)
  const [annotations, setAnnotations] = useState<DiffAnnotation[]>([]);
  const [activeLineIdx, setActiveLineIdx] = useState<number | null>(null);
  const [draftComment, setDraftComment] = useState("");

  const parsedLines = useMemo(() => parseDiffLines(diffText, selectedFile), [diffText, selectedFile]);

  const loadStatus = async () => {
    setLoading(true);
    setError("");
    try {
      const qs = activeCwd ? `?cwd=${encodeURIComponent(activeCwd)}` : "";
      const res = await fetch(`/zhimengyuan/api/git/status${qs}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setBranch(data.branch || "");
      setFiles(data.files || []);
      setCommits(data.recentCommits || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const loadDiff = async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ scope: diffScope });
      if (activeCwd) params.set("cwd", activeCwd);
      if (diffScope === "branch" && baseRef) params.set("baseRef", baseRef);
      if (diffScope === "commit" && selectedSha) params.set("sha", selectedSha);
      if (selectedFile) params.set("filePath", selectedFile);
      const res = await fetch(`/zhimengyuan/api/git/diff?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setDiffText(data.diff || "");
      setActiveLineIdx(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStatus();
  }, [activeCwd]);

  useEffect(() => {
    void loadDiff();
  }, [diffScope, baseRef, selectedSha, selectedFile, activeCwd]);

  const handleCommit = async () => {
    if (!commitMsg.trim()) return;
    setCommitting(true);
    setError("");
    try {
      const res = await fetch("/zhimengyuan/api/git/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: activeCwd || undefined, message: commitMsg.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setCommitMsg("");
      await loadStatus();
      await loadDiff();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCommitting(false);
    }
  };

  const addAnnotation = (line: ParsedDiffLine) => {
    const comment = draftComment.trim();
    if (!comment) return;
    setAnnotations((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        filePath: line.filePath || selectedFile || "(diff)",
        lineNo: line.lineNo,
        lineText: line.text.slice(0, 160),
        comment,
      },
    ]);
    setDraftComment("");
    setActiveLineIdx(null);
  };

  const sendAnnotationsToAgent = () => {
    if (!annotations.length) return;
    const blocks = annotations.map((a, idx) => {
      const loc = a.lineNo ? `${a.filePath}:${a.lineNo}` : a.filePath;
      return `${idx + 1}. \`${loc}\`\n   代码: \`${a.lineText.trim()}\`\n   批注: ${a.comment}`;
    });
    const text = `请根据以下 Diff 行级 Review 批注进行修改：\n\n${blocks.join("\n\n")}`;
    window.dispatchEvent(new CustomEvent("zmy-send-to-composer", { detail: { text, autoFocus: true } }));
    useStudioStore.getState().setOpen(false);
    setAnnotations([]);
  };

  return (
    <div className="zmy-pane">
      <div className="zmy-toolbar">
        <span className="zmy-badge">{branch || "HEAD"}</span>
        <div className="zmy-seg">
          {(["unstaged", "branch", "commit"] as const).map((sc) => (
            <button
              key={sc}
              type="button"
              className={`zmy-seg-btn ${diffScope === sc ? "active" : ""}`}
              onClick={() => setDiffScope(sc)}
            >
              {sc === "unstaged" ? "未暂存" : sc === "branch" ? "分支对比" : "提交"}
            </button>
          ))}
        </div>
        <button type="button" className="zmy-icon-btn" onClick={() => { void loadStatus(); void loadDiff(); }} title="刷新">
          <RefreshCw size={14} className={loading ? "zmy-spin" : ""} />
        </button>
      </div>

      {annotations.length > 0 && (
        <div className="zmy-review-bar">
          <span className="zmy-review-count">已添加 {annotations.length} 条行级批注</span>
          <div className="zmy-spacer" />
          <button type="button" className="zmy-icon-btn" onClick={() => setAnnotations([])} title="清空批注">
            <Trash2 size={13} />
          </button>
          <button type="button" className="zmy-primary-btn" onClick={sendAnnotationsToAgent}>
            <Send size={13} />
            <span>发送到对话</span>
          </button>
        </div>
      )}

      {diffScope === "branch" && (
        <div className="zmy-row">
          <input
            className="zmy-input"
            value={baseRef}
            onChange={(e) => setBaseRef(e.target.value)}
            placeholder="Base ref (e.g. main / HEAD~1)"
          />
        </div>
      )}

      {diffScope === "commit" && (
        <div className="zmy-row">
          <select
            className="zmy-input"
            value={selectedSha}
            onChange={(e) => setSelectedSha(e.target.value)}
          >
            <option value="">选择提交...</option>
            {commits.map((c) => (
              <option key={c.sha} value={c.sha}>
                {c.shortSha} · {c.subject} ({c.relativeDate})
              </option>
            ))}
          </select>
        </div>
      )}

      {error && <div className="zmy-error">{error}</div>}

      <div className="zmy-files">
        <button
          type="button"
          className={`zmy-file-chip ${selectedFile === "" ? "active" : ""}`}
          onClick={() => setSelectedFile("")}
        >
          全部变更 ({files.length})
        </button>
        {files.slice(0, 30).map((f) => (
          <button
            key={f.path}
            type="button"
            className={`zmy-file-chip ${selectedFile === f.path ? "active" : ""}`}
            onClick={() => setSelectedFile(f.path)}
          >
            <FileCode2 size={12} />
            <span>{f.path}</span>
          </button>
        ))}
      </div>

      <pre className="zmy-diff-view">
        {parsedLines.length > 0
          ? parsedLines.map((line) => {
              const cls =
                line.kind === "add" ? "zmy-diff-add" :
                line.kind === "del" ? "zmy-diff-del" :
                line.kind === "hunk" ? "zmy-diff-hunk" : "";
              const annotatable = line.kind === "add" || line.kind === "del" || line.kind === "ctx";
              const lineAnnotations = annotations.filter(
                (a) => a.filePath === (line.filePath || selectedFile || "(diff)") && a.lineNo === line.lineNo && a.lineText === line.text.slice(0, 160),
              );
              return (
                <React.Fragment key={line.index}>
                  <div
                    className={`zmy-diff-line ${cls} ${annotatable ? "is-annotatable" : ""}`}
                    onClick={() => {
                      if (!annotatable) return;
                      setActiveLineIdx((cur) => (cur === line.index ? null : line.index));
                      setDraftComment("");
                    }}
                    data-tooltip={annotatable ? "点击此行添加 Review 批注" : undefined}
                  >
                    <span className="zmy-diff-ln">{line.lineNo ?? ""}</span>
                    <span className="zmy-diff-code">{line.text}</span>
                    {annotatable && <MessageSquarePlus size={12} className="zmy-diff-add-comment-ic" />}
                  </div>
                  {lineAnnotations.map((a) => (
                    <div key={a.id} className="zmy-diff-note">
                      <span>💬 {a.comment}</span>
                      <button
                        type="button"
                        className="zmy-diff-note-del"
                        onClick={() => setAnnotations((prev) => prev.filter((x) => x.id !== a.id))}
                        title="删除批注"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  {activeLineIdx === line.index && (
                    <div className="zmy-diff-comment-box" onClick={(e) => e.stopPropagation()}>
                      <input
                        className="zmy-input"
                        autoFocus
                        value={draftComment}
                        onChange={(e) => setDraftComment(e.target.value)}
                        placeholder={`针对 ${line.filePath || "当前文件"}${line.lineNo ? `:${line.lineNo}` : ""} 写下修改意见...`}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addAnnotation(line);
                          } else if (e.key === "Escape") {
                            setActiveLineIdx(null);
                          }
                        }}
                      />
                      <button type="button" className="zmy-primary-btn" onClick={() => addAnnotation(line)}>
                        添加
                      </button>
                    </div>
                  )}
                </React.Fragment>
              );
            })
          : <span data-i18n="当前视角下暂无代码变更" />}
      </pre>

      <div className="zmy-commit-bar">
        <input
          className="zmy-input"
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          placeholder="输入 Commit Message..."
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void handleCommit();
          }}
        />
        <button
          type="button"
          className="zmy-primary-btn"
          disabled={committing || !commitMsg.trim()}
          onClick={() => void handleCommit()}
        >
          <GitCommitHorizontal size={14} />
          <span>{committing ? "提交中..." : "一键 Commit"}</span>
        </button>
      </div>
    </div>
  );
};
