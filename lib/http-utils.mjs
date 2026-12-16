import zlib from "node:zlib";

export function sendJson(res, status, payload) {
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Accept-Encoding",
  };
  if (res._acceptsGzip && raw.length >= 1024) {
    const gz = zlib.gzipSync(raw, { level: 6 });
    headers["Content-Encoding"] = "gzip";
    headers["Content-Length"] = String(gz.length);
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }
  headers["Content-Length"] = String(raw.length);
  res.writeHead(status, headers);
  res.end(raw);
}

export function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 10 * 1024 * 1024) {
        reject(new Error("Payload too large"));
        raw = "";
        req.resume(); // drain remaining data so the 500 response can be flushed
        return;
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

export function readRawBody(req, maxBytes = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("文件过大（单文件上限 20MB）"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
