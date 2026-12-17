import { translateUI } from "./i18n.js";
/**
 * Unified themed Confirm Dialog (Desktop centered modal, Mobile bottom sheet).
 * Replaces jarring browser-native window.confirm() popups.
 */

let activeResolver = null;
let activeCleanup = null;

export function showConfirmDialog({
  title = "确认操作",
  message = "",
  detail = "",
  confirmText = "确认",
  cancelText = "取消",
  tone = "primary", // "danger" | "warning" | "primary"
} = {}) {
  // Close any previous dialog cleanly
  if (activeCleanup) {
    activeCleanup(false);
  }

  return new Promise((resolve) => {
    activeResolver = resolve;

    const backdrop = document.createElement("div");
    backdrop.className = "confirm-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", title);

    const sheet = document.createElement("div");
    sheet.className = `confirm-sheet confirm-tone-${tone}`;

    const handleWrap = document.createElement("div");
    handleWrap.className = "confirm-handle-wrap";
    handleWrap.setAttribute("aria-hidden", "true");
    const handle = document.createElement("span");
    handle.className = "confirm-handle";
    handleWrap.appendChild(handle);

    const body = document.createElement("div");
    body.className = "confirm-body";

    const titleEl = document.createElement("h3");
    titleEl.className = "confirm-title";
    titleEl.textContent = title;
    body.appendChild(titleEl);

    if (message) {
      const msgEl = document.createElement("p");
      msgEl.className = "confirm-message";
      msgEl.textContent = message;
      body.appendChild(msgEl);
    }

    if (detail) {
      const detailEl = document.createElement("p");
      detailEl.className = "confirm-detail";
      detailEl.textContent = detail;
      body.appendChild(detailEl);
    }

    const actions = document.createElement("div");
    actions.className = "confirm-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "confirm-btn confirm-btn-cancel";
    cancelBtn.textContent = cancelText;

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = `confirm-btn confirm-btn-confirm confirm-btn-${tone}`;
    confirmBtn.textContent = confirmText;

    actions.append(cancelBtn, confirmBtn);
    sheet.append(handleWrap, body, actions);
    backdrop.appendChild(sheet);
    document.body.appendChild(backdrop);
    translateUI(backdrop);

    let closed = false;
    const close = (result) => {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKeyDown, true);
      backdrop.classList.remove("is-open");
      const done = () => {
        backdrop.remove();
      };
      setTimeout(done, 220);
      if (activeCleanup === close) {
        activeCleanup = null;
        activeResolver = null;
      }
      resolve(result);
    };
    activeCleanup = close;

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(false);
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        close(e.target === confirmBtn || (tone !== "danger" && e.target !== cancelBtn));
      }
    };

    cancelBtn.addEventListener("click", () => close(false));
    confirmBtn.addEventListener("click", () => close(true));
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) close(false);
    });
    document.addEventListener("keydown", onKeyDown, true);

    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
      if (tone === "danger") {
        cancelBtn.focus({ preventScroll: true });
      } else {
        confirmBtn.focus({ preventScroll: true });
      }
    });
  });
}
