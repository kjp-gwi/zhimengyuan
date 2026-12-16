import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

export const CSS_BUNDLE_SOURCES = [
  "styles.css",
  "css/features.css",
  "css/wallpaper.css",
  "css/polish.css",
  "css/theme-editorial.css",
  "css/overlays.css",
  "css/today.css",
  "css/knowledge.css",
];

// URLs and validators must change when a rewritten import changes, even if the
// importing file itself was untouched. Use the same references for both passes.
const LOCAL_IMPORT = /((?:from\s+|import\s*\(\s*|\bimport\s*))(["'])(\.\.?\/[^"'?#]+\.js)(?:\?v=[^"'#]+)?(\2)/g;
const modulePath = (rel, specifier) => path.posix.join(path.posix.dirname(rel), specifier);

function versionImporters(publicDir, hashes, rawBuffers) {
  const imports = new Map();
  for (const rel of hashes.keys()) {
    if (!rel.endsWith(".js") || rel === "sw.js") continue;
    const source = rawBuffers.get(rel) ?? fs.readFileSync(path.join(publicDir, rel));
    const deps = new Set();
    for (const [, , , specifier] of source.toString("utf8").matchAll(LOCAL_IMPORT)) {
      const dep = modulePath(rel, specifier);
      if (hashes.has(dep)) deps.add(dep);
    }
    if (deps.size) imports.set(rel, deps);
  }

  // Traverse each reachable file once per entry, including cyclic imports.
  // Read only original digests so traversal and filesystem order don't matter.
  const originals = new Map(hashes);
  for (const rel of imports.keys()) {
    const reachable = new Set([rel]);
    for (const file of reachable) {
      for (const dep of imports.get(file) ?? []) reachable.add(dep);
    }
    const inputs = [...reachable].sort().map(file => [file, originals.get(file)]);
    hashes.set(rel, crypto.createHash("sha256").update(JSON.stringify(inputs)).digest("hex").slice(0, 8));
  }
}

function buildAssetStore(publicDir) {
  const hashes = new Map();
  const rawBuffers = new Map();
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(publicDir, full).split(path.sep).join("/");
        const buf = fs.readFileSync(full);
        const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
        hashes.set(rel, hash);
        // Cache text/icon assets (<2MB) in memory to eliminate per-request fs sync calls
        if (buf.length <= 2 * 1024 * 1024) {
          rawBuffers.set(rel, buf);
        }
      }
    }
  };
  walk(publicDir);
  versionImporters(publicDir, hashes, rawBuffers);

  // Coalesce the 6 render-blocking stylesheets into a single in-memory /styles.css bundle
  // (eliminates 5 HTTP requests + 5 nginx auth_request round-trips on every cold page load).
  const cssParts = [];
  for (const rel of CSS_BUNDLE_SOURCES) {
    const buf = rawBuffers.get(rel);
    if (buf) {
      cssParts.push(`/* === ${rel} === */\n${buf.toString("utf8")}`);
    }
  }
  if (cssParts.length > 1) {
    const bundledCss = Buffer.from(cssParts.join("\n\n"), "utf8");
    const bundleHash = crypto.createHash("sha256").update(bundledCss).digest("hex").slice(0, 8);
    rawBuffers.set("styles.css", bundledCss);
    hashes.set("styles.css", bundleHash);
  }

  return { hashes, rawBuffers };
}

export function createStaticHandler(publicDir, { version = "", releasedAt = "" } = {}) {
  const { hashes: assetHashes, rawBuffers } = buildAssetStore(publicDir);
  const transformedCache = new Map();
  const gzCache = new Map();
  const brCache = new Map();
  const MAX_COMPRESSED_CACHE_BYTES = 32 * 1024 * 1024;
  let compressedCacheBytes = 0;

  const rewriteHtml = (rawText) => {
    let out = rawText;
    if (version) out = out.replaceAll("{{APP_VERSION}}", version);
    if (releasedAt) out = out.replaceAll("{{RELEASED_AT}}", releasedAt);
    out = out.replace(
      /(["']\/zhimengyuan\/)([^"'?#]+\.(?:css|js|svg|woff2))(?:\?v=[^"'#]+)?(["'])/g,
      (match, prefix, relPath, suffix) => {
        const hash = assetHashes.get(relPath);
        return hash ? `${prefix}${relPath}?v=${hash}${suffix}` : match;
      }
    );
    return out;
  };

  const rewriteJs = (rel, rawText) => rawText.replace(
    LOCAL_IMPORT,
    (match, prefix, quote, specifier, endQuote) => {
      const hash = assetHashes.get(modulePath(rel, specifier));
      return hash ? `${prefix}${quote}${specifier}?v=${hash}${endQuote}` : match;
    }
  );

  const getAssetBuffer = (fullPath, ext) => {
    const rel = path.relative(publicDir, fullPath).split(path.sep).join("/");
    if (rel === "index.html" || ext === ".js") {
      let cached = transformedCache.get(rel);
      if (!cached) {
        const rawText = rawBuffers.has(rel) ? rawBuffers.get(rel).toString("utf8") : fs.readFileSync(fullPath, "utf8");
        const rewritten = rel === "index.html"
          ? rewriteHtml(rawText)
          : (rel === "sw.js" ? (version ? rawText.replaceAll("{{APP_VERSION}}", version) : rawText) : rewriteJs(rel, rawText));
        cached = Buffer.from(rewritten, "utf8");
        transformedCache.set(rel, cached);
      }
      return cached;
    }
    return rawBuffers.get(rel) || null;
  };

  const getCompressed = (rel, raw, encoding) => {
    const cache = encoding === "br" ? brCache : gzCache;
    let buf = cache.get(rel);
    if (buf) return buf;
    buf = encoding === "br"
      ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
      : zlib.gzipSync(raw, { level: 6 });
    if (compressedCacheBytes + buf.length <= MAX_COMPRESSED_CACHE_BYTES) {
      cache.set(rel, buf);
      compressedCacheBytes += buf.length;
    }
    return buf;
  };

  return function serveStatic(res, pathname, searchParams = null, req = null) {
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let fullPath = path.resolve(publicDir, rel);
    const knownInMem = rawBuffers.has(rel);
    if (
      !(fullPath === publicDir || fullPath.startsWith(publicDir + path.sep)) ||
      (!knownInMem && (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()))
    ) {
      fullPath = path.join(publicDir, "index.html");
    }
    const effectiveRel = path.relative(publicDir, fullPath).split(path.sep).join("/");
    const ext = path.extname(fullPath);
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const hasVersionParam = Boolean(searchParams?.get("v"));
    const cacheControl = ext === ".html"
      ? "no-store, no-cache, must-revalidate"
      : hasVersionParam
        ? "public, max-age=31536000, immutable"
        : "public, max-age=3600";
    const assetHash = assetHashes.get(effectiveRel);
    const etag = assetHash ? `W/"${assetHash}${effectiveRel === "index.html" && version ? `-${version}` : ""}"` : "";
    const headers = {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      "Vary": "Accept-Encoding",
      ...(etag ? { "ETag": etag } : {}),
    };

    // Fast 304 Not Modified for conditional requests (zero body transfer)
    const inm = req?.headers?.["if-none-match"];
    if (etag && ext !== ".html" && inm && String(inm).split(",").some((t) => t.trim() === etag || t.trim() === "*")) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    const compressible = ext === ".html" || ext === ".css" || ext === ".js" || ext === ".json" || ext === ".svg";
    const transformed = getAssetBuffer(fullPath, ext);
    if ((res._acceptsBrotli || res._acceptsGzip) && compressible) {
      const raw = transformed || fs.readFileSync(fullPath);
      if (raw.length >= 1024) {
        const encoding = res._acceptsBrotli ? "br" : "gzip";
        const compressed = getCompressed(effectiveRel, raw, encoding);
        headers["Content-Encoding"] = encoding;
        headers["Content-Length"] = String(compressed.length);
        res.writeHead(200, headers);
        res.end(compressed);
        return;
      }
      headers["Content-Length"] = String(raw.length);
      res.writeHead(200, headers);
      res.end(raw);
      return;
    }
    if (transformed) {
      headers["Content-Length"] = String(transformed.length);
      res.writeHead(200, headers);
      res.end(transformed);
      return;
    }
    res.writeHead(200, headers);
    fs.createReadStream(fullPath).pipe(res);
  };
}
