import fs from "node:fs";
import path from "node:path";

let wallpaperCache = { fetchedAt: 0, weeklySig: "", items: [] };
let weeklyCache = { mtimeMs: -1, filePath: "", data: { version: "0", items: [] } };
const WALLPAPER_CACHE_TTL_MS = 1800_000;

const DEFAULT_WEEKLY_FILE = "data/weekly-shaders.json";

export function getWeeklyShaders(dataDir) {
  const candidates = [
    process.env.WEEKLY_SHADERS_FILE,
    DEFAULT_WEEKLY_FILE,
    dataDir ? path.join(dataDir, "weekly-shaders.json") : "",
  ].filter(Boolean);
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return { version: "0", items: [] };
  try {
    const stat = fs.statSync(filePath);
    if (weeklyCache.filePath === filePath && weeklyCache.mtimeMs === stat.mtimeMs) {
      return weeklyCache.data;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const items = Array.isArray(parsed?.items)
      ? parsed.items.filter((it) => it && typeof it.id === "string" && typeof it.frag === "string")
      : [];
    const data = {
      version: String(parsed?.version || parsed?.updatedAt || stat.mtimeMs),
      updatedAt: parsed?.updatedAt || null,
      items,
    };
    weeklyCache = { mtimeMs: stat.mtimeMs, filePath, data };
    return data;
  } catch {
    return { version: "0", items: [] };
  }
}

function shuffleWallpapers(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function fetch360ChinaWallpapers() {
  const start = Math.floor(Math.random() * 4) * 12;
  const url = `https://cdn.apc.360.cn/index.php?c=WallPaper&a=getAppsByOrder&order=create_time&start=${start}&count=18&from=360chrome`;
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(4000),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; hermes-webui/2.15)" },
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  const list = Array.isArray(data?.data) ? data.data : [];
  return list
    .filter((img) => img && (img.url || img.img_1600_900 || img.img_1440_900))
    .map((img) => {
      const rawUrl = String(img.url || img.img_1600_900 || img.img_1440_900);
      const httpsUrl = rawUrl.replace(/^http:\/\//i, "https://");
      const tag = String(img.utag || "精选高清").split(" ").slice(0, 3).join(" · ");
      return {
        url: httpsUrl,
        title: `360壁纸 · ${tag}`,
        source: "china-360",
      };
    });
}

async function fetchBingChinaWallpapers() {
  const resp = await fetch("https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN", {
    signal: AbortSignal.timeout(4000),
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return (data.images || [])
    .filter((img) => img && img.url)
    .map((img) => ({
      url: img.url.startsWith("http") ? img.url : `https://cn.bing.com${img.url}`,
      title: `必应中国 · ${String(img.title || img.copyright || "每日精选")}`,
      source: "china-bing",
    }));
}

const LIVE_WALLPAPERS = [
  { url: "live://html-abyssal-garden", title: "Abyssal Garden · WebGPU 深渊花园 (97KB)" },
  { url: "live://gl-blackhole", title: "黑洞吸积盘" },
  { url: "live://gl-synthwave", title: "Synthwave 赛博落日" },
  { url: "live://gl-caustics", title: "深海焦散水光" },
  { url: "live://gl-plasma", title: "Demoscene 霓虹等离子" },
  { url: "live://gl-matrix", title: "黑客帝国数字雨" },
  { url: "live://gl-fractal", title: "万花筒分形" },
  { url: "live://gl-fluid", title: "WebGL 流体光带" },
  { url: "live://gl-silk", title: "丝绸渐变" },
  { url: "live://gl-mist", title: "3D 迷雾" },
  { url: "live://gl-waves", title: "3D 波浪" },
  { url: "live://gl-halo", title: "星环光晕" },
  { url: "live://gl-aurora", title: "极光帘幕" },
  { url: "live://gl-nebula", title: "深空星云" },
  { url: "live://gl-chrome", title: "液态金属" },
  { url: "live://mac-drift", title: "macOS Drift · 漂移光丝" },
  { url: "live://mac-monterey", title: "macOS Monterey · 紫红波浪" },
  { url: "live://mac-ventura", title: "macOS Ventura · 蓝橙花瓣" },
  { url: "live://mac-bigsur", title: "macOS Big Sur · 多彩丝带" },
  { url: "live://mac-hello", title: "macOS Hello · 霓虹流光" },
  { url: "live://mac-pro", title: "Apple Pro · 钛金属流光" },
  { url: "live://warp-drive", title: "星际跃迁 · 酷炫动态" },
  { url: "live://cyber-silk", title: "赛博流光丝绸 · 酷炫动态" },
  { url: "live://galaxy-hole", title: "黑洞吸积盘 · 酷炫动态" },
  { url: "live://neon-storm", title: "霓虹雷电脉冲 · 酷炫动态" },
  { url: "live://quantum-vortex", title: "量子粒子漩涡 · 酷炫动态" },
  { url: "live://aurora", title: "极光流星雨 · 酷炫动态" },
];

export async function getPopularWallpapers(dataDir = "") {
  const weekly = getWeeklyShaders(dataDir);
  const weeklySig = `${weekly.version}:${weekly.items.length}`;
  if (
    wallpaperCache.items.length &&
    wallpaperCache.weeklySig === weeklySig &&
    Date.now() - wallpaperCache.fetchedAt < WALLPAPER_CACHE_TTL_MS
  ) {
    return wallpaperCache.items;
  }
  const [bingRes, qihuRes] = await Promise.allSettled([
    process.env.ONLINE_WALLPAPERS === "1" ? fetchBingChinaWallpapers() : [],
    process.env.ONLINE_WALLPAPERS === "1" ? fetch360ChinaWallpapers() : [],
  ]);
  const bingItems = bingRes.status === "fulfilled" ? bingRes.value : [];
  const qihuItems = qihuRes.status === "fulfilled" ? qihuRes.value : [];
  const chinaItems = [...bingItems, ...qihuItems];

  const weeklyEntries = weekly.items.map((it) => ({
    url: `live://${it.id}`,
    title: it.title || `每周热门 · ${it.id}`,
  }));
  const seen = new Set(weeklyEntries.map((x) => x.url));
  const builtinLive = LIVE_WALLPAPERS.filter((x) => !seen.has(x.url));
  const combined = [...(chinaItems.length ? shuffleWallpapers(chinaItems) : []), ...weeklyEntries, ...builtinLive];
  wallpaperCache = { fetchedAt: Date.now(), weeklySig, items: combined };
  return combined;
}
