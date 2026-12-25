import { $, isMobileViewport } from "./dom.js";
import { showConfirmDialog } from "./confirm-dialog.js?v=v2.8.96";

export function closeReleaseModal() {
  $("release-modal-backdrop")?.classList.add("hidden");
}

export async function openReleaseModal({ api, state, setDrawerOpen, showToast }) {
  const backdrop = $("release-modal-backdrop");
  const listEl = $("release-list");
  const noticeEl = $("release-modal-notice");
  const subtitleEl = $("release-modal-subtitle");
  if (!backdrop || !listEl) return;
  if (state.drawerOpen && isMobileViewport()) setDrawerOpen(false);
  backdrop.classList.remove("hidden");
  if (noticeEl) {
    noticeEl.textContent = "";
    noticeEl.classList.add("hidden");
  }
  listEl.innerHTML = `<div class="release-empty">正在读取可用版本列表…</div>`;
  try {
    const data = await api("/api/releases");
    const releases = Array.isArray(data.releases) ? data.releases : [];
    if (subtitleEl) {
      subtitleEl.textContent = data.currentVersion
        ? `当前运行 ${data.currentVersion} · 共 ${releases.length} 个可切换版本`
        : `共 ${releases.length} 个可切换版本`;
    }
    if (noticeEl && data.busyCount > 0) {
      noticeEl.textContent = `⚠️ 当前有 ${data.busyCount} 个进行中的任务，回退会短暂重启 WebUI 服务（后台执行器不受影响，刷新后会自动恢复）。`;
      noticeEl.classList.remove("hidden");
    }
    if (!releases.length) {
      listEl.innerHTML = `<div class="release-empty">暂无可回退的历史版本</div>`;
      return;
    }
    listEl.replaceChildren();
    for (const rel of releases) {
      const row = document.createElement("div");
      row.className = `release-item${rel.isCurrent ? " is-current" : ""}`;
      row.setAttribute("role", "listitem");
      const info = document.createElement("div");
      info.className = "release-item-info";
      const ver = document.createElement("div");
      ver.className = "release-item-ver";
      ver.textContent = rel.version || rel.id;
      const meta = document.createElement("div");
      meta.className = "release-item-meta";
      meta.textContent = [rel.releasedAt, rel.gitSha].filter(Boolean).join(" · ") || rel.id;
      info.append(ver, meta);
      row.appendChild(info);

      if (rel.isCurrent) {
        const badge = document.createElement("span");
        badge.className = "release-current-pill";
        badge.textContent = "当前运行";
        row.appendChild(badge);
      } else {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "release-rollback-btn";
        btn.textContent = "回退到此版本";
        btn.addEventListener("click", () => void triggerReleaseRollback(rel, btn, { api, showToast }));
        row.appendChild(btn);
      }
      listEl.appendChild(row);
    }
  } catch (err) {
    const empty = document.createElement("div");
    empty.className = "release-empty";
    empty.textContent = `加载版本列表失败：${err?.message || "未知错误"}`;
    listEl.replaceChildren(empty);
  }
}

async function triggerReleaseRollback(rel, btn, { api, showToast }) {
  const label = rel.version || rel.id;
  const ok = await showConfirmDialog({
    title: "确认回退版本",
    message: `确定将 WebUI 回退到 ${label}（${rel.releasedAt || rel.id}）吗？`,
    detail: "服务将自动切换并重启约 2-3 秒，完成后页面会自动刷新。",
    confirmText: "确认回退",
    cancelText: "取消",
    tone: "warning",
  });
  if (!ok) {
    return;
  }
  const noticeEl = $("release-modal-notice");
  const allBtns = document.querySelectorAll(".release-rollback-btn");
  allBtns.forEach((b) => { b.disabled = true; });
  if (btn) btn.textContent = "回退中…";
  if (noticeEl) {
    noticeEl.textContent = `正在切换至 ${label} 并重启服务，请稍候（完成后将自动刷新页面）…`;
    noticeEl.classList.remove("hidden");
  }
  try {
    await api("/api/releases/rollback", {
      method: "POST",
      body: JSON.stringify({ releaseId: rel.id }),
    });
    const deadline = Date.now() + 30_000;
    await new Promise((r) => setTimeout(r, 1500));
    while (Date.now() < deadline) {
      try {
        const res = await fetch("/zhimengyuan/api/bootstrap?view=summary", { cache: "no-store", signal: AbortSignal.timeout(2500) });
        if (res.ok) {
          const boot = await res.json();
          if (boot?.buildInfo?.version === rel.version) {
            window.location.reload();
            return;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 800));
    }
    window.location.reload();
  } catch (err) {
    allBtns.forEach((b) => { b.disabled = false; });
    if (btn) btn.textContent = "回退到此版本";
    if (noticeEl) {
      noticeEl.textContent = `回退请求失败：${err.message}`;
      noticeEl.classList.remove("hidden");
    }
    showToast(`回退失败: ${err.message}`);
  }
}
