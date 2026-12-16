import { $, isMobileViewport } from "./dom.js";

export function initPowerInteractions({ state, switchProvider, applyLayoutStates, setComposerCollapsed, setDrawerOpen, haptic, showToast }) {
  const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const isFinePointer = window.matchMedia?.("(pointer: fine)")?.matches;

  // 1. Subtle GPU-friendly spotlight sheen on .composer-card & .quota-card
  if (isFinePointer && !prefersReduced) {
    let rafId = 0;
    let lastEvent = null;
    document.addEventListener("pointermove", (e) => {
      const target = e.target?.closest?.(".composer-card, .quota-card");
      if (!target) return;
      lastEvent = { target, x: e.clientX, y: e.clientY };
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!lastEvent) return;
        const rect = lastEvent.target.getBoundingClientRect();
        lastEvent.target.style.setProperty("--mx", `${Math.round(lastEvent.x - rect.left)}px`);
        lastEvent.target.style.setProperty("--my", `${Math.round(lastEvent.y - rect.top)}px`);
      });
    }, { passive: true });
  }

  // 2. Power-user keyboard shortcuts: Alt+1/2/3 switch agent, Ctrl+\ toggle sidebar, / focus composer
  document.addEventListener("keydown", (e) => {
    const tag = (e.target?.tagName || "").toLowerCase();
    const isEditing = tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable;

    if (e.altKey && !e.ctrlKey && !e.metaKey && ["1", "2", "3"].includes(e.key)) {
      const idx = Number(e.key) - 1;
      const targetProvider = state.providers?.[idx];
      if (targetProvider && targetProvider.id !== state.selectedProvider) {
        e.preventDefault();
        switchProvider(targetProvider.id);
        haptic(8);
        showToast(`已切换至 ${targetProvider.name}`);
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
      e.preventDefault();
      state.sidebarCollapsed = !state.sidebarCollapsed;
      localStorage.setItem("ma.sidebarCollapsed", String(state.sidebarCollapsed));
      applyLayoutStates();
      haptic(6);
      return;
    }

    if (!isEditing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === "/") {
      const paletteOpen = !$("palette-backdrop")?.classList.contains("hidden");
      if (!paletteOpen) {
        e.preventDefault();
        if (state.composerCollapsed) setComposerCollapsed(false, true);
        $("composer-input")?.focus();
      }
    }
  });

  // 3. Enhanced code-block copy feedback
  document.addEventListener("click", (e) => {
    const btn = e.target?.closest?.(".md-copy");
    if (!btn) return;
    btn.classList.add("copied");
    btn.textContent = "✓ 已复制";
    haptic(6);
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.classList.remove("copied");
      btn.textContent = "复制";
    }, 1600);
  });

  // 4. Mobile edge-swipe gesture to open/close sidebar drawer
  let touchStartX = 0;
  let touchStartY = 0;
  let trackingEdgeSwipe = false;
  document.addEventListener("touchstart", (e) => {
    if (!isMobileViewport() || e.touches.length !== 1 || document.querySelector("dialog[open], .confirm-backdrop") || state.composerControlsOpen) {
      trackingEdgeSwipe = false;
      return;
    }
    const t = e.touches[0];
    touchStartX = t.clientX;
    touchStartY = t.clientY;
    const isOpen = $("app")?.dataset.drawerOpen === "true";
    trackingEdgeSwipe = isOpen || (touchStartX <= 24 && !e.target.closest("input, textarea, select, pre, .md-table"));
  }, { passive: true });
  document.addEventListener("touchcancel", () => { trackingEdgeSwipe = false; }, { passive: true });
  document.addEventListener("touchend", (e) => {
    if (!trackingEdgeSwipe || e.changedTouches.length !== 1) return;
    trackingEdgeSwipe = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartX;
    const dy = Math.abs(t.clientY - touchStartY);
    if (dy > 56 || Math.abs(dx) < Math.max(52, dy * 1.5)) return;
    const isOpen = $("app")?.dataset.drawerOpen === "true";
    if (!isOpen && dx > 52) {
      setDrawerOpen(true);
      haptic(8);
    } else if (isOpen && dx < -52) {
      setDrawerOpen(false);
      haptic(6);
    }
  }, { passive: true });
}
