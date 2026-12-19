import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { GitCommitHorizontal, RefreshCw, FileCode2, MessageSquarePlus, ClipboardPlus, Trash2 } from "lucide-react";
import { useStudioStore } from "../stores/studioStore";
import { lineLabel, parseDiffLines, type ReviewLine } from "../review/patch";
import {
  changedNotes, fillReviewDraft, notebookKey, notebooks, noteScope, reviewSource,
  type Note, type Notebook, type Snapshot,
} from "../review/session";
import { useGitRead } from "../review/useGitRead";

interface GitStatus {
  branch: string;
  files: { path: string; worktreeStatus: string; untracked: boolean }[];
  recentCommits: { sha: string; shortSha: string; subject: string; relativeDate: string }[];
}

interface PanelProps { threadId: string }

const shortError = (error: unknown) => error instanceof Error ? error.message : String(error);

export const DiffPanel: React.FC<PanelProps> = ({ threadId }) => {
  const { diffScope, baseRef, selectedSha, selectedFile, activeCwd, setDiffScope, setBaseRef, setSelectedSha, setSelectedFile } = useStudioStore();
  const target = { threadId, cwd: activeCwd };
  const key = notebookKey(target);
  const [book, setBook] = useState<Notebook>(() => notebooks.get(key) ?? { notes: [], editing: null });
  const [reselect, setReselect] = useState<Note | null>(null);
  const [epoch, refresh] = useState(0);
  const [error, setError] = useState("");
  const [commitMsg, setCommitMsg] = useState("");
  const [committing, setCommitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const check = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const params = new URLSearchParams({ scope: diffScope });
  if (activeCwd) params.set("cwd", activeCwd);
  if (diffScope === "branch" && baseRef) params.set("baseRef", baseRef);
  if (diffScope === "commit" && selectedSha) params.set("sha", selectedSha);
  if (selectedFile) params.set("filePath", selectedFile);
  const url = diffScope === "commit" && !selectedSha ? "" : "/zhimengyuan/api/git/diff?" + params;
  const status = useGitRead<GitStatus>("/zhimengyuan/api/git/status?cwd=" + encodeURIComponent(activeCwd), epoch);
  const result = useGitRead<Snapshot>(url, epoch);
  const snapshot = result.data;
  const loading = status.loading || result.loading;
  const rows = useMemo(() => parseDiffLines(snapshot?.diff ?? "", selectedFile), [snapshot, selectedFile]);
  const { notes, editing } = book;
  const versionChanged = (note: Note) => note.url === url && snapshot && note.source.version !== snapshot.version;
  const noteChanged = (note: Note) => note.conflicted || versionChanged(note);
  const stale = notes.some(noteChanged);
  const files = useMemo(() => {
    if (diffScope === "unstaged") {
      return status.data?.files.filter(file => file.worktreeStatus !== " " && !file.untracked) ?? [];
    }
    if (selectedFile) return [{ path: selectedFile }];
    return rows.filter(row => row.kind === "file").map(row => ({ path: row.newPath || row.oldPath }));
  }, [status.data, diffScope, selectedFile, rows]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    setChecking(false);
    setError("");
    return () => { check.current?.abort(); check.current = null; };
  }, [url, epoch]);

  function save(next: Notebook) {
    if (!next.notes.length && !next.editing) notebooks.delete(key);
    else notebooks.set(key, next);
    setBook(next);
  }

  function choose(line: ReviewLine) {
    if (!snapshot?.version || checking) return;
    if (editing && !reselect) {
      if (editing.comment.trim()) {
        setError("请先保存当前批注，或取消编辑");
        return;
      }
    }
    const next = { id: reselect?.id || crypto.randomUUID(), source: reviewSource(snapshot),
      url, line, comment: reselect?.comment ?? "" };
    setError("");
    setReselect(null);
    save({ notes, editing: next });
  }

  function editComment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !editing.comment.trim() || versionChanged(editing)) return;
    const remaining = notes.filter(note => note.id !== editing.id);
    save({ notes: [...remaining, { ...editing, comment: editing.comment.trim() }], editing: null });
    setError("");
  }

  async function fillDraft() {
    if (check.current || !notes.length || editing || stale || reselect) return;
    const owner = new AbortController();
    check.current = owner;
    setChecking(true);
    setError("");
    try {
      const changed = await changedNotes(notes, owner.signal);
      if (owner.signal.aborted) return;
      if (changed.length) {
        save({ notes: notes.map(note => changed.includes(note) ? { ...note, conflicted: true } : note), editing: null });
        refresh(n => n + 1);
        return;
      }
      fillReviewDraft(target, notes);
      save({ notes: [], editing: null });
      useStudioStore.getState().setOpen(false);
    } catch (failure) {
      if (!owner.signal.aborted) setError(shortError(failure));
    } finally {
      if (!owner.signal.aborted) {
        check.current = null;
        setChecking(false);
      }
    }
  }

  async function handleCommit() {
    if (!commitMsg.trim() || committing || checking) return;
    setCommitting(true);
    setError("");
    try {
      const res = await fetch("/zhimengyuan/api/git/commit", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: activeCwd || undefined, message: commitMsg.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "提交失败");
      if (mounted.current) {
        setCommitMsg("");
        refresh(n => n + 1);
      }
    } catch (failure) {
      if (mounted.current) setError(shortError(failure));
    } finally {
      if (mounted.current) setCommitting(false);
    }
  }

  return (
    <div className="zmy-pane zmy-review">
      <div className="zmy-toolbar">
        <span className="zmy-badge">{status.data?.branch || "HEAD"}</span>
        <div className="zmy-seg">
          {(["unstaged", "branch", "commit"] as const).map(sc => (
            <button key={sc} type="button" aria-pressed={diffScope === sc}
              className={`zmy-seg-btn ${diffScope === sc ? "active" : ""}`} onClick={() => setDiffScope(sc)}>
              {sc === "unstaged" ? "未暂存" : sc === "branch" ? "分支对比" : "提交"}
            </button>
          ))}
        </div>
        <button type="button" className="zmy-icon-btn" onClick={() => refresh(n => n + 1)} aria-label="刷新代码变更">
          <RefreshCw size={14} className={loading ? "zmy-spin" : ""} />
        </button>
      </div>

      {diffScope === "branch" && (
        <div className="zmy-row">
          <label htmlFor="zmy-base">比较基线</label>
          <input className="zmy-input" id="zmy-base" value={baseRef} onChange={e => setBaseRef(e.target.value)} placeholder="HEAD~1" />
        </div>
      )}
      {diffScope === "commit" && (
        <div className="zmy-row">
          <label htmlFor="zmy-commit">查看提交</label>
          <select className="zmy-input" id="zmy-commit" value={selectedSha} onChange={e => setSelectedSha(e.target.value)}>
            <option value="">选择提交…</option>
            {status.data?.recentCommits.map(c => (
              <option key={c.sha} value={c.sha}>{c.shortSha} · {c.subject} ({c.relativeDate})</option>
            ))}
          </select>
        </div>
      )}

      <div className="zmy-files">
        <button type="button" className={`zmy-file-chip ${!selectedFile ? "active" : ""}`} onClick={() => setSelectedFile("")}>
          全部变更{diffScope === "unstaged" && " (" + files.length + ")"}
        </button>
        {files.slice(0, 30).map(f => (
          <button key={f.path} type="button" className={`zmy-file-chip ${selectedFile === f.path ? "active" : ""}`}
            onClick={() => setSelectedFile(f.path)}>
            <FileCode2 size={12} /><span>{f.path}</span>
          </button>
        ))}
      </div>
      {notes.length > 0 && (
        <div className="zmy-review-summary">
          <div className="zmy-review-bar">
            <span className="zmy-review-count">{notes.length} 条批注</span>
            <div className="zmy-spacer" />
            <button type="button" className="zmy-primary-btn" onClick={fillDraft}
              disabled={!!editing || !!reselect || stale || checking || committing || loading}>
              <ClipboardPlus size={14} />
              <span>{checking ? "正在核对…" : "核对并填入草稿"}</span>
            </button>
          </div>
          {notes.map(note => (
            <div key={note.id} className="zmy-diff-note">
              <span>{noteChanged(note) && <strong>代码已变，请重选 · </strong>}{noteScope(note)} · {lineLabel(note.line)}　{note.comment}</span>
              <button type="button" className="zmy-file-chip" disabled={checking || !!editing} onClick={() => setReselect(note)}>重选</button>
              <button type="button" className="zmy-diff-note-del" aria-label={"删除批注 " + lineLabel(note.line)}
                disabled={checking || editing?.id === note.id} onClick={() => { setReselect(null); save({ notes: notes.filter(n => n !== note), editing }); }}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {reselect && <div className="zmy-row" role="status">
        <span>请选择新的代码行或文件</span>
        <button type="button" className="zmy-file-chip" onClick={() => setReselect(null)}>取消重选</button>
      </div>}
      {editing && !reselect && (
        <form className="zmy-diff-comment-box" onSubmit={editComment} aria-labelledby="zmy-comment-label">
          <label id="zmy-comment-label" htmlFor="zmy-comment">批注 · {lineLabel(editing.line)}</label>
          <input id="zmy-comment" name="comment" className="zmy-input" autoFocus required pattern=".*\S.*"
            value={editing.comment} onChange={e => save({ notes, editing: { ...editing, comment: e.target.value } })} />
          {versionChanged(editing)
            ? <button type="button" className="zmy-file-chip" onClick={() => setReselect(editing)}>代码已变，请重选</button>
            : <button type="submit" className="zmy-primary-btn">添加</button>}
          <button type="button" className="zmy-file-chip" onClick={() => save({ notes, editing: null })}>取消</button>
        </form>
      )}
      <div role="status" className="zmy-review-status">{error || result.error || status.error || (stale && "批注依据已变，请重选后再填入草稿")}</div>
      <div className="zmy-diff-view" aria-busy={result.loading} data-i18n-ignore="">
        {rows.length > 0 && <div className="zmy-diff-line zmy-diff-heading">
          <span className="zmy-diff-ln">旧</span>
          <span className="zmy-diff-ln">新</span>
          <span>点选文件或代码行添加批注</span>
        </div>}
        {rows.length === 0 && <span>{result.loading ? "加载中…" : "当前视角下暂无代码变更"}</span>}
        {rows.map(line => {
          const cls = "zmy-diff-line zmy-diff-" + line.kind;
          if (line.kind === "meta" || line.kind === "hunk") {
            const text = line.text.startsWith("index ")
              ? line.text.replace(/[a-f0-9]{40,64}/g, sha => sha.slice(0, 8)) : line.text;
            return <div className={cls} key={line.index}>{text}</div>;
          }
          return (
            <button type="button" key={line.index} className={cls + " is-annotatable"}
              disabled={checking || !snapshot?.version} onClick={() => choose(line)}
              aria-label={"添加批注 " + lineLabel(line) + " " + line.text.slice(0, 100)}>
              {line.kind === "file" ? <span className="zmy-file-label">文件</span> : <>
                <span className="zmy-diff-ln" title="旧行号">{line.oldLine ?? ""}</span>
                <span className="zmy-diff-ln" title="新行号">{line.newLine ?? ""}</span>
              </>}
              <span className="zmy-diff-code">{line.kind === "file" ? lineLabel(line) : line.text}</span>
              <MessageSquarePlus size={13} className="zmy-diff-add-comment-ic" />
            </button>
          );
        })}
      </div>
      <div className="zmy-commit-bar">
        <label htmlFor="zmy-commit-message">提交说明</label>
        <input className="zmy-input" id="zmy-commit-message" value={commitMsg} onChange={e => setCommitMsg(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey)) void handleCommit(); }} />
        <button type="button" className="zmy-primary-btn" disabled={checking || committing || !commitMsg.trim()} onClick={handleCommit}>
          <GitCommitHorizontal size={14} />
          <span>{committing ? "提交中…" : "一键 Commit"}</span>
        </button>
      </div>
    </div>
  );
};
