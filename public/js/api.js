import { isMobileViewport } from "./dom.js";
import { appBase } from "./deployment.js";

export const BOOTSTRAP_CACHE_KEY = "zhimengyuan_bootstrap_cache_v1";

export async function api(url, opts = {}) {
  const res = await fetch(appBase + url, {
    signal: AbortSignal.timeout(12000),
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const error = new Error(err.error || `HTTP ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

export function normalizeBootstrapThread(t) {
  if (!t || typeof t !== "object") return null;
  const turns = Array.isArray(t.turns) ? t.turns : [];
  const turnsLoaded = typeof t.turnsLoaded === "boolean"
    ? t.turnsLoaded
    : Array.isArray(t.turns) && (turns.length > 0 || t.turnCount === 0 || t.turnCount === undefined);
  return {
    ...t,
    turns,
    turnCount: typeof t.turnCount === "number" ? Math.max(t.turnCount, turns.length) : turns.length,
    turnsLoaded,
  };
}

export function readBootstrapCache() {
  try {
    const raw = localStorage.getItem(BOOTSTRAP_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.threads)) return null;
    return {
      ...parsed,
      threads: parsed.threads.map(normalizeBootstrapThread).filter(Boolean),
    };
  } catch {
    return null;
  }
}

// Old mobile bookmarks and ordinary selections used the same thread URL.
// A notification targets one page load only, even if the browser restores this tab.
export function consumeThreadLink(href, mobile) {
  const url = new URL(href);
  const params = url.searchParams;
  const cardId = params.get("feishuThread");
  const requested = cardId || (mobile ? null : params.get("thread"));
  if (params.has("feishuThread")) params.delete("feishuThread");
  if (mobile && params.has("thread")) params.delete("thread");
  if (!mobile && cardId) params.set("thread", cardId);
  return { requested, cleanUrl: url.href };
}

export async function fetchBootstrapWithRetry(requested, maxAttempts = 3) {
  let lastErr = null;
  const params = new URLSearchParams({ view: "summary" });
  if (requested || !isMobileViewport()) params.set("includeActive", "1");
  params.set("deferCatalog", "1");
  if (requested) params.set("activeThreadId", requested);
  const bootstrapUrl = `/api/bootstrap?${params}`;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await api(bootstrapUrl);
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 800 * (2 ** (attempt - 1))));
      }
    }
  }
  throw lastErr;
}
