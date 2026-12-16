#!/usr/bin/env node
/**
 * Read-only weekly health & error audit for zhimengyuan WebUI.
 * Designed for Hermes weekly self-governance cron jobs (human-in-the-loop).
 *
 * Usage:
 *   node scripts/weekly-audit.mjs [--days 7] [--store <path>] [--quota-dir <path>] [--json]
 */
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const days = Math.max(1, Number(getArg("--days", "7")) || 7);
const legacyPath = getArg("--store", process.env.WEBUI_STORE_PATH || path.resolve(process.env.DATA_DIR || "data", "store.json"));
const sqlitePath = path.join(path.dirname(legacyPath), "store.sqlite");
const storePath = fs.existsSync(sqlitePath) || fs.existsSync(sqlitePath + ".active") ? sqlitePath : legacyPath;
const quotaDir = getArg("--quota-dir", process.env.QUOTA_STATE_DIR || process.env.DATA_DIR || "data");
const asJson = args.includes("--json");

const cutoffMs = Date.now() - days * 86400 * 1000;
const report = {
  generatedAt: new Date().toISOString(),
  windowDays: days,
  storePath,
  summary: { totalRecent: 0, statusCounts: {}, providerCounts: {} },
  stuckThreads: [],
  queuedResidual: [],
  topErrors: [],
  duplicateTitles: [],
  quotas: [],
};

if (fs.existsSync(storePath)) {
  const store = storePath.endsWith(".sqlite")
    ? (await import("../lib/open-store.mjs")).readDatabase(storePath)
    : JSON.parse(fs.readFileSync(storePath, "utf8"));
  const threads = Array.isArray(store.threads) ? store.threads : [];
  const recent = threads.filter((t) => new Date(t.updatedAt || t.createdAt || 0).getTime() >= cutoffMs);
  report.summary.totalRecent = recent.length;

  const errorMap = new Map();
  const titleMap = new Map();

  for (const t of recent) {
    const st = t.liveRun?.status || "none";
    const prov = t.liveRun?.provider || t.activeProvider || "unknown";
    report.summary.statusCounts[st] = (report.summary.statusCounts[st] || 0) + 1;
    report.summary.providerCounts[prov] = (report.summary.providerCounts[prov] || 0) + 1;

    if (t.title) titleMap.set(t.title, (titleMap.get(t.title) || 0) + 1);

    const updatedMs = new Date(t.updatedAt || t.createdAt || 0).getTime();
    if (["running", "starting", "unknown"].includes(st) && Date.now() - updatedMs > 15 * 60 * 1000) {
      report.stuckThreads.push({ id: t.id, title: (t.title || "").slice(0, 40), status: st, provider: prov, updatedAt: t.updatedAt });
    }
    if (Array.isArray(t.queuedTurns) && t.queuedTurns.length > 0) {
      report.queuedResidual.push({ id: t.id, title: (t.title || "").slice(0, 40), queued: t.queuedTurns.length, status: st });
    }

    if (st === "failed" || t.liveRun?.error) {
      const rawErr = String(t.liveRun?.error || "").trim() || "(empty liveRun.error)";
      const key = `${prov} | ${rawErr.slice(0, 120)}`;
      const entry = errorMap.get(key) || { provider: prov, error: rawErr.slice(0, 160), count: 0, sampleThreadIds: [] };
      entry.count += 1;
      if (entry.sampleThreadIds.length < 3) entry.sampleThreadIds.push(t.id);
      errorMap.set(key, entry);
    }
  }

  report.topErrors = [...errorMap.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  report.duplicateTitles = [...titleMap.entries()]
    .filter(([, c]) => c >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([title, count]) => ({ title: title.slice(0, 50), count }));

  if (Array.isArray(store.quotas?.items)) {
    report.quotas = store.quotas.items.map((q) => ({
      provider: q.provider,
      status: q.status,
      plan: q.plan,
      usedPct: q.usedPct,
      windowLabel: q.windowLabel,
      resetIn: q.resetIn,
      observedAt: q.observedAt,
      error: q.error || null,
    }));
  }
} else {
  const error = `store not found: ${storePath}`;
  if (asJson) console.log(JSON.stringify({ error, storePath }));
  else console.error(error);
  process.exit(1);
}

// Check raw quota files freshness
for (const file of ["claude-quota.json", "agy-quota.json"]) {
  const full = path.join(quotaDir, file);
  if (fs.existsSync(full)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
      const ageMin = parsed.updatedAt ? Math.round((Date.now() - Number(parsed.updatedAt)) / 60000) : null;
      report.quotas.push({
        sourceFile: file,
        ageMin,
        primaryUsedPct: parsed.rateLimits?.primary?.usedPercent ?? null,
        secondaryUsedPct: parsed.rateLimits?.secondary?.usedPercent ?? null,
      });
    } catch {
      // ignore malformed snapshot
    }
  }
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const sc = report.summary.statusCounts;
const lines = [
  `## WebUI 周度巡检摘要（近 ${days} 天）`,
  `- **会话总数**：${report.summary.totalRecent}（完成 ${sc.completed || 0} / 失败 ${sc.failed || 0} / 中断 ${sc.interrupted || 0} / 运行中 ${sc.running || 0}）`,
  `- **卡死会话（>15m）**：${report.stuckThreads.length} 个；**队列残留**：${report.queuedResidual.length} 个`,
];

if (report.topErrors.length) {
  lines.push(`\n### 高频报错 Top ${report.topErrors.length}`);
  for (const e of report.topErrors) {
    lines.push(`- [${e.provider}] ×${e.count}：\`${e.error}\`（样本：${e.sampleThreadIds.join(", ")}）`);
  }
}

if (report.duplicateTitles.length) {
  lines.push(`\n### 高频重复标题（≥3 次）`);
  for (const d of report.duplicateTitles) {
    lines.push(`- ×${d.count}：${d.title}`);
  }
}

const lowQuotas = report.quotas.filter((q) => (typeof q.usedPct === "number" && q.usedPct <= 15) || (typeof q.secondaryUsedPct === "number" && q.secondaryUsedPct >= 85) || q.status === "stale");
if (lowQuotas.length) {
  lines.push(`\n### 额度预警 / 缓存异常`);
  for (const q of lowQuotas) {
    if (q.sourceFile) {
      lines.push(`- ${q.sourceFile}：5h 已用 ${q.primaryUsedPct}%，周已用 ${q.secondaryUsedPct}%（采样距今 ${q.ageMin ?? "?"} 分钟）`);
    } else {
      lines.push(`- ${q.provider}：状态=${q.status}，5h 剩 ${q.usedPct}%，${q.windowLabel}${q.error ? `（异常：${q.error}）` : ""}`);
    }
  }
}

console.log(lines.join("\n"));
