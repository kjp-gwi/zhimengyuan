import { lineLabel, parseDiffLines, type ReviewLine } from "./patch";

export interface ReviewTarget {
  threadId: string;
  cwd: string;
}

export interface Snapshot {
  diff: string;
  version: string;
  worktree: string;
  base: string;
  head: string;
  scope: "unstaged" | "commit" | "branch";
  baseRef: string | null;
}

export interface Note {
  id: string;
  source: Omit<Snapshot, "diff">;
  url: string;
  line: ReviewLine;
  comment: string;
  conflicted?: boolean;
}

export interface Notebook {
  notes: Note[];
  editing: Note | null;
}

// The drawer unmounts on tab changes. Keep edits in this page only, never in
// the Studio preference store or a second persistent copy of the transcript.
export const notebooks = new Map<string, Notebook>();
export const notebookKey = ({ threadId, cwd }: ReviewTarget) => JSON.stringify([threadId, cwd]);

export function currentTarget(): ReviewTarget {
  const detail = { threadId: "", cwd: "" };
  window.dispatchEvent(new CustomEvent("zmy-review-target", { detail }));
  return detail;
}

export async function readGit<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "读取 Git 差异失败");
  return data;
}

export function reviewSource(snapshot: Snapshot) {
  const { worktree, head, base, version, scope, baseRef } = snapshot;
  return { worktree, head, base, version, scope, baseRef };
}

export function noteScope(note: Note) {
  const { scope, head, baseRef } = note.source;
  return scope === "commit" ? "提交 " + head.slice(0, 8) : scope === "branch" ? baseRef + " → HEAD" : "未暂存";
}

export async function changedNotes(notes: Note[], signal?: AbortSignal): Promise<Note[]> {
  const groups = new Map<string, Note[]>();
  for (const note of notes) {
    const group = groups.get(note.url) ?? [];
    group.push(note);
    groups.set(note.url, group);
  }
  const stale: Note[] = [];
  for (const [url, group] of groups) {
    const snapshot = await readGit<Snapshot>(url, signal);
    const rows = parseDiffLines(snapshot.diff);
    for (const note of group) {
      const row = rows[note.line.index];
      if (!snapshot.version || note.source.version !== snapshot.version ||
          note.source.worktree !== snapshot.worktree || note.source.base !== snapshot.base ||
          note.source.head !== snapshot.head || !row || row.kind !== note.line.kind ||
          row.newLine !== note.line.newLine || row.oldLine !== note.line.oldLine ||
          row.newPath !== note.line.newPath || row.oldPath !== note.line.oldPath ||
          row.text !== note.line.text) stale.push(note);
    }
  }
  return stale;
}

const prefix = "【执梦园代码批注 ";
interface Handoff { key: string; notes: Note[]; text: string }
const handoffs = new Map<string, Handoff>();

export function fillReviewDraft(target: ReviewTarget, notes: Note[]) {
  const key = notebookKey(target);
  if (notebookKey(currentTarget()) !== key) throw new Error("目标会话或工作树已变化，批注已保留");
  const marker = prefix + crypto.randomUUID() + "】";
  const blocks = notes.map((note, index) => {
    const { source, line } = note;
    const origin = [noteScope(note), "基线 " + source.base.slice(0, 12), "版本 " + source.head.slice(0, 12),
      "工作树 " + source.worktree.slice(0, 12), "差异 " + source.version.slice(0, 12)].join(" · ");
    const snippet = line.kind === "file" ? "" : "\n代码片段 " + JSON.stringify(line.text.slice(0, 400));
    return (index + 1) + ". " + JSON.stringify(lineLabel(line)) + "\n" + origin + snippet + "\n批注 " + note.comment;
  });
  const text = [marker, "请根据以下批注修改，若原文变化请先核对位置。", ...blocks].join("\n\n");
  const detail = { ...target, text, autoFocus: true, accepted: false };
  window.dispatchEvent(new CustomEvent("zmy-send-to-composer", { detail }));
  if (!detail.accepted) throw new Error("未能填入目标草稿，批注已保留");
  // An expired handoff fails closed, leaving the composer's text available.
  if (handoffs.size >= 256) handoffs.delete(handoffs.keys().next().value!);
  handoffs.set(marker, { key, notes, text });
}

interface ReviewCheck extends ReviewTarget {
  content: string;
  promise: Promise<void> | null;
}

async function checkDraft(detail: ReviewCheck) {
  const key = notebookKey(detail);
  const blocks = new Set<Handoff>();
  const text = detail.content;
  // Match each original block at its own position. The quoted code can itself
  // contain a marker, so do not rescan text already checked as part of a block.
  for (let at = text.indexOf(prefix); at >= 0;) {
    const end = text.indexOf("】", at);
    const block = end >= 0 && handoffs.get(text.slice(at, end + 1));
    if (!block || block.key !== key || !text.startsWith(block.text, at)) {
      throw new Error("批注内容或所属会话已变，请移除该段并重新选择");
    }
    blocks.add(block);
    at = text.indexOf(prefix, at + block.text.length);
  }
  const changed = new Set(await changedNotes([...blocks].flatMap(block => block.notes)));
  if (changed.size) {
    const book = notebooks.get(key) ?? { notes: [], editing: null };
    const saved = new Map(book.notes.map(note => [note.id, note]));
    for (const block of blocks) {
      if (!block.notes.some(note => changed.has(note))) continue;
      for (const note of block.notes) {
        if (!saved.has(note.id)) saved.set(note.id, { ...note, conflicted: changed.has(note) });
      }
    }
    notebooks.set(key, { ...book, notes: [...saved.values()] });
    throw new Error("代码已变，未发送。请移除旧批注段，在代码变更中重选，原批注已保留");
  }
}

export function verifyReview(event: Event) {
  const detail = (event as CustomEvent<ReviewCheck>).detail;
  if (detail.content.includes(prefix)) detail.promise = checkDraft(detail);
}
