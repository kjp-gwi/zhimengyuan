import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function createUploadsRouter({
  uploadsDir,
  maxUploadBytes,
  textExtRe,
  safeDecodeURIComponent,
  readRawBody,
  isOfficeFile,
  parseOfficeFile,
  resolveUploadFilePath,
  sendJson,
}) {
  return async function handleUploadsRoute(req, res, pathname) {
    if (pathname === "/api/uploads" && req.method === "POST") {
      const headerName = String(req.headers["x-file-name"] || "upload.bin");
      const rawName = safeDecodeURIComponent(headerName, headerName);
      const safeBase = path.basename(rawName).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").slice(0, 120) || "upload.bin";
      const mime = String(req.headers["content-type"] || "application/octet-stream").split(";")[0].trim();
      const buf = await readRawBody(req, maxUploadBytes);
      if (!buf.length) {
        sendJson(res, 400, { error: "空文件无法上传" });
        return true;
      }
      fs.mkdirSync(uploadsDir, { recursive: true });
      const id = `f-${crypto.randomBytes(6).toString("hex")}`;
      const storedName = `${id}-${safeBase}`;
      const fullPath = path.join(uploadsDir, storedName);
      fs.writeFileSync(fullPath, buf);
      let textPreview = null;
      if ((mime.startsWith("text/") || mime === "application/json" || textExtRe.test(safeBase)) && buf.length <= 64 * 1024) {
        textPreview = buf.toString("utf8").slice(0, 12000);
      } else if (isOfficeFile(safeBase)) {
        try {
          textPreview = parseOfficeFile(fullPath, safeBase).text.slice(0, 12000);
        } catch {}
      }
      sendJson(res, 201, {
        id,
        name: safeBase,
        storedName,
        size: buf.length,
        mime,
        url: `/zhimengyuan/api/uploads/${encodeURIComponent(storedName)}`,
        ...(textPreview !== null ? { textPreview } : {}),
      });
      return true;
    }

    const uploadGetMatch = pathname.match(/^\/api\/uploads\/([^/]+)$/);
    if (uploadGetMatch && req.method === "GET") {
      let decodedName = "";
      try {
        decodedName = decodeURIComponent(uploadGetMatch[1]);
      } catch {
        sendJson(res, 400, { error: "无效的附件名称" });
        return true;
      }
      const storedName = path.basename(decodedName);
      const fullPath = resolveUploadFilePath(storedName);
      if (!fullPath || !fs.existsSync(fullPath)) {
        sendJson(res, 404, { error: "附件不存在" });
        return true;
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(storedName)}`,
        "Cache-Control": "private, max-age=3600",
      });
      fs.createReadStream(fullPath).pipe(res);
      return true;
    }

    return false;
  };
}
