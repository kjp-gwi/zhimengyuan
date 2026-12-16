import fs from "node:fs";
import path from "node:path";

const RELEASE_ID_RE = /^release-[0-9A-Za-z._-]+$/;

export function isValidReleaseId(releaseId) {
  return typeof releaseId === "string" && RELEASE_ID_RE.test(releaseId.trim());
}

function formatTimestamp(ms) {
  const dt = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}.${pad(dt.getMonth() + 1)}.${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export function listReleases({ releaseRoot, currentLink, currentVersion, busyCount = 0 }) {
  let currentReleaseId = null;
  try {
    currentReleaseId = path.basename(fs.realpathSync(currentLink));
  } catch {}

  const releases = [];
  try {
    const entries = fs.readdirSync(releaseRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !RELEASE_ID_RE.test(entry.name)) continue;
      const dir = path.join(releaseRoot, entry.name);
      const pkgFile = path.join(dir, "package.json");
      const srvFile = path.join(dir, "server.mjs");
      if (!fs.existsSync(pkgFile) || !fs.existsSync(srvFile)) continue;

      let version = "unknown";
      let releasedAt = "";
      let gitSha = "";
      let sortMs = 0;

      try {
        const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
        if (pkg?.version) version = `v${pkg.version}`;
      } catch {}

      try {
        const meta = JSON.parse(fs.readFileSync(path.join(dir, "RELEASE_META.json"), "utf8"));
        if (meta?.releasedAt) {
          const parsed = Date.parse(meta.releasedAt);
          if (!Number.isNaN(parsed)) {
            sortMs = parsed;
            releasedAt = formatTimestamp(parsed);
          }
        }
        if (meta?.gitSha) gitSha = String(meta.gitSha);
      } catch {}

      if (!sortMs) {
        try {
          sortMs = fs.statSync(dir).mtimeMs;
          releasedAt = formatTimestamp(sortMs);
        } catch {}
      }

      releases.push({
        id: entry.name,
        version,
        releasedAt,
        gitSha,
        isCurrent: entry.name === currentReleaseId,
        _sortMs: sortMs,
      });
    }
  } catch {}

  releases.sort((a, b) => b._sortMs - a._sortMs);
  return {
    currentReleaseId,
    currentVersion,
    busyCount,
    releases: releases.slice(0, 10).map(({ _sortMs, ...rest }) => rest),
  };
}

export function requestRollback({ releaseId: rawId, releaseRoot, currentLink, dataDir, requestDir = dataDir }) {
  const releaseId = typeof rawId === "string" ? rawId.trim() : "";
  if (!isValidReleaseId(releaseId)) {
    return { status: 400, body: { error: "无效的版本标识" } };
  }
  const targetDir = path.join(releaseRoot, releaseId);
  if (!fs.existsSync(path.join(targetDir, "server.mjs")) || !fs.existsSync(path.join(targetDir, "package.json"))) {
    return { status: 404, body: { error: "目标版本不存在或不完整" } };
  }
  if (fs.existsSync(path.join(dataDir, "store.sqlite")) && !fs.existsSync(path.join(targetDir,"lib/sqlite-store.mjs"))) {
    return { status: 409, body: { error: "旧版本不支持 SQLite，请先停写并导出最新数据" } };
  }
  let currentReleaseId = null;
  try {
    currentReleaseId = path.basename(fs.realpathSync(currentLink));
  } catch {}
  if (currentReleaseId && currentReleaseId === releaseId) {
    return { status: 409, body: { error: "当前已运行该版本，无需回退" } };
  }
  let targetVersion = releaseId;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(targetDir, "package.json"), "utf8"));
    if (pkg?.version) targetVersion = `v${pkg.version}`;
  } catch {}

  const reqPath = path.join(requestDir, ".rollback-request.json");
  const tmpPath = `${reqPath}.${process.pid}.tmp`;
  fs.writeFileSync(
    tmpPath,
    JSON.stringify({ releaseId, targetVersion, requestedAt: new Date().toISOString() }, null, 2) + "\n",
    "utf8",
  );
  // Publish only complete requests and never replace one awaiting pickup.
  try {
    fs.linkSync(tmpPath, reqPath);
  } catch (error) {
    if (error.code === "EEXIST") return { status: 409, body: { error: "已有待处理的回退请求" } };
    throw error;
  } finally {
    fs.unlinkSync(tmpPath);
  }
  return { status: 202, body: { ok: true, releaseId, targetVersion } };
}
