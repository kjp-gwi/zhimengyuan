// 壁纸与每日背景路由（从 server.mjs 抽离，保持主入口精简）。
export function createWallpapersRouter({
  DATA_DIR, readStore, writeStore, sendJson, readJsonBody,
  getWeeklyShaders, getPopularWallpapers, buildDailyBackdropSvg,
}) {
  const reply = (res, status, body) => { sendJson(res, status, body); return true; };
  return async function handleWallpapersRoute(req, res, pathname, searchParams) {
    if (pathname === "/api/wallpaper/shaders" && req.method === "GET") {
      return reply(res, 200, getWeeklyShaders(DATA_DIR));
    }

    if (pathname === "/api/wallpaper/list" && req.method === "GET") {
      const items = await getPopularWallpapers(DATA_DIR);
      const store = readStore();
      return reply(res, 200, {
        items: items.map((it, idx) => ({
          url: it.url,
          title: it.title || "未命名壁纸",
          idx,
          isLive: String(it.url || "").startsWith("live://"),
        })),
        currentUrl: store.wallpaper?.url || "",
      });
    }

    if (pathname === "/api/wallpaper/select" && req.method === "POST") {
      const body = await readJsonBody(req);
      const url = String(body?.url || "").trim();
      if (!url) return reply(res, 400, { error: "Missing wallpaper url" });
      const title = String(body?.title || "自定义壁纸").slice(0, 120);
      const rawIdx = Number.parseInt(String(body?.idx ?? "0"), 10);
      const nextIdx = Number.isFinite(rawIdx) && rawIdx >= 0 ? rawIdx + 1 : 0;
      const wallpaper = { url, title, nextIdx };
      const store = readStore();
      store.wallpaper = wallpaper;
      writeStore(store);
      return reply(res, 200, wallpaper);
    }

    if (pathname === "/api/wallpaper/next" && req.method === "GET") {
      const items = await getPopularWallpapers(DATA_DIR);
      const rawIdx = Number.parseInt(searchParams.get("idx") || "0", 10);
      const idx = Number.isFinite(rawIdx) && rawIdx >= 0 ? rawIdx % items.length : 0;
      const picked = items[idx];
      const wallpaper = {
        url: picked.url,
        title: picked.title,
        idx,
        nextIdx: (idx + 1) % items.length,
        total: items.length,
        updatedAt: new Date().toISOString(),
      };
      const store = readStore();
      store.wallpaper = wallpaper;
      writeStore(store);
      return reply(res, 200, wallpaper);
    }

    if (pathname === "/api/wallpaper/clear" && req.method === "POST") {
      const store = readStore();
      store.wallpaper = null;
      writeStore(store);
      return reply(res, 200, { ok: true, wallpaper: null });
    }

    if (pathname === "/api/daily-backdrop.svg" && (req.method === "GET" || req.method === "HEAD")) {
      const now = new Date();
      const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const svg = buildDailyBackdropSvg(dateStr);
      res.writeHead(200, {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      });
      res.end(req.method === "HEAD" ? undefined : svg);
      return true;
    }

    return false;
  };
}
