import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PREVIEW_TYPES = new Map(Object.entries({
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  pdf: "application/pdf", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", m4v: "video/mp4",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg",
}));

const ALLOWED_EXT_RE = /^(docx?|xlsx?|pptx?|odt|ods|odp|zip|rar|7z|tar|gz|txt|csv|tsv|json|md|markdown|html?|svg|log|patch|py|js|sql|xml|yaml|yml|epub)$/;
const SENSITIVE_REL_RE = /(^|\/)\.|[\x00-\x1f\\]|credential|secret|token|passw|api_?key|id_(rsa|ecdsa|ed25519)/i;

function fileKey(thread, turn, abs, st) {
  return crypto.createHash("sha256").update(JSON.stringify([
    thread.id, turn.id, abs, st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs,
  ])).digest("hex");
}

export function createChatFilesHandler({
  defaultWorkspacePath,
  worktreesRoot,
  workspaceRootFor,
  isManagedWorktreePath,
  isTerminalAuthorized,
  lookup,
  extractReplyFileRefs,
  safeDecodeURIComponent,
  redactSecrets,
  sendJson,
}) {
  function replyFiles(thread, turn) {
    const files = new Map();
    const workspace = path.resolve(workspaceRootFor(thread));
    if (!fs.existsSync(workspace)) return files;
    const canonical = fs.realpathSync(workspace);
    const shared = process.env.CHAT_EXPORT_DIR;
    for (const ref of extractReplyFileRefs(turn.content)) {
      const raw = safeDecodeURIComponent(ref.split(/[?#]/)[0], "");
      if (!raw || raw.split("/").includes("..")) continue;
      const legacy = raw.startsWith("sandbox:/mnt/data/");
      if (legacy && (!shared || !fs.existsSync(shared) || thread.worktreePath || !fs.existsSync(defaultWorkspacePath) || canonical !== fs.realpathSync(defaultWorkspacePath))) continue;
      const root = legacy ? fs.realpathSync(shared) : path.join(canonical, "artifacts");
      let target = legacy ? raw.slice("sandbox:/mnt/data/".length) : raw.replace(/^file:\/\//i, "");
      if (target.startsWith(workspace + path.sep)) target = canonical + target.slice(workspace.length);
      const abs = path.resolve(legacy ? root : canonical, target);
      if (!abs.startsWith(root + path.sep)) continue;
      const rel = path.relative(root, abs);
      const name = path.basename(abs);
      if (SENSITIVE_REL_RE.test(rel) || redactSecrets(rel) !== rel) continue;
      const ext = path.extname(name).slice(1).toLowerCase();
      const type = PREVIEW_TYPES.get(ext);
      if (!type && !ALLOWED_EXT_RE.test(ext)) continue;
      if (files.has(abs)) { files.get(abs).refs.push(ref); continue; }
      try {
        const st = fs.lstatSync(abs);
        if (!st.isFile() || st.nlink !== 1 || !st.size || fs.realpathSync(abs) !== abs) continue;
        const timestamp = Date.parse(turn.createdAt || turn.delivery?.updatedAt);
        if (Number.isFinite(timestamp) && st.mtimeMs > timestamp + 2000) continue;
        fs.accessSync(abs, fs.constants.R_OK);
        const key = fileKey(thread, turn, abs, st);
        files.set(abs, { key, name, size: st.size, type, refs: [ref] });
      } catch (error) {
        if (!["ENOENT", "ENOTDIR", "EACCES", "ELOOP", "EPERM"].includes(error.code)) throw error;
      }
    }
    return files;
  }

  return function sendChatFile(req, res, [, threadId, turnId, key, preview]) {
    res.setHeader("Cache-Control", "private, no-store");
    if (!isTerminalAuthorized(req)) return sendJson(res, 403, { error: "请先登录" });
    const thread = lookup(safeDecodeURIComponent(threadId));
    const turn = thread?.turns.find((t) => t.id === safeDecodeURIComponent(turnId) && t.role === "assistant" && !t.imported);
    const missing = () => sendJson(res, 404, { error: "原文件已更改或不可用" });
    if (!turn || (thread.worktreePath && !isManagedWorktreePath(path.resolve(thread.worktreePath), path.resolve(worktreesRoot)))) return missing();
    const files = replyFiles(thread, turn);
    if (!key) return sendJson(res, 200, { files: [...files.values()] });
    const [abs, file] = [...files].find(([, f]) => f.key === key) || [];
    if (!file || (preview && !file.type)) return missing();
    const { size, name } = file;
    let start = 0, end = size - 1;
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m?.[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
      else start = m?.[2] ? Math.max(0, size - Number(m[2])) : size;
      if (start > end) return res.writeHead(416, { "Content-Range": "bytes */" + size }).end();
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    let fd;
    try {
      fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || fs.realpathSync(abs) !== abs || fileKey(thread, turn, abs, st) !== key) return missing();
      res.writeHead(range ? 206 : 200, {
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Type": preview ? file.type : "application/octet-stream",
        "Content-Disposition": (preview ? "inline" : "attachment") + "; filename*=UTF-8''" + encodeURIComponent(name).replaceAll("'", "%27"),
        "Cross-Origin-Resource-Policy": "same-origin",
      });
      if (req.method === "HEAD") return res.end();
      const stream = fs.createReadStream(abs, { fd, start, end });
      fd = undefined;
      res.on("close", () => stream.destroy());
      stream.on("error", (error) => res.destroy(error)).pipe(res);
    } catch (error) {
      if (res.headersSent) return res.destroy(error);
      return missing();
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
}
