import { $, isMobileViewport } from "./dom.js";

export function bindSheetSwipeDismiss(modalEl, backdropEl, dragZones, onDismiss, hapticFn = () => {}) {
  if (!modalEl || !backdropEl) return;
  let startY = 0;
  let dragY = 0;
  let dragging = false;
  const onStart = (e) => {
    if (!isMobileViewport() || backdropEl.classList.contains("hidden") || e.touches.length !== 1) return;
    if (e.target.closest("button, input")) return;
    startY = e.touches[0].clientY;
    dragY = 0;
    dragging = true;
    modalEl.style.transition = "none";
  };
  const onMove = (e) => {
    if (!dragging || e.touches.length !== 1) return;
    dragY = Math.max(0, e.touches[0].clientY - startY);
    modalEl.style.transform = `translateY(${dragY}px)`;
  };
  const onEnd = () => {
    if (!dragging) return;
    dragging = false;
    modalEl.style.transition = "";
    modalEl.style.transform = "";
    if (dragY > 64) {
      hapticFn(6);
      onDismiss();
    }
  };
  for (const el of dragZones.filter(Boolean)) {
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: true });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
  }
}

export function initVisualViewportSync() {
  if (!window.visualViewport) return;
  const syncViewport = () => {
    if (!isMobileViewport()) {
      document.documentElement.style.removeProperty("--vv-height");
      return;
    }
    document.documentElement.style.setProperty("--vv-height", `${Math.round(window.visualViewport.height)}px`);
  };
  window.visualViewport.addEventListener("resize", syncViewport);
  window.visualViewport.addEventListener("scroll", syncViewport);
  syncViewport();
}

export function initStudioDrawerSwipe(hapticFn = () => {}) {
  let studioStartY = 0;
  let studioDragY = 0;
  let studioDrawer = null;
  document.addEventListener("touchstart", (e) => {
    if (!isMobileViewport() || e.touches.length !== 1) return;
    const header = e.target?.closest?.(".zmy-header");
    if (!header || e.target.closest("button, input")) return;
    const drawer = header.closest(".zmy-drawer");
    if (!drawer) return;
    studioDrawer = drawer;
    studioStartY = e.touches[0].clientY;
    studioDragY = 0;
    studioDrawer.style.transition = "none";
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (!studioDrawer || e.touches.length !== 1) return;
    studioDragY = Math.max(0, e.touches[0].clientY - studioStartY);
    studioDrawer.style.transform = `translateY(${studioDragY}px)`;
  }, { passive: true });
  const endStudioDrag = () => {
    if (!studioDrawer) return;
    const drawer = studioDrawer;
    studioDrawer = null;
    drawer.style.transition = "";
    drawer.style.transform = "";
    if (studioDragY > 64) {
      hapticFn(6);
      document.querySelector(".zmy-backdrop")?.click();
    }
  };
  document.addEventListener("touchend", endStudioDrag, { passive: true });
  document.addEventListener("touchcancel", endStudioDrag, { passive: true });
}

export function openImageLightbox(src, alt = "", hapticFn = () => {}) {
  if (!src) return;
  document.getElementById("zmy-image-lightbox")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "zmy-image-lightbox";
  overlay.className = "zmy-image-lightbox";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "图片预览");
  overlay.innerHTML = `<button type="button" class="zmy-lightbox-close" aria-label="关闭预览">完成</button><img alt="" />`;
  const img = overlay.querySelector("img");
  img.src = src;
  img.alt = alt || "图片预览";
  const close = () => {
    document.removeEventListener("keydown", onKeyDown);
    overlay.remove();
  };
  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  document.addEventListener("keydown", onKeyDown);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay || e.target.classList.contains("zmy-lightbox-close")) close();
  });
  let startY = 0;
  let dragY = 0;
  let dragging = false;
  overlay.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1 || e.target.closest(".zmy-lightbox-close")) return;
    startY = e.touches[0].clientY;
    dragY = 0;
    dragging = true;
    img.style.transition = "none";
  }, { passive: true });
  overlay.addEventListener("touchmove", (e) => {
    if (!dragging || e.touches.length !== 1) return;
    dragY = Math.max(0, e.touches[0].clientY - startY);
    img.style.transform = `translateY(${dragY}px)`;
    overlay.style.opacity = String(Math.max(0.35, 1 - dragY / 320));
  }, { passive: true });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    img.style.transition = "";
    img.style.transform = "";
    overlay.style.opacity = "";
    if (dragY > 72) {
      hapticFn(6);
      close();
    }
  };
  overlay.addEventListener("touchend", endDrag, { passive: true });
  overlay.addEventListener("touchcancel", endDrag, { passive: true });
  document.body.appendChild(overlay);
}

// 只有真实用户滚动意图（wheel、在消息区内拖动的 touchmove、滚动键）才允许隐藏顶部栏。
// 程序滚动（首次进入、切换对话、内容更新时自动滚到底）只同步位置，不会隐藏顶部栏。
const USER_SCROLL_KEYS = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "End", "Home", " ", "Spacebar"]);
const INTENT_MS = 250;        // wheel / 按键后的短期意图窗口
const MOMENTUM_MS = 1200;     // 手指拖动松开后惯性滚动的边界
const INTENT_CHAIN_MS = 160;  // 意图窗口内的连续滚动事件可短暂延续（惯性链）

export function initAutoHideHeader({ now = () => Date.now() } = {}) {
  const chatEl = $("chat-messages");
  const headerEl = $("main-header");
  if (!chatEl || !headerEl) return;
  const show = () => {
    if (headerEl.classList.contains("header-auto-hidden")) headerEl.classList.remove("header-auto-hidden");
  };
  let lastY = chatEl.scrollTop || 0;
  let intentUntil = 0;
  let touching = false;
  let touchMoved = false;
  let touchY;
  let direction = 0;
  const arm = (ms) => { intentUntil = Math.max(intentUntil, now() + ms); };
  const userIntent = () => touching && touchMoved ? true : now() <= intentUntil;

  chatEl.addEventListener("wheel", (e) => {
    direction = Math.sign(e.deltaY || 0);
    arm(INTENT_MS);
  }, { passive: true });
  chatEl.addEventListener("touchstart", (e) => {
    touching = true;
    touchMoved = false;
    touchY = e.touches[0].clientY;
    direction = 0;
    intentUntil = 0;
  }, { passive: true });
  chatEl.addEventListener("touchmove", (e) => {
    if (!touching || e.touches.length !== 1) return;
    const y = e.touches[0].clientY;
    if (Math.abs(touchY - y) < 6) return;
    direction = Math.sign(touchY - y);
    touchY = y;
    touchMoved = true;
    arm(INTENT_MS);
  }, { passive: true });
  const endTouch = () => {
    // 仅拖动过才延续惯性窗口；单纯点击（如交付卡按钮）不算滚动意图。
    if (touching && touchMoved) arm(MOMENTUM_MS);
    touching = false;
    touchMoved = false;
  };
  chatEl.addEventListener("touchend", endTouch, { passive: true });
  chatEl.addEventListener("touchcancel", endTouch, { passive: true });
  chatEl.addEventListener("keydown", (e) => { if (USER_SCROLL_KEYS.has(e.key)) { direction = 0; arm(INTENT_MS); } });
  // 键盘焦点进入顶部栏时必须可见，不能被隐藏。
  headerEl.addEventListener("focusin", show);

  chatEl.addEventListener("scroll", () => {
    const y = chatEl.scrollTop;
    const delta = y - lastY;
    lastY = y;
    if (!isMobileViewport()) {
      show();
      return;
    }
    if (y < 32) { show(); return; }
    if (!userIntent()) {
      // 程序滚动：不隐藏；大幅跳转（切换对话、整体重绘）视为重新进入，恢复顶部栏。
      if (Math.abs(delta) > (chatEl.clientHeight || 0)) show();
      return;
    }
    // 触底回弹、工具栏收起和流式追加都能改变 scrollTop，只有手势能改变方向。
    if (direction && Math.sign(delta) !== direction) return;
    arm(INTENT_CHAIN_MS);
    if (delta < -14) {
      show();
    } else if (delta > 18 && y > 80 && !headerEl.classList.contains("header-auto-hidden") && !headerEl.contains?.(document.activeElement)) {
      headerEl.classList.add("header-auto-hidden");
    }
  }, { passive: true });
}
