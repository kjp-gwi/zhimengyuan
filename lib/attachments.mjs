import fs from "node:fs";
import path from "node:path";

export function safeDecodeURIComponent(raw, fallback = "") {
  try {
    return decodeURIComponent(raw);
  } catch {
    return fallback;
  }
}

export function createAttachmentStore(uploadsDir) {
  function resolveUploadFilePath(storedName) {
    if (typeof storedName !== "string" || !storedName.trim()) return null;
    const base = path.basename(storedName);
    if (base !== storedName || base === "." || base === "..") return null;
    const fullPath = path.resolve(uploadsDir, base);
    if (!fullPath.startsWith(uploadsDir + path.sep)) return null;
    return fullPath;
  }

  function extractAttachmentStoredName(att) {
    if (!att || typeof att !== "object") return "";
    if (typeof att.storedName === "string" && att.storedName.trim()) return path.basename(att.storedName.trim());
    if (typeof att.url === "string") {
      const m = att.url.match(/\/api\/uploads\/([^/?#]+)/);
      if (m) return path.basename(safeDecodeURIComponent(m[1], ""));
    }
    return "";
  }

  function collectThreadAttachmentNames(thread) {
    const names = new Set();
    for (const list of [thread?.turns || [], thread?.queuedTurns || [], thread?.deletedQueuedTurns || []]) {
      for (const item of list) {
        for (const att of item?.attachments || []) {
          const stored = extractAttachmentStoredName(att);
          if (stored) names.add(stored);
        }
      }
    }
    return names;
  }

  function cleanupOrphanedUploads(removedThread, remainingThreads) {
    const candidateNames = collectThreadAttachmentNames(removedThread);
    if (!candidateNames.size) return;
    const stillReferenced = new Set();
    for (const t of remainingThreads || []) {
      for (const name of collectThreadAttachmentNames(t)) stillReferenced.add(name);
    }
    for (const name of candidateNames) {
      if (stillReferenced.has(name)) continue;
      const fullPath = resolveUploadFilePath(name);
      if (!fullPath) continue;
      try {
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      } catch {
        // Best-effort orphan attachment cleanup
      }
    }
  }

  function buildAttachmentPromptSuffix(attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) return "";
    const lines = ["\n\n[用户上传的附件]"];
    for (const att of attachments) {
      lines.push(`- 文件名: ${att.name} (${att.size} bytes, ${att.mime || "application/octet-stream"})`);
      const resolvedPath = resolveUploadFilePath(extractAttachmentStoredName(att));
      if (resolvedPath) lines.push(`  本地路径: ${resolvedPath}`);
      if (att.textPreview) {
        lines.push("  文件内容节选:\n```\n" + att.textPreview + "\n```");
      }
    }
    return lines.join("\n");
  }

  return {
    resolveUploadFilePath,
    extractAttachmentStoredName,
    collectThreadAttachmentNames,
    cleanupOrphanedUploads,
    buildAttachmentPromptSuffix,
  };
}
