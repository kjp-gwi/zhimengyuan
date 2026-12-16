import { getLocale } from "./i18n.js";
export const MOBILE_QUERY = "(max-width: 860px)";
export const isMobileViewport = () => window.matchMedia(MOBILE_QUERY).matches;
export const $ = (id) => document.getElementById(id);

export function readBoolPref(key, defaultValue) {
  const raw = localStorage.getItem(key);
  if (raw === null) return defaultValue;
  return raw === "true";
}

export function formatTime(iso) {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "--:--:--" : d.toLocaleTimeString(getLocale());
}

export function formatDateTime(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function providerShortLabel(providerId) {
  const map = { claude: "Claude", agy: "Antigravity", codex: "Codex" };
  return map[providerId] || String(providerId || "").toUpperCase();
}

export const EFFORT_SHORT_LABELS = {
  none: "关闭",
  off: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  ultra: "极致",
};

export function effortShortLabel(value) {
  if (!value) return "";
  const key = String(value).toLowerCase();
  return EFFORT_SHORT_LABELS[key] || String(value);
}

export function effortOptionLabel(item) {
  const val = item.value;
  const zh = EFFORT_SHORT_LABELS[String(val).toLowerCase()];
  if (zh) return `思考强度: ${zh} (${val})`;
  if (item.label && item.label !== val) return `思考强度: ${item.label}`;
  return `思考强度: ${val}`;
}

export function selectedModelDetail(provider, modelId) {
  if (!provider || !Array.isArray(provider.modelDetails)) return null;
  return provider.modelDetails.find((m) => m.id === modelId) || null;
}

export function modelDisplayName(provider, modelId) {
  const detail = selectedModelDetail(provider, modelId);
  return detail?.displayName || modelId || "";
}

export function effortStorageKey(providerId, modelId) {
  return `zmy-effort:${providerId}:${modelId}`;
}

export function setProviderDot(el, providerId) {
  if (!el) return;
  el.className = `provider-dot ${providerId || "agy"}`;
}
