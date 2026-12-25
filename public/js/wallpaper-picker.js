export async function openWallpaperPicker({ api, applyWallpaper, showToast }) {
  const existing = document.getElementById("wallpaper-picker-backdrop");
  if (existing) existing.remove();

  const backdrop = document.createElement("div");
  backdrop.id = "wallpaper-picker-backdrop";
  backdrop.className = "wallpaper-picker-backdrop";
  backdrop.innerHTML = `
    <div class="wallpaper-picker-panel" role="dialog" aria-label="选择壁纸">
      <div class="wallpaper-picker-header">
        <div class="wallpaper-picker-title">选择壁纸</div>
        <div class="wallpaper-picker-actions">
          <button type="button" class="wallpaper-picker-clear">清除壁纸</button>
          <button type="button" class="wallpaper-picker-close">关闭</button>
        </div>
      </div>
      <div class="wallpaper-picker-tabs">
        <button type="button" class="wallpaper-picker-tab active" data-filter="all">全部</button>
        <button type="button" class="wallpaper-picker-tab" data-filter="live">动态壁纸</button>
        <button type="button" class="wallpaper-picker-tab" data-filter="static">静态壁纸</button>
      </div>
      <div class="wallpaper-picker-list"><div style="padding:12px;color:#94a3b8;font-size:13px;">正在加载壁纸列表…</div></div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const closePicker = () => {
    backdrop.remove();
    document.removeEventListener("keydown", onEsc);
  };
  const onEsc = (e) => {
    if (e.key === "Escape") closePicker();
  };
  document.addEventListener("keydown", onEsc);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closePicker();
  });
  backdrop.querySelector(".wallpaper-picker-close")?.addEventListener("click", closePicker);
  backdrop.querySelector(".wallpaper-picker-clear")?.addEventListener("click", () => {
    localStorage.removeItem("zmy-wallpaper-url");
    localStorage.removeItem("zmy-wallpaper-title");
    localStorage.setItem("zmy-wallpaper-idx", "0");
    applyWallpaper("");
    showToast("已清除背景壁纸");
    void api("/api/wallpaper/clear", { method: "POST" }).catch(() => {});
    closePicker();
  });

  const listEl = backdrop.querySelector(".wallpaper-picker-list");
  let allItems = [];
  let currentUrl = localStorage.getItem("zmy-wallpaper-url") || "";
  let filter = "all";

  const badgeInfo = (url) => {
    if (url.startsWith("live://html-")) return { cls: "webgpu", text: "WebGPU" };
    if (url.startsWith("live://gl-")) return { cls: "webgl", text: "WebGL" };
    if (url.startsWith("live://")) return { cls: "canvas", text: "动态" };
    return { cls: "", text: "静态" };
  };

  const renderList = () => {
    if (!listEl) return;
    const filtered = allItems.filter((it) => {
      if (filter === "live") return it.isLive;
      if (filter === "static") return !it.isLive;
      return true;
    });
    if (!filtered.length) {
      listEl.innerHTML = `<div style="padding:12px;color:#94a3b8;font-size:13px;">暂无壁纸</div>`;
      return;
    }
    listEl.replaceChildren();
    filtered.forEach((it) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `wallpaper-picker-item${it.url === currentUrl ? " active" : ""}`;
      const badge = badgeInfo(it.url);
      const nameSpan = document.createElement("span");
      nameSpan.className = "wallpaper-picker-item-name";
      nameSpan.textContent = it.title;
      nameSpan.title = it.title;
      const badgeSpan = document.createElement("span");
      badgeSpan.className = `wallpaper-picker-badge ${badge.cls}`;
      badgeSpan.textContent = badge.text;
      btn.append(nameSpan, badgeSpan);
      btn.addEventListener("click", async () => {
        currentUrl = it.url;
        localStorage.setItem("zmy-wallpaper-url", it.url);
        localStorage.setItem("zmy-wallpaper-title", it.title || "");
        localStorage.setItem("zmy-wallpaper-idx", String(it.idx + 1));
        applyWallpaper(it.url, it.title || "");
        showToast(`壁纸：${it.title}`);
        void api("/api/wallpaper/select", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: it.url, title: it.title, idx: it.idx }),
        }).catch(() => {});
        closePicker();
      });
      listEl.appendChild(btn);
    });
  };

  backdrop.querySelectorAll(".wallpaper-picker-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      filter = tab.getAttribute("data-filter") || "all";
      backdrop.querySelectorAll(".wallpaper-picker-tab").forEach((t) => t.classList.toggle("active", t === tab));
      renderList();
    });
  });

  try {
    const data = await api("/api/wallpaper/list");
    allItems = Array.isArray(data?.items) ? data.items : [];
    if (data?.currentUrl) currentUrl = data.currentUrl;
    renderList();
  } catch {
    if (listEl) listEl.innerHTML = `<div style="padding:12px;color:#fca5a5;font-size:13px;">加载壁纸列表失败</div>`;
  }
}
