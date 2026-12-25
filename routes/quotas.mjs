import fs from "node:fs";
import path from "node:path";

const QUOTA_PROVIDERS = new Set(["claude", "codex", "agy"]);

function normalizeSubscriptionExpiry(value) {
  if (value === null || value === undefined || value === "") return null;
  const str = String(value).trim();
  if (!str) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return undefined;
  const [y, m, d] = str.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return undefined;
  return str;
}

function mergeSubscriptionExpiries(quotas, store) {
  if (!quotas || !Array.isArray(quotas.items)) return quotas;
  const overrides = store?.subscriptionExpiries && typeof store.subscriptionExpiries === "object"
    ? store.subscriptionExpiries
    : {};
  return {
    ...quotas,
    items: quotas.items.map((item) => {
      const manual = normalizeSubscriptionExpiry(overrides[item.provider]) || null;
      if (manual) {
        return { ...item, subscriptionExpiresAt: manual, subscriptionExpirySource: "manual" };
      }
      if (item.subscriptionExpirySource === "manual") {
        return { ...item, subscriptionExpiresAt: null, subscriptionExpirySource: null };
      }
      return {
        ...item,
        subscriptionExpiresAt: item.subscriptionExpiresAt || null,
        subscriptionExpirySource: item.subscriptionExpiresAt ? (item.subscriptionExpirySource || "auto") : null,
      };
    }),
  };
}

export function createQuotasRouter({
  dataDir,
  quotaStateDir,
  quotaWaitMs,
  quotaTriggerCooldownMs,
  quotaAutoStaleMs,
  quotaAutoCooldownMs,
  readStore,
  writeStore,
  readJsonBody,
  sendJson,
  quotaSnapshot,
}) {
  const quotaRefreshInFlight = new Map();
  let lastQuotaTriggerAt = 0;

  return async function handleQuotasRoute(req, res, pathname, searchParams) {
    if (pathname === "/api/quotas/subscription-expiry" && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const provider = String(body?.provider || "").trim().toLowerCase();
      if (!QUOTA_PROVIDERS.has(provider)) {
        sendJson(res, 400, { error: "不支持的订阅渠道" });
        return true;
      }
      const normalized = normalizeSubscriptionExpiry(body?.expiresAt);
      if (normalized === undefined) {
        sendJson(res, 400, { error: "到期日期格式需为 YYYY-MM-DD" });
        return true;
      }
      const store = readStore();
      if (!store.subscriptionExpiries || typeof store.subscriptionExpiries !== "object") {
        store.subscriptionExpiries = {};
      }
      if (normalized) {
        store.subscriptionExpiries[provider] = normalized;
      } else {
        delete store.subscriptionExpiries[provider];
      }
      if (store.quotas) {
        store.quotas = mergeSubscriptionExpiries(store.quotas, store);
      }
      writeStore(store);
      sendJson(res, 200, {
        ok: true,
        provider,
        expiresAt: normalized,
        quotas: store.quotas || null,
      });
      return true;
    }

    if (pathname === "/api/quotas" && req.method === "GET") {
      const store = readStore();
      const refresh = searchParams.get("refresh") === "1";
      const targetProvider = searchParams.get("provider") || "";
      const claudeQuotaPath = path.join(quotaStateDir, "claude-quota.json");
      const agyQuotaPath = path.join(quotaStateDir, "agy-quota.json");
      const statMtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
      const storedUpdatedMs = store.quotas?.updatedAt ? Date.parse(store.quotas.updatedAt) : 0;
      const filesNewerThanStore =
        Boolean(store.quotas) &&
        Math.max(statMtime(claudeQuotaPath), statMtime(agyQuotaPath)) > (Number.isFinite(storedUpdatedMs) ? storedUpdatedMs : 0);
      if (!refresh && store.quotas && Number.isFinite(storedUpdatedMs) && Date.now() - storedUpdatedMs >= quotaAutoStaleMs && Date.now() - lastQuotaTriggerAt >= quotaAutoCooldownMs) {
        lastQuotaTriggerAt = Date.now();
        try {
          fs.writeFileSync(path.join(dataDir, ".quota-refresh-trigger"), `${Date.now()}\n`, "utf8");
        } catch {}
      }
      if (refresh || !store.quotas || filesNewerThanStore) {
        const inflightKey = `${refresh ? "refresh" : "init"}:${targetProvider || "all"}`;
        let pending = quotaRefreshInFlight.get(inflightKey);
        if (!pending) {
          pending = (async () => {
            if (refresh && targetProvider !== "codex" && quotaWaitMs > 0 && Date.now() - lastQuotaTriggerAt >= quotaTriggerCooldownMs) {
              lastQuotaTriggerAt = Date.now();
              const watchFiles = targetProvider === "claude"
                ? [claudeQuotaPath]
                : targetProvider === "agy"
                  ? [agyQuotaPath]
                  : [claudeQuotaPath, agyQuotaPath];
              const before = watchFiles.map(statMtime);
              let triggered = false;
              try {
                fs.writeFileSync(path.join(dataDir, ".quota-refresh-trigger"), `${Date.now()}\n`, "utf8");
                triggered = true;
              } catch {}
              if (triggered) {
                const deadline = Date.now() + quotaWaitMs;
                while (Date.now() < deadline) {
                  await new Promise((r) => setTimeout(r, 400));
                  if (watchFiles.every((p, idx) => statMtime(p) > before[idx])) break;
                }
              }
            }
            const quotas = await quotaSnapshot(refresh, {
              provider: targetProvider,
              previous: readStore().quotas,
            });
            const latest = readStore();
            const merged = mergeSubscriptionExpiries(quotas, latest);
            latest.quotas = merged;
            writeStore(latest);
            return merged;
          })().finally(() => {
            quotaRefreshInFlight.delete(inflightKey);
          });
          quotaRefreshInFlight.set(inflightKey, pending);
        }
        const quotas = await pending;
        sendJson(res, 200, mergeSubscriptionExpiries(quotas, readStore()));
        return true;
      }
      sendJson(res, 200, mergeSubscriptionExpiries(store.quotas, store));
      return true;
    }

    return false;
  };
}
