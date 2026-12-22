import { progressOnly, createPaintQueue } from "./js/paint.js";
import {hasReview, verifyReview} from "./js/review-gate.js";
import {createSourceReader, getSource, quoteChanged, showHandoff, showComparison} from "./js/source-reader.js";
import { runProgress, actionKey, executionDetails, addTaskActions, checkBody, confirmRelease, needsCheck, stopMessage, taskNotice } from "./js/task-controls.js";
import { recoveryKey, recoveryText, acceptsRecovery, canRefillRecovery } from "./js/recovery.js";
import { createWindowReader } from "./js/event-window.js";
import { createReceipts, draftUnchanged, receiptState } from "./js/submission-receipts.js";
import { initI18n, t, getLocale } from "./js/i18n.js";
initI18n();
import {
  MOBILE_QUERY,
  isMobileViewport,
  $,
  readBoolPref,
  formatTime,
  formatDateTime,
  providerShortLabel,
  EFFORT_SHORT_LABELS,
  effortShortLabel,
  effortOptionLabel,
  selectedModelDetail,
  modelDisplayName,
  effortStorageKey,
  setProviderDot,
} from "./js/dom.js";
import { showConfirmDialog } from "./js/confirm-dialog.js";
import { showRowActions } from "./js/mobile-actions.js";
import {
  bindSheetSwipeDismiss,
  initVisualViewportSync,
  initStudioDrawerSwipe,
  openImageLightbox as openImageLightboxView,
  initAutoHideHeader,
} from "./js/gestures.js";
import {
  BOOTSTRAP_CACHE_KEY,
  api,
  normalizeBootstrapThread,
  readBootstrapCache,
  consumeThreadLink,
  fetchBootstrapWithRetry,
} from "./js/api.js";
import {
  closeReleaseModal,
  openReleaseModal as openReleaseModalView,
} from "./js/release-modal.js";
import { escHtml, renderMarkdown } from "./js/markdown.js";
import { vendorLogoSvg, vendorBadge3dSvg } from "./js/vendors.js";
import {
  classifyThreadStatus,
  matchesStatusFilter,
  countThreadStatuses,
  countVerifiedThreads,
  updateUnreadThreads,
  runFinishOutcome,
  FINISH_OUTCOME_LABELS,
  STATUS_LABELS,
  isAttentionStatus,
} from "./js/thread-status.js";
import {
  createGarden,
  mergeIntoDraft,
  quotedTurnPayload,
  consumeInsightsParam,
} from "./js/garden.js";
import {
  startDesignInspect,
  stopDesignInspect,
  isDesignInspectActive,
  getExternalBookmarkletCode,
} from "./js/design-inspector.js";
let liveWallpaperModPromise = null;
function loadLiveWallpaperMod() {
  if (!liveWallpaperModPromise) {
    liveWallpaperModPromise = import("./js/live-wallpaper.js");
  }
  return liveWallpaperModPromise;
}
function startLiveWallpaper(preset) {
  void loadLiveWallpaperMod().then((m) => m.startLiveWallpaper(preset)).catch(() => {});
}
function stopLiveWallpaper() {
  if (!liveWallpaperModPromise) return;
  void liveWallpaperModPromise.then((m) => m.stopLiveWallpaper()).catch(() => {});
}
import { initPointerFx } from "./js/pointer-fx.js";
import {
  initialThreadId,
  threadTurns,
  threadTurnCount,
  lastTaskCompletedAt,
  compactQuotePreview,
} from "./js/thread-utils.js";
import { copyText as copyTextToClipboard } from "./js/clipboard.js";
import { initPowerInteractions } from "./js/shortcuts.js";

const openImageLightbox = (src, alt = "") => openImageLightboxView(src, alt, haptic);
import {openAccountPool} from './js/claude-pool.js';
const openReleaseModal = () => openReleaseModalView({ api, state, setDrawerOpen, showToast });

const { requested: launchThreadId, cleanUrl } = consumeThreadLink(window.location.href, isMobileViewport());
if (cleanUrl !== window.location.href) window.history.replaceState(window.history.state, "", cleanUrl);

const state = {
  providers: [],
  workspaces: [],
  threads: [],
  quotas: null,
  buildInfo: null,
  activeWorkspaceId: null,
  activeThreadId: null,
  selectedProvider: "agy",
  selectedModel: "gemini-3.1-pro",
  selectedEffort: null,
  selectedServiceTier: null,
  threadQuery: "",
  threadContentMatches: new Map(),
  threadSearchTimer: null,
  threadSearchToken: 0,
  inChatSearch: null,
  drawerOpen: isMobileViewport() && !launchThreadId,
  sidebarCollapsed: readBoolPref("zmy-sidebar-collapsed", false),
  theme: localStorage.getItem("zmy-theme") === "light" ? "light" : "dark",
  quotaCollapsed: readBoolPref("zmy-quota-collapsed", isMobileViewport()),
  composerCollapsed: readBoolPref("zmy-composer-collapsed", false),
  composerControlsOpen: false,
  composerMode: "normal",
  autoAssist: readBoolPref("zmy-auto-assist", false),
};

/* ── v2.23 交付结果 / 工作复盘 / 三方复核 ── */
function rerenderThread(threadId) {
  renderThreads();
  if (threadId && threadId === state.activeThreadId) {
    renderMessages();
    updateRunStatus();
  }
}
function insertIntoComposerDraft(text) {
  const input = $("composer-input");
  if (!input) return;
  if (state.composerCollapsed) setComposerCollapsed(false, false);
  const before = input.value;
  input.value = mergeIntoDraft(before, text);
  saveCurrentDraft();
  autoResizeComposer();
  updateRunStatus();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  showToast(before.trim() ? "已追加到输入框末尾（原草稿保留，未发送）" : "已放入输入框（未发送）");
}
function quoteLatestAssistant(threadId) {
  if (threadId !== state.activeThreadId) return;
  const thread = activeThread();
  const turn = [...threadTurns(thread)].reverse().find((t) => t.role === "assistant" && t.id);
  if (!turn) { showToast("没有可引用的回复"); return; }
  setQuotedTurn(turn, `${providerShortLabel(turn.provider)} · ${turn.model || ""}`.replace(/ · $/, ""));
}
const showSource = createSourceReader({
  api, active: () => state.activeThreadId, workspace: () => state.activeWorkspaceId, select: selectThread,
  getThread: id => state.threads.find(t => t.id === id),
  label: turn => turn.role === "user" ? "用户" : turn.role === "assistant" ? providerShortLabel(turn.provider) || "助手" : "系统",
  timestamp: formatDateTime, highlight: highlightTermInElement, quote: setQuotedTurn,
});
window.addEventListener("zmy-show-source", e => showSource(e.detail.threadId,e.detail.turnId,{query:e.detail.query || ""}));
const garden = createGarden({
  showSource,
  api,
  showToast,
  confirm: showConfirmDialog,
  formatDateTime,
  copyText: (text) => copyTextToClipboard(text, {
    onSuccess: () => showToast("已复制（不会自动发送）"),
    onError: () => showToast("复制失败，请手动选择文本"),
  }),
  getThread: (id) => state.threads.find((t) => t.id === id) || null,
  listThreads: () => state.threads,
  getActiveThreadId: () => state.activeThreadId,
  applyThread: (thread, threadId) => {
    if (thread) replaceThread(thread);
    rerenderThread(thread?.id || threadId);
  },
  patchThread: (id, patch) => {
    const t = state.threads.find((x) => x.id === id);
    if (t) Object.assign(t, patch);
  },
  selectThread: (id) => selectThread(id),
  insertIntoDraft: insertIntoComposerDraft,
  quoteLatestAssistant,
  reloadThread: (id) => loadThreadDetail(id),
});

let toastTimer = null;
function showToast(msg, duration = 2400) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), duration);
}

function activeWorkspace() {
  return state.workspaces.find((w) => w.id === state.activeWorkspaceId) || state.workspaces[0];
}

function activeThread() {
  return state.threads.find((t) => t.id === state.activeThreadId) || null;
}

/* ── Collapsible & Responsive Layout State Appliers ──────────── */
function applyLayoutStates() {
  const app = $("app");
  const mobile = isMobileViewport();
  if (app) {
    app.dataset.drawerOpen = String(state.drawerOpen);
    app.dataset.sidebarCollapsed = String(!mobile && state.sidebarCollapsed);
    $("sidebar").inert = mobile && !state.drawerOpen;
    app.querySelector(".main-pane").inert = mobile && state.drawerOpen;
  }

  const openBtn = $("sidebar-open-btn");
  if (openBtn) {
    const expanded = mobile ? state.drawerOpen : !state.sidebarCollapsed;
    openBtn.setAttribute("aria-expanded", String(expanded));
  }

  const collapseBtn = $("sidebar-collapse-btn");
  if (collapseBtn) {
    collapseBtn.setAttribute("aria-expanded", String(!state.sidebarCollapsed));
  }

  applyQuotaCollapsed();

  const composerWrap = $("composer-wrap");
  const composerHandle = $("composer-collapse-handle");
  const controlsToggle = $("composer-controls-toggle");
  const mobileSheet = $("mobile-model-sheet");
  const mobileBackdrop = $("model-sheet-backdrop");
  if (composerWrap) {
    composerWrap.dataset.collapsed = String(state.composerCollapsed);
    composerWrap.dataset.controlsOpen = String(state.composerControlsOpen);
  }
  if (mobileSheet) {
    mobileSheet.dataset.open = String(state.composerControlsOpen);
    mobileSheet.setAttribute("aria-hidden", String(!state.composerControlsOpen));
  }
  if (mobileBackdrop) {
    mobileBackdrop.dataset.open = String(state.composerControlsOpen);
  }
  if (composerHandle) composerHandle.setAttribute("aria-expanded", String(!state.composerCollapsed));
  if (controlsToggle) controlsToggle.setAttribute("aria-expanded", String(state.composerControlsOpen));
}

function setDrawerOpen(open) {
  const keyboard = document.activeElement?.matches("button:focus-visible");
  state.drawerOpen = Boolean(open);
  applyLayoutStates();
  if (keyboard && isMobileViewport()) {
    $(open ? "sidebar-close-btn" : "sidebar-open-btn").focus({ preventScroll: true });
  }
}

function setComposerCollapsed(collapsed, focusInput = false) {
  state.composerCollapsed = Boolean(collapsed);
  localStorage.setItem("zmy-composer-collapsed", String(state.composerCollapsed));
  applyLayoutStates();
  if (!state.composerCollapsed && focusInput) {
    setTimeout(() => $("composer-input")?.focus(), 40);
  }
}

function autoResizeComposer() {
  const input = $("composer-input");
  if (!input) return;
  input.dispatchEvent(new Event("zmy-draft"));
  input.rows = 1;
  input.style.height = "auto";
  const maxH = isMobileViewport() ? 112 : 150;
  input.style.height = `${Math.min(input.scrollHeight, maxH)}px`;
}

function scrollChatToBottom(instant = true, showResults = false) {
  const c = $("chat-messages");
  if (!c) return;
  if (instant) {
    const prevBehavior = c.style.scrollBehavior;
    c.style.scrollBehavior = "auto";
    c.scrollTop = c.scrollHeight;
    // Keep the newest attachment above the receipt and run details on small screens.
    if (showResults && c.querySelector(".chat-file")) {
      const card = Array.from(c.querySelectorAll(".msg-card")).at(-1);
      const first = card?.querySelector(".chat-file");
      if (first) c.scrollTop += Math.min(0, first.getBoundingClientRect().top - c.getBoundingClientRect().top - 12);
    }
    void c.offsetHeight;
    c.style.scrollBehavior = prevBehavior;
  } else {
    c.scrollTop = c.scrollHeight;
  }
}

let userScrolledChat = false;
function markUserScroll() {
  userScrolledChat = true;
  pendingScrollToBottomThreadId = null;
}

function scheduleScrollChatToBottom(threadId) {
  const tryScroll = () => {
    if (userScrolledChat || state.activeThreadId !== threadId) return;
    scrollChatToBottom(true, true);
    updateScrollBottomButton();
  };
  scrollChatToBottom(true, true);
  requestAnimationFrame(tryScroll);
  setTimeout(tryScroll, 60);
  setTimeout(tryScroll, 220);
  setTimeout(tryScroll, 450);
  if (document.fonts?.ready) {
    document.fonts.ready.then(tryScroll).catch(() => {});
  }
}

function syncViewportHeight() {
  const h = window.visualViewport ? Math.round(window.visualViewport.height) : window.innerHeight;
  document.documentElement.style.setProperty("--app-height", `${h}px`);
}

let unseenCount = 0;
let railHideTimer = null;
const seenTurnKeys = new Set();
let lastRenderedThreadId = null;
let pendingScrollToBottomThreadId = null;
function isChatAtBottom(container) {
  return container.scrollHeight - container.clientHeight - container.scrollTop <= 24;
}

function getChatScrollAnchor(container) {
  const top = container.getBoundingClientRect().top;
  const visible = (element) => element.getBoundingClientRect().bottom > top;
  const card = [...container.children].find(node => !node.matches(".load-more-turns-btn") && visible(node));
  if (!card) return null;
  // A long progress panel can contain many screens of steps.
  const anchor = card.matches(".run-progress-details[open]")
    ? [...card.querySelectorAll(".cc-steps-timeline > *")].find(visible) || card
    : card;
  return { anchor, offset: anchor.getBoundingClientRect().top };
}

function restoreChatScrollAnchor(container, scrollAnchor) {
  if (!scrollAnchor) return;
  if (!container.contains(scrollAnchor.anchor)) {
    const id = scrollAnchor.anchor.dataset.turnId;
    const key = scrollAnchor.anchor.dataset.stepKey;
    if (!id && !key) return;
    const replacement = key ? container.querySelector(`[data-step-key="${CSS.escape(key)}"]`)
      : [...container.children].find(node => node.dataset.turnId === id);
    if (!replacement) return;
    scrollAnchor.anchor = replacement;
  }
  const offset = scrollAnchor.anchor.getBoundingClientRect().top;
  const delta = offset - scrollAnchor.offset;
  if (Math.abs(delta) > 1) {
    container.scrollBy({ top: delta, behavior: "instant" });
  }
}

function updateScrollBottomButton(event) {
  const container = $("chat-messages");
  const rail = $("scroll-rail");
  if (!container || !rail) return;
  const max = container.scrollHeight - container.clientHeight;
  const atBottom = isChatAtBottom(container);
  if (atBottom) unseenCount = 0;
  rail.dataset.atBottom = String(atBottom);
  rail.dataset.atTop = String(container.scrollTop < 80);
  rail.classList.toggle("hidden", max < 200);
  const thumb = $("scroll-rail-thumb");
  if (thumb) thumb.style.transform = `scaleY(${max > 0 ? Math.min(1, container.scrollTop / max) : 1})`;
  const badge = $("scroll-new-badge");
  if (badge) { badge.hidden = unseenCount <= 0; badge.textContent = unseenCount > 99 ? "99+" : String(unseenCount); }
  if (isMobileViewport() && !(event?.type === "scroll" && userScrolledChat)) return;
  rail.classList.add("active");
  clearTimeout(railHideTimer);
  railHideTimer = setTimeout(() => rail.classList.remove("active"), isMobileViewport() ? 900 : 1800);
}
function scrollToMessage(direction) {
  markUserScroll();
  const container = $("chat-messages");
  const cards = Array.from(container.querySelectorAll(".msg-card, .run-progress-details"));
  if (!cards.length) return;
  const top = container.scrollTop;
  const base = container.getBoundingClientRect().top;
  const offset = (el) => el.getBoundingClientRect().top - base + top - 8;
  const target = direction < 0
    ? cards.filter((c) => offset(c) < top - 4).pop() || cards[0]
    : cards.find((c) => offset(c) > top + 4);
  container.scrollTo({ top: target ? offset(target) : container.scrollHeight, behavior: "smooth" });
}
function haptic(ms = 8) { try { navigator.vibrate?.(ms); } catch {} }

async function copyText(text) {
  return copyTextToClipboard(text, {
    onSuccess: () => { showToast("已复制到剪贴板"); haptic(); },
    onError: () => showToast("复制失败"),
  });
}

/* ── Rendering ───────────────────────────────────────────────── */
const threadRunningState = new Map();
const recentlyCompletedThreads = new Map();

function reconcileChildren(container, desiredNodes) {
  const desiredSet = new Set(desiredNodes);
  for (const child of [...container.children]) {
    if (!desiredSet.has(child)) child.remove();
  }
  for (let i = 0; i < desiredNodes.length; i++) {
    const node = desiredNodes[i];
    const current = container.children[i];
    if (current !== node) {
      container.insertBefore(node, current || null);
    }
  }
}

function highlightSearchSnippet(snippet, query) {
  const safeText = escHtml(snippet || "");
  const q = String(query || "").trim();
  if (!safeText || !q) return safeText;
  const escapedQ = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return safeText.replace(new RegExp(escapedQ, "gi"), (m) => `<mark class="thread-search-hit">${m}</mark>`);
  } catch {
    return safeText;
  }
}

function scheduleThreadContentSearch(rawQuery) {
  if (state.threadSearchTimer) {
    window.clearTimeout(state.threadSearchTimer);
    state.threadSearchTimer = null;
  }
  const q = String(rawQuery || "").trim();
  state.threadSearchToken += 1;
  const token = state.threadSearchToken;
  if (!q) {
    if (state.inChatSearch) clearInChatSearch();
    if (state.threadContentMatches.size > 0) {
      state.threadContentMatches = new Map();
      renderThreads();
    }
    return;
  }
  state.threadSearchTimer = window.setTimeout(async () => {
    try {
      const params = new URLSearchParams({ q });
      if (state.activeWorkspaceId) params.set("workspaceId", state.activeWorkspaceId);
      const data = await api(`/api/threads/search?${params.toString()}`);
      if (token !== state.threadSearchToken) return;
      const nextMap = new Map();
      for (const hit of Array.isArray(data?.results) ? data.results : []) {
        if (hit && hit.threadId) nextMap.set(hit.threadId, hit);
      }
      state.threadContentMatches = nextMap;
      renderThreads();
    } catch {
      // Fall back silently to client-side title search if search endpoint fails.
    }
  }, 220);
}

function clearInChatSearchHighlights() {
  const container = $("chat-messages");
  if (!container) return;
  for (const mark of container.querySelectorAll("mark.in-chat-search-hit")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
    parent.normalize();
  }
  for (const card of container.querySelectorAll(".msg-card.search-jump-active")) {
    card.classList.remove("search-jump-active", "search-jump-flash");
  }
}

function highlightTermInElement(rootEl, query) {
  const q = String(query || "").trim();
  if (!rootEl || !q) return;
  const qLower = q.toLowerCase();
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.toLowerCase().includes(qLower)) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p || ["SCRIPT", "STYLE", "MARK", "TEXTAREA", "INPUT"].includes(p.tagName)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let cur;
  while ((cur = walker.nextNode())) nodes.push(cur);
  for (const textNode of nodes) {
    const text = textNode.nodeValue || "";
    const lower = text.toLowerCase();
    const frag = document.createDocumentFragment();
    let pos = 0;
    let idx = lower.indexOf(qLower, pos);
    while (idx !== -1) {
      if (idx > pos) frag.appendChild(document.createTextNode(text.slice(pos, idx)));
      const mark = document.createElement("mark");
      mark.className = "in-chat-search-hit";
      mark.textContent = text.slice(idx, idx + q.length);
      frag.appendChild(mark);
      pos = idx + q.length;
      idx = lower.indexOf(qLower, pos);
    }
    if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
    textNode.parentNode?.replaceChild(frag, textNode);
  }
}

function ensureInChatSearchBar() {
  let bar = document.getElementById("in-chat-search-bar");
  if (bar) return bar;
  const chatEl = $("chat-messages");
  const host = chatEl?.parentElement;
  if (!host) return null;
  bar = document.createElement("div");
  bar.id = "in-chat-search-bar";
  bar.className = "in-chat-search-bar hidden";
  bar.innerHTML = `
    <span class="in-chat-search-label"></span>
    <span class="in-chat-search-counter"></span>
    <button type="button" class="in-chat-search-btn" data-dir="-1" data-tooltip="上一处命中" aria-label="上一处命中">↑</button>
    <button type="button" class="in-chat-search-btn" data-dir="1" data-tooltip="下一处命中" aria-label="下一处命中">↓</button>
    <button type="button" class="in-chat-search-btn close" data-act="close" data-tooltip="关闭定位" aria-label="关闭定位">✕</button>
  `;
  bar.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.act === "close") {
      clearInChatSearch();
      return;
    }
    const dir = Number(btn.dataset.dir || 0);
    if (dir && state.inChatSearch) {
      const len = state.inChatSearch.totalMarks || 0;
      if (len > 0) {
        const nextIdx = (state.inChatSearch.index + dir + len) % len;
        jumpToInChatSearchIndex(nextIdx);
      }
    }
  });
  host.insertBefore(bar, chatEl);
  return bar;
}

function updateInChatSearchBar() {
  const existingBar = document.getElementById("in-chat-search-bar");
  if (existingBar) existingBar.remove();
  const chatEl = $("chat-messages");
  const ctx = state.inChatSearch;
  const total = ctx?.totalMarks || 0;
  const active = Boolean(ctx && ctx.threadId === state.activeThreadId && total);
  if (chatEl) chatEl.classList.toggle("in-chat-search-mode", active);
  const prevBtn = $("scroll-prev-btn");
  const nextBtn = $("scroll-next-btn");
  if (prevBtn) {
    prevBtn.dataset.tooltip = active ? `上一处命中 (${ctx.index + 1}/${total})` : "上一条消息";
  }
  if (nextBtn) {
    nextBtn.dataset.tooltip = active ? `下一处命中 (${ctx.index + 1}/${total})` : "下一条消息";
  }
}

function clearInChatSearch() {
  state.inChatSearch = null;
  clearInChatSearchHighlights();
  updateInChatSearchBar();
}

function collectInChatSearchMarks(ctx, { forceRebuild = false } = {}) {
  const container = $("chat-messages");
  if (!container) return [];
  let marks = forceRebuild ? [] : Array.from(container.querySelectorAll(".msg-body mark.in-chat-search-hit"));
  if (!marks.length) {
    clearInChatSearchHighlights();
    for (const body of container.querySelectorAll(".msg-card .msg-body")) {
      highlightTermInElement(body, ctx.query);
    }
    marks = Array.from(container.querySelectorAll(".msg-body mark.in-chat-search-hit"));
  }
  ctx.totalMarks = marks.length;
  return marks;
}

function jumpToInChatSearchIndex(nextIndex, { scroll = true, forceRebuild = false } = {}) {
  const ctx = state.inChatSearch;
  if (!ctx || ctx.threadId !== state.activeThreadId || !ctx.query) return false;
  const marks = collectInChatSearchMarks(ctx, { forceRebuild });
  if (!marks.length) {
    updateInChatSearchBar();
    return false;
  }
  const safeIndex = nextIndex < 0 ? marks.length - 1 : Math.max(0, Math.min(nextIndex, marks.length - 1));
  ctx.index = safeIndex;
  for (const m of marks) m.classList.remove("current");
  const container = $("chat-messages");
  if (container) {
    for (const c of container.querySelectorAll(".msg-card.search-jump-active")) {
      c.classList.remove("search-jump-active", "search-jump-flash");
    }
  }
  const targetMark = marks[safeIndex];
  for (let d = targetMark.closest("details"); d; d = d.parentElement?.closest("details")) {
    d.open = true;
  }
  targetMark.classList.add("current");
  const card = targetMark.closest(".msg-card");
  if (card) {
    card.classList.add("search-jump-active");
    if (scroll) {
      card.classList.add("search-jump-flash");
      window.setTimeout(() => card.classList.remove("search-jump-flash"), 1400);
    }
  }
  updateInChatSearchBar();
  if (scroll) {
    markUserScroll();
    const centerMark = () => {
      if (container && targetMark.isConnected) {
        void container.offsetHeight;
        const cRect = container.getBoundingClientRect();
        const mRect = targetMark.getBoundingClientRect();
        if (mRect.height > 0 || mRect.width > 0) {
          const targetTop = Math.max(
            0,
            Math.min(
              container.scrollHeight - container.clientHeight,
              container.scrollTop + (mRect.top - cRect.top) - (cRect.height / 2) + (mRect.height / 2)
            )
          );
          container.scrollTo({ top: targetTop, behavior: "instant" });
          return;
        }
      }
      targetMark.scrollIntoView({ behavior: "instant", block: "center" });
    };
    window.requestAnimationFrame(() => {
      centerMark();
      window.requestAnimationFrame(centerMark);
    });
  }
  return true;
}

function renderThreads() {
  const list = $("thread-list");
  const q = state.threadQuery.trim().toLowerCase();
  const titleMatchesQuery = (t) => {
    if (!q) return true;
    return t.title.toLowerCase().includes(q) || t.activeProvider.toLowerCase().includes(q);
  };
  const matchesQuery = (t) => {
    if (state.activeWorkspaceId && t.workspaceId !== state.activeWorkspaceId) return false;
    if (!q) return true;
    return titleMatchesQuery(t) || state.threadContentMatches.has(t.id);
  };
  const sortSearchMatches = (arr) => {
    if (!q) return arr;
    return arr.slice().sort((a, b) => {
      const aTitle = titleMatchesQuery(a) ? 0 : 1;
      const bTitle = titleMatchesQuery(b) ? 0 : 1;
      return aTitle - bTitle;
    });
  };
  const wsThreads = state.threads.filter((t) => !state.activeWorkspaceId || t.workspaceId === state.activeWorkspaceId);
  if (!(state.unreadThreadIds instanceof Set)) state.unreadThreadIds = new Set();
  if (!(state.prevBusyThreadIds instanceof Set)) state.prevBusyThreadIds = new Set();
  state.prevBusyThreadIds = updateUnreadThreads({
    threads: state.threads,
    unread: state.unreadThreadIds,
    prevBusy: state.prevBusyThreadIds,
    activeId: state.activeThreadId,
    isBusy: (run) => matchesStatusFilter({ liveRun: run }, "running"),
  });
  const statusCounts = countThreadStatuses(wsThreads, state.unreadThreadIds);
  statusCounts.unread = wsThreads.filter(t => !t.archived && state.unreadThreadIds.has(t.id)).length;
  const verifiedCount = countVerifiedThreads(wsThreads);
  const filterBar = $("thread-status-filter");
  if (filterBar) {
    for (const btn of filterBar.querySelectorAll("[data-status-filter]")) {
      const key = btn.dataset.statusFilter;
      const active = (state.threadStatusFilter || "all") === key;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      const countEl = btn.querySelector(`[data-count-for="${key}"]`);
      if (countEl) countEl.textContent = String(statusCounts[key] ?? 0);
    }
    const verifiedEl = filterBar.querySelector("[data-count-for='verified']");
    if (verifiedEl) {
      const text = verifiedCount ? `✓${verifiedCount}` : "";
      if (verifiedEl.textContent !== text) verifiedEl.textContent = text;
      verifiedEl.hidden = !verifiedCount;
      verifiedEl.dataset.tooltip = `其中 ${verifiedCount} 个验收通过；其余为单轮结束或手动确认收件`;
    }
  }
  const filtered = sortSearchMatches(
    state.threads.filter((t) => !t.archived && matchesQuery(t) && matchesStatusFilter(t, state.threadStatusFilter, state.unreadThreadIds)),
  );
  const archived = state.threadStatusFilter === "unread" ? [] : sortSearchMatches(state.threads.filter((t) => t.archived && matchesQuery(t)));
  renderCompareGroupBar();

  // Index existing DOM nodes by thread id so running animations & focus never reset on poll/SSE.
  const existingItems = new Map();
  for (const el of list.querySelectorAll(".thread-item[data-thread-id]")) {
    existingItems.set(el.dataset.threadId, el);
  }

  const syncThreadItem = (thread, isArchived = false) => {
    const isRunning = matchesStatusFilter(thread, "running");
    const activeProv = (isRunning ? thread.liveRun?.provider : null) || thread.activeProvider;
    const providerKey = ["claude", "codex"].includes(activeProv) ? activeProv : "agy";
    const completedTime = formatTime(lastTaskCompletedAt(thread));
    const actionsKey = isArchived ? "archived" : thread.pinned ? "pinned" : "normal";
    const progress = isRunning ? runProgress(thread) : null;
    const metaLeftText = `${isArchived ? "已归档 · " : thread.pinned ? "置顶 · " : ""}${progress?.stage || providerShortLabel(activeProv)} · ${threadTurnCount(thread)} 条`;

    let item = existingItems.get(thread.id);
    if (!item) {
      item = document.createElement("div");
      item.setAttribute("role", "listitem");
      item.tabIndex = 0;
      item.dataset.threadId = thread.id;
      item.className = "thread-item";
      item.innerHTML = `
        <div class="thread-item-head">
          <span class="thread-title-row">
            <span class="thread-item-title" data-tooltip="双击重命名对话"></span>
          </span>
          <button type="button" class="row-more mobile-only" aria-label="对话操作" aria-haspopup="dialog">⋯</button>
          <span class="thread-item-actions"></span>
        </div>
        <span class="thread-item-meta">
          <span class="thread-meta-left"></span>
          <span class="thread-meta-time" data-tooltip="最后一次任务完成时间"></span>
        </span>
      `;
      const titleEl = item.querySelector(".thread-item-title");
      titleEl.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        if (item._threadRef) startInlineRename(item._threadRef, titleEl);
      });
      // Intent prefetching (Linear / Telegram pattern): warm thread detail on hover or touchstart
      let prefetchTimer = 0;
      const triggerPrefetch = () => {
        const cur = item._threadRef;
        if (cur && cur.turnsLoaded === false && !threadDetailInFlight.has(cur.id)) {
          void loadThreadDetail(cur.id);
        }
      };
      item.addEventListener("pointerenter", () => {
        if (prefetchTimer) window.clearTimeout(prefetchTimer);
        prefetchTimer = window.setTimeout(triggerPrefetch, 80);
      }, { passive: true });
      item.addEventListener("pointerleave", () => {
        if (prefetchTimer) { window.clearTimeout(prefetchTimer); prefetchTimer = 0; }
      }, { passive: true });
      item.addEventListener("touchstart", triggerPrefetch, { passive: true });
      item.addEventListener("click", (e) => {
        if (e.target.closest(".thread-rename-input")) return;
        const more = e.target.closest(".row-more");
        if (more) return showRowActions(more, item.querySelectorAll("[data-act]"));
        const cur = item._threadRef;
        if (!cur) return;
        const actBtn = e.target.closest("[data-act]");
        if (actBtn) {
          e.stopPropagation();
          const act = actBtn.dataset.act;
          if (act === "rename") startInlineRename(cur, titleEl);
          else if (act === "pin") void togglePinThread(cur);
          else if (act === "archive") void archiveThread(cur);
          else if (act === "unarchive") void unarchiveThread(cur);
          else if (act === "delete") void deleteThread(cur);
          return;
        }
        recentlyCompletedThreads.delete(cur.id);
        const searchQ = state.threadQuery.trim();
        const hit = searchQ ? state.threadContentMatches.get(cur.id) : null;
        const jumpSearch = hit && Array.isArray(hit.matchedTurnIds) && hit.matchedTurnIds.length
          ? { query: searchQ, turnIds: hit.matchedTurnIds.slice(), index: -1 }
          : null;
        if (jumpSearch && (cur.id !== state.activeThreadId ||
            jumpSearch.turnIds.some(id => !threadTurns(cur).some(turn => turn.id === id)))) {
          if (isMobileViewport()) setDrawerOpen(false);
          showSource(cur.id, jumpSearch.turnIds.at(-1), {ids:jumpSearch.turnIds,query:searchQ});
          return;
        }
        selectThread(cur.id, { jumpSearch });
      });
    }
    item._threadRef = thread;

    const wasRunning = threadRunningState.get(thread.id) === true;
    threadRunningState.set(thread.id, isRunning);
    if (isRunning) {
      recentlyCompletedThreads.delete(thread.id);
    } else if (wasRunning) {
      // Only a clean "completed" may show the success badge; interrupted/unknown are warnings.
      const finishStatus = runFinishOutcome(thread);
      if (thread.id !== state.activeThreadId) {
        recentlyCompletedThreads.set(thread.id, finishStatus);
      }
      item.classList.remove("just-finished-flash", "is-finish-failed");
      void item.offsetWidth;
      item.classList.add("just-finished-flash");
      if (finishStatus !== "completed") item.classList.add("is-finish-failed");
      window.setTimeout(() => {
        item.classList.remove("just-finished-flash");
      }, 2200);
    }
    if (thread.id === state.activeThreadId) {
      recentlyCompletedThreads.delete(thread.id);
    }
    const doneBadgeStatus = recentlyCompletedThreads.get(thread.id) || "";

    item.classList.toggle("active", thread.id === state.activeThreadId);
    item.classList.toggle("is-pinned", Boolean(thread.pinned));
    item.classList.toggle("is-running", isRunning);
    item.classList.toggle("is-archived", isArchived);
    item.classList.toggle("is-just-completed", Boolean(doneBadgeStatus));
    item.classList.toggle("is-finish-failed", Boolean(doneBadgeStatus) && doneBadgeStatus !== "completed");
    item.classList.toggle("is-unread", state.unreadThreadIds.has(thread.id));
    const listStatus = isArchived ? "" : classifyThreadStatus(thread, state.unreadThreadIds);
    if ((item.dataset.status || "") !== listStatus) {
      if (listStatus) item.dataset.status = listStatus;
      else delete item.dataset.status;
    }

    if (isRunning) {
      if (item.dataset.provider !== providerKey) item.dataset.provider = providerKey;
      if (!item.style.getPropertyValue("--breathe-delay")) {
        item.style.setProperty("--breathe-delay", `-${Date.now() % 2600}ms`);
      }
      if (!item.querySelector(":scope > .run-orbit")) {
        const orbitWrap = document.createElement("div");
        orbitWrap.innerHTML = `<svg class="run-orbit" aria-hidden="true" style="--orbit-delay:-${Date.now() % 3200}ms"><rect class="o1" pathLength="100"/><rect class="o2" pathLength="100"/><rect class="o3" pathLength="100"/><rect class="o4" pathLength="100"/></svg>`;
        item.insertBefore(orbitWrap.firstElementChild, item.firstChild);
      }
    } else {
      if (item.dataset.provider) delete item.dataset.provider;
      if (item.style.getPropertyValue("--breathe-delay")) item.style.removeProperty("--breathe-delay");
      item.querySelector(":scope > .run-orbit")?.remove();
    }

    const titleRow = item.querySelector(".thread-title-row");
    const desiredLogoProv = isRunning ? activeProv : "";
    if ((titleRow.dataset.liveProv || "") !== desiredLogoProv) {
      titleRow.dataset.liveProv = desiredLogoProv;
      titleRow.querySelector(".vendor-live-logo")?.remove();
      if (desiredLogoProv) {
        titleRow.insertAdjacentHTML("afterbegin", vendorLogoSvg(desiredLogoProv));
      }
    }

    const titleEl = item.querySelector(".thread-item-title");
    if (titleEl && !item.querySelector(".thread-rename-input") && titleEl.textContent !== thread.title) {
      titleEl.textContent = thread.title;
    }

    const actionsEl = item.querySelector(".thread-item-actions");
    if (actionsEl.dataset.actionsKey !== actionsKey) {
      actionsEl.dataset.actionsKey = actionsKey;
      actionsEl.innerHTML = `<button type="button" hidden data-act="rename" aria-label="重命名对话标题"></button>${
        isArchived
          ? `<button type="button" class="thread-act-btn" data-act="unarchive" data-tooltip="取消归档" aria-label="取消归档">↩</button>`
          : `<button type="button" class="thread-act-btn${thread.pinned ? " pinned" : ""}" data-act="pin" data-tooltip="${thread.pinned ? "取消置顶" : "置顶对话"}" aria-label="${thread.pinned ? "取消置顶" : "置顶对话"}">★</button>
             <button type="button" class="thread-act-btn archive" data-act="archive" data-tooltip="归档对话" aria-label="归档对话">📥</button>`
      }
      <button type="button" class="thread-act-btn danger" data-act="delete" data-tooltip="删除对话" aria-label="删除对话">✕</button>`;
    }

    const metaLeft = item.querySelector(".thread-meta-left");
    if (metaLeft && metaLeft.textContent !== metaLeftText) metaLeft.textContent = metaLeftText;
    const metaTime = item.querySelector(".thread-meta-time");
    if (metaTime && metaTime.textContent !== completedTime) metaTime.textContent = completedTime;

    const contentHit = q ? state.threadContentMatches.get(thread.id) : null;
    const snippetText = contentHit?.snippet || "";
    let snippetEl = item.querySelector(".thread-item-snippet");
    if (snippetText) {
      if (!snippetEl) {
        snippetEl = document.createElement("span");
        snippetEl.className = "thread-item-snippet";
        const metaEl = item.querySelector(".thread-item-meta");
        if (metaEl) item.insertBefore(snippetEl, metaEl);
        else item.appendChild(snippetEl);
      }
      const snippetKey = `${q}\0${snippetText}`;
      if (snippetEl.dataset.snippetKey !== snippetKey) {
        snippetEl.dataset.snippetKey = snippetKey;
        const countBadge = contentHit.matchCount > 1 ? `<span class="thread-snippet-count">${contentHit.matchCount}处</span>` : "";
        snippetEl.innerHTML = `${countBadge}${highlightSearchSnippet(snippetText, state.threadQuery.trim())}`;
      }
    } else if (snippetEl) {
      snippetEl.remove();
    }

    let donePill = item.querySelector(".thread-done-pill");
    if (doneBadgeStatus) {
      if (!donePill) {
        donePill = document.createElement("span");
        donePill.className = "thread-done-pill";
        item.querySelector(".thread-item-meta")?.appendChild(donePill);
      }
      donePill.textContent = "";
      donePill.dataset.tooltip = FINISH_OUTCOME_LABELS[doneBadgeStatus] || FINISH_OUTCOME_LABELS.unknown;
      donePill.setAttribute("aria-label", donePill.dataset.tooltip);
      donePill.classList.toggle("failed", doneBadgeStatus !== "completed");
    } else if (donePill) {
      donePill.remove();
    }

    // Delivery / review state tag — distinguishes 单轮结束 from 验收通过 at a glance.
    const tagStatus = progress?.queued ? "queued" : ["review", "rejected", "verified", "confirmed", "interrupted", "unknown", "paused", "checking", "waiting", "failed"].includes(listStatus) ? listStatus : "";
    let stateTag = item.querySelector(".thread-state-tag");
    if (tagStatus) {
      if (!stateTag) {
        stateTag = document.createElement("span");
        stateTag.className = "thread-state-tag";
        item.querySelector(".thread-meta-left")?.after(stateTag);
      }
      if (stateTag.dataset.status !== tagStatus) {
        stateTag.dataset.status = tagStatus;
        stateTag.textContent = tagStatus === "queued" ? "等待执行" : STATUS_LABELS[tagStatus];
      }
    } else if (stateTag) {
      stateTag.remove();
    }

    return item;
  };


  if (filtered.length === 0 && archived.length === 0) {
    list.replaceChildren();
    const empty = document.createElement("div");
    empty.style.cssText = "padding:16px 8px;color:var(--text-dim);font-size:12px;text-align:center;";
    empty.textContent = "暂无匹配的对话";
    list.appendChild(empty);
    return;
  }

  const threadActivityMs = (t) => {
    const isRunning = runIsBusy(t.liveRun);
    const turns = threadTurns(t);
    const lastTurnAt = (turns.length ? turns[turns.length - 1]?.createdAt : null) || t?.lastTurnAt || null;
    // Running threads' liveRun/updatedAt heartbeats must not affect list ordering;
    // sort by the last message timestamp (with idle/creation fallbacks).
    const candidates = [lastTurnAt, t?.lastAssistantAt];
    if (!isRunning) {
      candidates.push(t?.liveRun?.completedAt, t?.updatedAt);
    }
    candidates.push(t?.createdAt);
    let best = 0;
    for (const c of candidates) {
      if (!c) continue;
      const ms = Date.parse(c);
      if (Number.isFinite(ms) && ms > best) best = ms;
    }
    return best;
  };
  const sorted = [...filtered].sort((a, b) => {
    if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
    const diff = threadActivityMs(b) - threadActivityMs(a);
    if (diff !== 0) return diff;
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  });
  const desiredTopNodes = sorted.map((thread) => syncThreadItem(thread, false));

  if (archived.length > 0) {
    let section = list.querySelector(":scope > .archived-threads-section");
    if (!section) {
      section = document.createElement("details");
      section.className = "archived-threads-section";
      section.open = Boolean(state.archivedSectionOpen);
      section.addEventListener("toggle", () => {
        if (!section.isConnected) return;
        state.archivedSectionOpen = section.open;
        renderThreads();
        // 已归档对话与订阅额度互斥：展开归档 → 收起额度；收起归档 → 展开额度
        setQuotaCollapsed(section.open);
      });
      const summary = document.createElement("summary");
      summary.className = "archived-threads-summary";
      summary.innerHTML = `<span class="archived-triangle" aria-hidden="true">▶</span><span class="archived-count-label"></span>`;
      section.appendChild(summary);
      const archivedList = document.createElement("div");
      archivedList.className = "archived-threads-list";
      section.appendChild(archivedList);
    }
    const countLabel = section.querySelector(".archived-count-label");
    const desiredCountText = `已归档对话 (${archived.length})`;
    if (countLabel && countLabel.textContent !== desiredCountText) {
      countLabel.textContent = desiredCountText;
    }
    const archivedList = section.querySelector(".archived-threads-list");
    const sortedArchived = [...(section.open ? archived : [])].sort((a, b) =>
      String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
    );
    reconcileChildren(archivedList, sortedArchived.map((thread) => syncThreadItem(thread, true)));
    desiredTopNodes.push(section);
  }

  reconcileChildren(list, desiredTopNodes);
}

function providerStatusLabel(provider) {
  if (!provider?.retryAt) return provider?.badge || "暂无可用模型";
  const time = new Date(provider.retryAt).toLocaleString(getLocale(), {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  return `${provider.badge} · ${time} 后重查`;
}

function renderSpeedControls(detail) {
  const enabled = detail?.serviceTiers?.includes("priority");
  const unavailable = !enabled && state.selectedProvider === "claude" &&
    ["opus", "claude-opus-5-5", "claude-fable-5-2"].includes(detail?.id);
  const select = $("speed-select");
  select.classList.toggle("hidden", !enabled && !unavailable);
  $("sheet-speed-section").classList.toggle("hidden", !enabled && !unavailable);
  // Catalog defaults are hints. Only an explicit request selects priority.
  if (!enabled && selectedModelReady()) state.selectedServiceTier = null;
  else if (enabled && state.selectedServiceTier !== "priority") state.selectedServiceTier = "default";
  if (!enabled && !unavailable) return;
  const hint = unavailable ? "快速需执行器支持及额外用量额度" : "快速可能额外计费，也可能按标准处理";
  $("speed-hint").textContent = hint;
  select.dataset.tooltip = hint;
  const fast = select.querySelector('option[value="priority"]');
  fast.disabled = unavailable;
  fast.textContent = unavailable ? "快速不可用 · 需额外用量额度" : "速度: 快速";
  select.value = state.selectedServiceTier ?? "default";
  for (const radio of document.querySelectorAll('input[name="sheet-speed"]')) {
    radio.disabled = unavailable && radio.value === "priority";
    radio.checked = radio.value === select.value;
    radio.parentElement.classList.toggle("active", radio.checked);
  }
}

function selectSpeed(event) {
  const value = event.target.value;
  if (value === (state.selectedServiceTier ?? "default")) return;
  const list = $("sheet-model-list");
  const position = list.scrollTop;
  state.selectedServiceTier = value;
  haptic(6);
  renderProviderControls();
  list.scrollTop = position;
}

function renderProviderControls() {
  const pSelect = $("provider-select");
  const mSelect = $("model-select");
  const eSelect = $("effort-select");
  pSelect.innerHTML = "";

  for (const p of state.providers) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = `${p.name} (${providerStatusLabel(p)})`;
    opt.selected = p.id === state.selectedProvider;
    pSelect.appendChild(opt);
  }

  const currentP = state.providers.find((p) => p.id === state.selectedProvider) || state.providers[0];
  mSelect.innerHTML = "";
  if (currentP) {
    if (currentP.models.length && !currentP.models.includes(state.selectedModel)) {
      state.selectedModel = currentP.defaultModel;
      state.selectedServiceTier = null;
    }
    for (const m of currentP.models) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      opt.selected = m === state.selectedModel;
      mSelect.appendChild(opt);
    }
  }

  const detail = selectedModelDetail(currentP, state.selectedModel);
  renderSpeedControls(detail);
  const efforts = Array.isArray(detail?.efforts) ? detail.efforts : [];
  if (eSelect) {
    eSelect.innerHTML = "";
    if (efforts.length === 0) {
      if (selectedModelReady()) state.selectedEffort = null;
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "思考强度: 默认";
      eSelect.appendChild(opt);
      eSelect.disabled = true;
      eSelect.dataset.tooltip = "当前模型使用原生默认思考强度，不支持手动调整";
    } else {
      const values = efforts.map((e) => e.value);
      const saved = localStorage.getItem(effortStorageKey(state.selectedProvider, state.selectedModel));
      const candidate = [state.selectedEffort, saved, detail?.defaultEffort, values[0]].find((v) =>
        v && values.includes(v),
      );
      state.selectedEffort = candidate || values[0];
      eSelect.disabled = false;
      eSelect.dataset.tooltip = "选择思考强度";
      for (const item of efforts) {
        const opt = document.createElement("option");
        opt.value = item.value;
        opt.textContent = effortOptionLabel(item);
        opt.selected = item.value === state.selectedEffort;
        eSelect.appendChild(opt);
      }
    }
  }

  const appEl = $("app");
  if (appEl) appEl.dataset.activeProvider = state.selectedProvider || "agy";

  const shortProvider = providerShortLabel(state.selectedProvider);
  const friendlyModel = modelDisplayName(currentP, state.selectedModel);
  const effortShort = state.selectedEffort ? effortShortLabel(state.selectedEffort) : "";
  const effortTag = effortShort ? ` · ${effortShort}` : "";
  const speed = state.selectedServiceTier === "priority" ? "快速" : state.selectedServiceTier === "default" ? "标准" : "";
  const summaryText = `${shortProvider} · ${friendlyModel}${effortTag}${speed ? " · " + speed : ""}`;

  setProviderDot($("mobile-provider-dot"), state.selectedProvider);
  if ($("mobile-provider-label")) $("mobile-provider-label").textContent = shortProvider;

  setProviderDot($("composer-chip-dot"), state.selectedProvider);
  if ($("composer-chip-label")) $("composer-chip-label").textContent = `${shortProvider} · ${friendlyModel}`;
  const chipEffortEl = $("composer-chip-effort");
  if (chipEffortEl) {
    const fastTag = state.selectedServiceTier === "priority" ? speed : "";
    if (effortShort || fastTag) {
      chipEffortEl.textContent = [effortShort, fastTag].filter(Boolean).join(" · ");
      chipEffortEl.classList.remove("hidden");
    } else {
      chipEffortEl.textContent = "";
      chipEffortEl.classList.add("hidden");
    }
  }

  setProviderDot($("collapsed-provider-dot"), state.selectedProvider);
  if ($("collapsed-model-summary")) $("collapsed-model-summary").textContent = summaryText;

  renderMobileModelSheet(currentP, detail, efforts, summaryText);

  const thread = activeThread();
  const handoffHint = $("handoff-hint");
  const quotaItems = Array.isArray(state.quotas?.items) ? state.quotas.items : [];
  const curQuota = quotaItems.find((q) => q.provider === state.selectedProvider);
  const lowQuota = curQuota && typeof curQuota.usedPct === "number" && curQuota.usedPct <= 10;
  if (lowQuota) {
    const backups = quotaItems
      .filter((q) => q.provider !== state.selectedProvider && (q.usedPct === null || q.usedPct > 15))
      .map((q) => q.label || q.provider);
    const resetPart = curQuota.resetIn && curQuota.resetIn !== "—" ? `（预计 ${curQuota.resetIn} 后重置）` : "";
    const backupPart = backups.length ? ` · 建议切换至 ${backups.join(" / ")}` : "";
    handoffHint.textContent = `⚠️ ${curQuota.label || state.selectedProvider} 当前窗口仅剩 ${curQuota.usedPct}%${resetPart}${backupPart}`;
  } else if (thread && threadTurnCount(thread) > 0 && thread.activeProvider !== state.selectedProvider) {
    handoffHint.textContent = `发送时将自动携带 ${providerShortLabel(thread.activeProvider)} → ${providerShortLabel(state.selectedProvider)} 精简上下文交接摘要`;
  } else {
    handoffHint.textContent = "";
  }
  if (thread && threadTurnCount(thread) > 0 && thread.activeProvider !== state.selectedProvider) {
    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "garden-btn is-link";
    preview.textContent = "交接预览";
    preview.addEventListener("click", () => showHandoff(api,thread.id,state.selectedProvider,state.selectedModel,state.quotedTurn));
    handoffHint.append(preview);
  }
}

function renderMobileModelSheet(currentP, detail, efforts, summaryText) {
  const subtitle = $("model-sheet-subtitle");
  if (subtitle) subtitle.textContent = summaryText;

  const tabsEl = $("sheet-provider-tabs");
  if (tabsEl) {
    tabsEl.replaceChildren();
    for (const p of state.providers) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sheet-provider-tab${p.id === state.selectedProvider ? " active" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(p.id === state.selectedProvider));
      btn.dataset.providerId = p.id;
      const dot = document.createElement("span");
      dot.className = `provider-dot ${p.id}`;
      const name = document.createElement("span");
      name.className = "sheet-provider-name";
      name.textContent = providerShortLabel(p.id);
      btn.append(dot, name);
      btn.addEventListener("click", () => {
        if (p.id === state.selectedProvider) return;
        haptic(6);
        switchProvider(p.id);
      });
      tabsEl.appendChild(btn);
    }
  }

  const listEl = $("sheet-model-list");
  const countEl = $("sheet-model-count");
  const modelList = currentP?.modelDetails?.length
    ? currentP.modelDetails
    : (currentP?.models || []).map((id) => ({ id, displayName: id, isDefault: id === currentP?.defaultModel }));
  if (countEl) countEl.textContent = modelList.length ? `${modelList.length} 个模型` : providerStatusLabel(currentP);

  if (listEl) {
    listEl.replaceChildren();
    for (const m of modelList) {
      const isSelected = m.id === state.selectedModel;
      const item = document.createElement("button");
      item.type = "button";
      item.className = `sheet-model-item${isSelected ? " active" : ""}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(isSelected));
      item.dataset.modelId = m.id;

      const textWrap = document.createElement("span");
      textWrap.className = "sheet-model-text";
      const titleRow = document.createElement("span");
      titleRow.className = "sheet-model-name-row";
      const nameSpan = document.createElement("span");
      nameSpan.className = "sheet-model-name";
      nameSpan.textContent = m.displayName || m.id;
      titleRow.appendChild(nameSpan);
      if (m.isDefault) {
        const badge = document.createElement("span");
        badge.className = "sheet-model-badge";
        badge.textContent = "默认";
        titleRow.appendChild(badge);
      }
      textWrap.appendChild(titleRow);
      if (m.displayName && m.displayName !== m.id) {
        const idSpan = document.createElement("span");
        idSpan.className = "sheet-model-id";
        idSpan.textContent = m.id;
        textWrap.appendChild(idSpan);
      }

      const check = document.createElement("span");
      check.className = "sheet-model-check";
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = isSelected
        ? `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4.5 10.5 8.5 14.5 16 6.5"/></svg>`
        : "";

      item.append(textWrap, check);
      item.addEventListener("click", () => {
        if (state.selectedModel === m.id) return;
        haptic(6);
        state.selectedModel = m.id;
        state.selectedServiceTier = null;
        state.selectedEffort = null;
        renderProviderControls();
      });
      listEl.appendChild(item);
    }
  }

  const effortPillsEl = $("sheet-effort-pills");
  const effortHintEl = $("sheet-effort-hint");
  if (effortPillsEl) {
    effortPillsEl.replaceChildren();
    if (efforts.length === 0) {
      if (effortHintEl) effortHintEl.textContent = "原生默认";
      const note = document.createElement("div");
      note.className = "sheet-effort-empty";
      note.textContent = "当前模型使用原生默认思考强度，不支持手动调整";
      effortPillsEl.appendChild(note);
    } else {
      const curShort = state.selectedEffort ? effortShortLabel(state.selectedEffort) : "";
      if (effortHintEl) effortHintEl.textContent = curShort ? `当前 · ${curShort}` : "";
      for (const item of efforts) {
        const active = item.value === state.selectedEffort;
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = `sheet-effort-pill${active ? " active" : ""}`;
        pill.setAttribute("role", "radio");
        pill.setAttribute("aria-checked", String(active));
        pill.dataset.effortValue = item.value;
        pill.textContent = effortShortLabel(item.value);
        if (item.label && item.label !== item.value) {
          pill.title = item.label;
        }
        pill.addEventListener("click", () => {
          if (state.selectedEffort === item.value) return;
          haptic(6);
          state.selectedEffort = item.value;
          localStorage.setItem(effortStorageKey(state.selectedProvider, state.selectedModel), state.selectedEffort);
          renderProviderControls();
        });
        effortPillsEl.appendChild(pill);
      }
    }
  }
}

function setComposerControlsOpen(open) {
  const next = Boolean(open);
  if (state.composerControlsOpen === next) return;
  state.composerControlsOpen = next;
  if (next && isMobileViewport()) {
    $("composer-input")?.blur();
  }
  applyLayoutStates();
  if (next) {
    requestAnimationFrame(() => {
      if (!state.composerControlsOpen) return;
      $("mobile-model-sheet")?.focus({ preventScroll: true });
      const activeItem = $("sheet-model-list")?.querySelector(".sheet-model-item.active");
      activeItem?.scrollIntoView({ block: "nearest" });
    });
  } else if ($("mobile-model-sheet")?.contains(document.activeElement)) {
    $("composer-controls-toggle")?.focus({ preventScroll: true });
  }
}

function resultCard(file, url, recent) {
  const {name, size, type = ""} = file;
  const en = getLocale() === "en-US";
  const save = en ? "Save" : "保存";
  const preview = en ? "Preview" : "预览";
  const ext = name.split(".").pop().toUpperCase();
  const figure = document.createElement("figure");
  figure.className = "chat-file";
  const row = document.createElement("figcaption");
  const main = document.createElement("a");
  const download = document.createElement("a");
  download.href = main.href = url;
  download.download = main.download = name;
  download.textContent = save;
  download.setAttribute("aria-label", save + " " + name);
  main.innerHTML = '<span class="file-symbol" aria-hidden="true"></span><span><strong></strong><small></small></span>';
  main.querySelector("strong").textContent = name;
  main.querySelector("small").textContent = formatBytes(size);
  const badge = main.firstChild;
  badge.textContent = ext.slice(0,4);
  badge.dataset.kind = ext;
  row.append(main, download);
  const src = url + "/preview";
  if (type === "application/pdf") {
    main.removeAttribute("download");
    main.href = src;
    main.target = "_blank";
    main.rel = "noopener";
    main.querySelector("small").append(" · " + preview);
  } else if (type.startsWith("image/")) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", preview + " " + name);
    const img = new Image();
    img.alt = name;
    img.decoding = "async";
    if (!recent) img.loading = "lazy";
    img.addEventListener("error", () => { button.remove(); main.querySelector("small").append(en ? " · Preview unavailable" : " · 无法预览"); });
    img.src = src;
    button.append(img);
    button.addEventListener("click", () => {
      openImageLightbox(img.src, name);
      const overlay = $("zmy-image-lightbox");
      overlay.append(download.cloneNode(true));
      overlay.querySelector("button").focus();
    });
    figure.append(button);
  } else if (/^(video|audio)\//.test(type)) {
    const player = document.createElement(type.split("/")[0]);
    if (player.tagName === "VIDEO") Object.assign(player,{width:384,height:216,playsInline:true});
    if (!recent) player.setAttribute("loading","lazy");
    player.controls = true;
    player.preload = "none";
    player.setAttribute("aria-label", name);
    player.src = src;
    figure.append(player);
  }
  figure.append(row);
  return figure;
}

async function showReplyFiles(threadId, turn, body, recent) {
  const path = "/api/chat-files/" + encodeURIComponent(threadId) + "/" + encodeURIComponent(turn.id);
  const group = document.createElement("div");
  group.className = "chat-files";
  body.after(group);
  let files;
  try {
    ({files} = await api(path));
  } catch {
    const retry = document.createElement("button");
    retry.textContent = getLocale() === "en-US" ? "Reload attachments" : "重新加载附件";
    retry.addEventListener("click", () => { group.remove(); void showReplyFiles(threadId, turn, body, recent); });
    group.append(retry);
    return;
  }
  if (!group.isConnected) return;
  if (!files?.length) {
    if (turn.content.includes("sandbox:/mnt/data/")) {
      group.textContent = getLocale() === "en-US" ? "Original file unavailable" : "旧附件暂时无法读取";
    }
    return;
  }
  const chat = $("chat-messages"), follow = isChatAtBottom(chat);
  const refs = new Map();
  for (const file of files) {
    group.append(resultCard(file, appBase + path + "/" + file.key, recent));
    for (const ref of file.refs) refs.set(ref, file.name);
  }
  // Only simplify successfully resolved references. Preserve code examples, external links and original copy text.
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode());) {
    if (node.parentElement.closest("pre,a")) continue;
    const links = /!?\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))\s*\)/g;
    const clean = (keepLabel) => node.data.replace(links, (source, label, angle, ref) =>
      refs.has(angle || ref) ? (keepLabel ? label : "") : source);
    if (refs.has(node.data.trim())) node.data = refs.get(node.data.trim());
    else if (node.data.includes("](")) node.data = clean(false).trim() ? clean(true) : "";
  }
  for (const p of body.querySelectorAll("p")) if (!p.textContent.trim()) p.remove();
  if (follow) scrollChatToBottom(true, true);
}

function renderMessages() {
  const pendingSubmission = receipts.get(state.activeThreadId);
  updateToWorkflowButton();
  const thread = activeThread();
  const ws = activeWorkspace();
  // Knowledge links can still identify the open chat when filters hide its sidebar row.
  const title = $("thread-title");
  title.classList.toggle("active", Boolean(thread));
  title.dataset.workspaceId = thread?.workspaceId || state.activeWorkspaceId || "";
  if (thread) title.dataset.threadId = thread.id;
  else delete title.dataset.threadId;
  title.removeAttribute("data-i18n");
  title.textContent = thread ? thread.title : t("请选择或新建对话");
  const mountText = ws ? `共享目录: ${ws.path}  |  远端映射: ${ws.remoteMount}` : "";
  if ($("active-mount-badge")) $("active-mount-badge").textContent = mountText;
  if ($("active-mount-badge-mobile")) $("active-mount-badge-mobile").textContent = mountText;

  const container = $("chat-messages");
  const followBottom = isChatAtBottom(container);
  const isFreshThread = lastRenderedThreadId !== (thread?.id ?? null);
  const forceScrollBottom = Boolean(thread?.id && (isFreshThread || pendingScrollToBottomThreadId === thread.id));
  const scrollAnchor = !forceScrollBottom && !followBottom ? getChatScrollAnchor(container) : null;
  if (isFreshThread) {
    renderedRunPanel = null;
    renderMessages._seenTurnIds = new Set();
    renderMessages._nodeCache = new Map();
  }
  const seenTurnIds = (renderMessages._seenTurnIds ||= new Set());
  const nodeCache = (renderMessages._nodeCache ||= new Map());
  lastRenderedThreadId = thread?.id ?? null;
  const turns = threadTurns(thread);
  if (thread && thread.turnsLoaded === false && turns.length === 0 && pendingSubmission?.threadId !== thread.id) {
    container.replaceChildren();
    const skel = document.createElement("div");
    skel.className = "chat-skeleton";
    skel.setAttribute("aria-label", "正在加载对话记录");
    skel.innerHTML = `
      <div class="skel-card is-user">
        <div class="skel-line w-25"></div>
        <div class="skel-line w-85"></div>
      </div>
      <div class="skel-card is-assistant">
        <div class="skel-line w-25"></div>
        <div class="skel-line w-95"></div>
        <div class="skel-line w-85"></div>
        <div class="skel-line w-70"></div>
      </div>
      <div class="skel-card is-user">
        <div class="skel-line w-25"></div>
        <div class="skel-line w-70"></div>
      </div>
    `;
    container.appendChild(skel);
    container.dataset.showingSkeleton = "1";
    updateRunStatus();
    updateScrollBottomButton();
    return;
  }
  const wasShowingSkeleton = container.dataset.showingSkeleton === "1" || Boolean(container.querySelector(".chat-skeleton"));
  if (wasShowingSkeleton) {
    delete container.dataset.showingSkeleton;
  }
  if (isFreshThread || wasShowingSkeleton) {
    container.classList.remove("chat-stage-reveal");
    void container.offsetWidth;
    container.classList.add("chat-stage-reveal");
  }
  if (!thread || (turns.length === 0 && pendingSubmission?.threadId!==thread.id)) {
    container.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "empty-hero";
    const providerName = providerShortLabel(state.selectedProvider);
    const ready = state.providers.some(p => p.id === state.selectedProvider && p.models?.length);
    const starters = [
      { label: "🔍 审查工作区改动", prompt: "请帮我审查当前工作区的最新代码改动，指出潜在风险与优化建议。" },
      { label: "⚡ 排查服务状态", prompt: "请检查当前工作区关联服务的运行状态与最近日志，汇总异常信息。" },
      { label: "🧠 制定重构方案", prompt: "请分析当前项目的核心模块结构，给出分步重构与性能优化方案。" },
      { label: "📝 生成变更摘要", prompt: "请根据最近的提交记录与文件改动，生成一份清晰的中文变更摘要。" },
    ];
    empty.innerHTML = `
      <div class="empty-hero-orb" aria-hidden="true"><img src="/zhimengyuan/favicon.svg" alt="" width="78" height="78" /></div>
      <h2 class="empty-hero-title">执梦园</h2>
      <p class="empty-hero-sub">${ready ? escHtml(providerName) + " · 已获取模型目录" : "本地工作区 · 发送消息前请连接模型服务"}</p>
      <div class="empty-hero-chips"></div>
      <div class="empty-hero-shortcuts">
        <span><kbd>⌘K</kbd>命令面板</span>
        <span><kbd>Alt+1/2/3</kbd>快切模型</span>
        <span><kbd>Ctrl+\\</kbd>收起侧栏</span>
        <span><kbd>/</kbd>聚焦输入</span>
      </div>
    `;
    const chipsWrap = empty.querySelector(".empty-hero-chips");
    for (const s of starters) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hero-starter-chip";
      btn.textContent = s.label;
      btn.addEventListener("click", () => {
        haptic(8);
        if (state.composerCollapsed) setComposerCollapsed(false, true);
        const input = $("composer-input");
        if (input) {
          input.value = t(s.prompt);
          autoResizeComposer();
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        }
      });
      chipsWrap.appendChild(btn);
    }
    container.appendChild(empty);
    updateRunStatus();
    updateScrollBottomButton();
    return;
  }

  const desiredNodes = [];
  if (thread?.hasMoreTurns && (thread.turnCount || 0) > turns.length) {
    const remaining = (thread.turnCount || 0) - turns.length;
    const loadMoreKey = `load-more:${thread.id}:${remaining}`;
    let loadMoreBtn = nodeCache.get(loadMoreKey);
    if (!loadMoreBtn) {
      loadMoreBtn = document.createElement("button");
      loadMoreBtn.type = "button";
      loadMoreBtn.className = "load-more-turns-btn";
      loadMoreBtn.style.cssText = "display:block;margin:8px auto 14px;padding:7px 16px;border-radius:999px;border:1px solid var(--border-subtle, rgba(255,255,255,0.12));background:var(--surface-2, rgba(255,255,255,0.05));color:var(--text-secondary, #9ca3af);font-size:12.5px;cursor:pointer;transition:background .15s,color .15s;";
      loadMoreBtn.textContent = `↑ 加载更早的历史消息（还有 ${remaining} 条）`;
      loadMoreBtn.addEventListener("click", () => {
        const first = threadTurns(activeThread())[0];
        if (first && state.activeThreadId === thread.id) showSource(thread.id, first.id);
        else showToast("原文已不存在");
      });
      nodeCache.set(loadMoreKey, loadMoreBtn);
    }
    desiredNodes.push(loadMoreBtn);
  }
  for (const turn of turns) {
    const cacheKey = JSON.stringify(turn);
    const cachedNode = nodeCache.get(cacheKey);
    if (cachedNode) {
      cachedNode.classList.remove("msg-enter");
      desiredNodes.push(cachedNode);
      continue;
    }
    const card = document.createElement("article");
    const enterKey = turn.id || `${turn.role}:${turn.createdAt || ""}`;
    const isNewTurn = !isFreshThread && !seenTurnIds.has(enterKey);
    seenTurnIds.add(enterKey);
    card.className = `msg-card ${turn.role}${turn.steered ? " steered-message" : ""}${isNewTurn ? " msg-enter" : ""}`;
    if (turn.id) card.dataset.turnId = turn.id;
    const roleName =
      turn.role === "user"
        ? "你"
        : turn.role === "system"
          ? "上下文自动交接"
          : `${providerShortLabel(turn.provider)} · ${turn.model || ""}`;
    const effort = turn.role === "assistant" && turn.effort ? effortShortLabel(turn.effort) : "";
    const requestedFast = turn.role === "assistant" && turn.serviceTier === "priority";
    const roleLabel = effort ? `${roleName} · ${effort}` : roleName;
    card.innerHTML = `
      <div class="msg-header">
        <span>${escHtml(roleName)}${effort ? ` · <span>${escHtml(effort)}</span>` : ""}${requestedFast ? " · <span>已请求快速</span>" : ""}${turn.steered ? ' <span class="steered-badge">⚡ 已实时引导注入</span>' : turn.executorQueued ? ` <span class="queued-badge">${followupLabel(turn.followupStatus)}</span>` : ""}</span>
      </div>
      <div class="msg-body" data-i18n-ignore></div>
      <div class="msg-footer">
        <button type="button" class="row-more mobile-only" aria-label="消息操作" aria-haspopup="dialog">⋯</button>
        <span class="msg-actions">
          <button type="button" class="msg-act-btn" data-msg-act="copy">复制</button>
          <button type="button" class="msg-act-btn" data-msg-act="quote">引用</button>
          ${turn.id && ["user", "assistant"].includes(turn.role) && turn.content?.trim()
            ? '<button type="button" class="msg-act-btn" data-msg-act="decision">固定决定</button>' : ""}
          ${turn.role === "user" ? '<button type="button" class="msg-act-btn" data-msg-act="edit" data-tooltip="填入输入框修改并重新发送">编辑</button><button type="button" class="msg-act-btn" data-msg-act="rewind" data-tooltip="撤回此条及之后回复并填入输入框重新编辑">撤回</button>' : '<button type="button" class="msg-act-btn" data-msg-act="regen" data-tooltip="使用当前所选模型重新生成此回复">↻ 重试</button>'}
        </span>
        <span class="msg-time">${formatDateTime(turn.createdAt)}</span>
      </div>
    `;
    const quoteRef = buildQuoteRefEl(turn.quotedTurn);
    if (quoteRef) {
      card.insertBefore(quoteRef, card.querySelector(".msg-body"));
    }
    if (turn.role === "user" && turn.execution) card.insertBefore(executionDetails(turn),card.querySelector(".msg-footer"));
    const bodyEl = card.querySelector(".msg-body");
    if (turn.role === "assistant") {
      bodyEl.classList.add("md");
      bodyEl.innerHTML = renderMarkdown(turn.content);
      if (turn.id && !turn.imported && /artifacts\/|sandbox:\/mnt\/data\//.test(turn.content)) {
        void showReplyFiles(thread.id, turn, bodyEl, turn === turns.at(-1));
      }
      bodyEl.querySelectorAll(".md-copy").forEach((btn) => btn.addEventListener("click", () => {
        copyText(btn.closest(".md-code").querySelector("code").textContent);
        const orig = btn.textContent;
        btn.textContent = "✓ 已复制";
        btn.classList.add("copied");
        setTimeout(() => { btn.textContent = orig; btn.classList.remove("copied"); }, 1400);
      }));
      // ChatGPT/Gemini style: auto-collapse tall code blocks with expand/collapse toggle
      bodyEl.querySelectorAll(".md-code").forEach((block) => {
        const codeEl = block.querySelector("code");
        const lines = (codeEl?.textContent || "").split("\n").length;
        if (lines > 12) {
          block.classList.add("is-collapsed");
          const toggleBtn = document.createElement("button");
          toggleBtn.type = "button";
          toggleBtn.className = "md-code-expand-btn";
          toggleBtn.textContent = `展开全部 (${lines} 行)`;
          toggleBtn.addEventListener("click", () => {
            const collapsed = block.classList.toggle("is-collapsed");
            toggleBtn.textContent = collapsed ? `展开全部 (${lines} 行)` : "收起代码";
          });
          block.appendChild(toggleBtn);
        }
      });
      // ChatGPT/Gemini style: tap image to open full-screen lightbox
      bodyEl.querySelectorAll("img").forEach((img) => {
        img.classList.add("lightbox-zoomable");
        img.addEventListener("click", () => openImageLightbox(img.src, img.alt));
      });
    } else {
      bodyEl.textContent = turn.content;
    }
    const turnKey = turn.id || `${turn.role}|${turn.createdAt}`;
    if (!seenTurnKeys.has(turnKey)) {
      seenTurnKeys.add(turnKey);
      if (!isFreshThread) { card.classList.add("msg-enter"); if (!followBottom) unseenCount++; }
    }
    card.querySelector(".row-more").addEventListener("click", (e) => {
      showRowActions(e.currentTarget, card.querySelectorAll("[data-msg-act]"));
    });
    card.querySelector('[data-msg-act="copy"]')?.addEventListener("click", (e) => {
      copyText(turn.content || "");
      const btn = e.currentTarget;
      const orig = btn.textContent;
      btn.textContent = "✓ 已复制";
      btn.classList.add("copied");
      setTimeout(() => { btn.textContent = orig; btn.classList.remove("copied"); }, 1400);
    });
    card.querySelector('[data-msg-act="quote"]')?.addEventListener("click", () => {
      setQuotedTurn(turn, roleLabel);
    });
    card.querySelector('[data-msg-act="decision"]')?.addEventListener("click", () => {
      if (state.activeThreadId !== thread.id) return;
      window.dispatchEvent(new CustomEvent("zmy-fix-decision", {
        detail: { threadId: thread.id, turnId: turn.id, content: turn.content },
      }));
    });
    card.querySelector('[data-msg-act="edit"]')?.addEventListener("click", () => {
      const input = $("composer-input");
      if (!input) return;
      input.value = turn.content || "";
      if (state.composerCollapsed) setComposerCollapsed(false, false);
      saveCurrentDraft();
      autoResizeComposer();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      showToast("已填入输入框，可修改后重新发送");
    });
    card.querySelector('[data-msg-act="regen"]')?.addEventListener("click", async () => {
      if (!thread?.id) return;
      const turnsList = threadTurns(thread);
      const myIdx = turnsList.findIndex((t) => t.id === turn.id);
      let userTurn = null;
      for (let k = myIdx - 1; k >= 0; k--) {
        if (turnsList[k].role === "user") { userTurn = turnsList[k]; break; }
      }
      if (!userTurn) { showToast("未找到对应的提问消息"); return; }
      try {
        const res = await api(`/api/threads/${encodeURIComponent(thread.id)}/rewind`, {
          method: "POST",
          body: JSON.stringify({ turnId: userTurn.id }),
        });
        if (res.thread) replaceThread(res.thread);
        renderThreads();
        renderMessages();
        const input = $("composer-input");
        if (input) {
          input.value = res.rewoundContent ?? userTurn.content ?? "";
          autoResizeComposer();
        }
        void submitMessage();
      } catch (err) {
        showToast(`重试失败: ${err.message}`);
      }
    });
    card.querySelector('[data-msg-act="rewind"]')?.addEventListener("click", async () => {
      if (!thread?.id) return;
      try {
        const res = await api(`/api/threads/${encodeURIComponent(thread.id)}/rewind`, {
          method: "POST",
          body: JSON.stringify({ turnId: turn.id }),
        });
        if (res.thread) replaceThread(res.thread);
        renderThreads();
        renderMessages();
        const input = $("composer-input");
        if (input) {
          input.value = res.rewoundContent ?? turn.content ?? "";
          if (state.composerCollapsed) setComposerCollapsed(false, false);
          saveCurrentDraft();
          autoResizeComposer();
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        }
        showToast("已撤回并填入输入框，可修改后重发");
      } catch (err) {
        showToast(`撤回失败: ${err.message}`);
      }
    });
    if (Array.isArray(turn.attachments) && turn.attachments.length > 0) {
      const attWrap = document.createElement("div");
      attWrap.className = "msg-attachments";
      for (const att of turn.attachments) {
        const a = document.createElement("a");
        a.className = "attachment-chip";
        a.href = att.url || "#";
        a.target = "_blank";
        a.rel = "noreferrer";
        a.textContent = `📎 ${att.name} (${formatBytes(att.size)})`;
        attWrap.appendChild(a);
      }
      card.appendChild(attWrap);
    }
    nodeCache.set(cacheKey, card);
    desiredNodes.push(card);
  }
  // v2.23: delivery result + three-way review live inline in the transcript (never over the composer).
  const deliveryCard = garden.renderDeliveryCard(thread);
  if (deliveryCard) desiredNodes.push(deliveryCard);
  const consultCard = garden.renderConsultCard(thread);
  if (consultCard) desiredNodes.push(consultCard);
  if(pendingSubmission?.threadId===thread.id) {
    const card=document.createElement('article');card.className='msg-card user pending-message';
    const title=document.createElement('div');title.className='msg-header';title.textContent=pendingSubmission.uncertain?'你 · 送达待确认':'你 · 正在发送…';
    const body=document.createElement('div');body.className='msg-body';body.textContent=pendingSubmission.content ?? "请求编号 " + pendingSubmission.requestId;
    const pendingQuoteRef=buildQuoteRefEl(pendingSubmission.quotedTurn);
    if(pendingQuoteRef) card.append(title,pendingQuoteRef,body);
    else card.append(title,body);
    desiredNodes.push(card);
  }
  const runPanel = renderRunProgress(thread);
  if (runPanel) desiredNodes.push(runPanel);
  if (Array.isArray(thread?.queuedTurns) && thread.queuedTurns.length > 0) {
    thread.queuedTurns.forEach((qItem, qIdx) => {
      const qCard = document.createElement("article");
      qCard.className = "msg-card user queued-message";
      const qHeader = document.createElement("div");
      qHeader.className = "msg-header";
      const label = qItem.steerUncertain ? (pendingSteers.get(thread.id) === qItem.id ? "引导中…" : "引导待核对") : `排队中 #${qIdx + 1}`;
      qHeader.innerHTML = `<span>你 · <span class="queued-badge">${label}</span></span>`;
      if (supportsLiveSteering(thread) && (!qItem.steerUncertain || pendingSteers.get(thread.id) === qItem.id)) {
        qHeader.append(queueAction(thread, qItem, qIdx, true));
      }
      const qBody = document.createElement("div");
      qBody.className = "msg-body";
      qBody.textContent = qItem.content || "";
      const qQuote = buildQuoteRefEl(qItem.quotedTurn);
      if (qQuote) qCard.append(qHeader, qQuote, qBody);
      else qCard.append(qHeader, qBody);
      desiredNodes.push(qCard);
    });
  }
  // Reconcile children in-place so existing message cards stay attached during
  // streaming updates — prevents mobile browsers from aborting touch/momentum
  // scroll and resetting scrollTop to 0.
  const retained = new Set(desiredNodes);
  for (const [key, node] of nodeCache) if (!retained.has(node)) nodeCache.delete(key);
  reconcileChildren(container, desiredNodes);
  renderQueuedTurns(thread);
  renderGoalStatus(thread);
  updateRunStatus();
  if (forceScrollBottom) {
    pendingScrollToBottomThreadId = null;
    scheduleScrollChatToBottom(thread.id);
  } else if (followBottom) {
    scrollChatToBottom(true, true);
  } else {
    restoreChatScrollAnchor(container, scrollAnchor);
  }
  updateScrollBottomButton();
  if (state.inChatSearch && state.inChatSearch.threadId === thread.id) {
    jumpToInChatSearchIndex(state.inChatSearch.index, { scroll: false, forceRebuild: true });
  }
}

const pendingSteers = new Map();

function followupLabel(status) {
  return ({inProgress: "追加执行中", completed: "追加已完成", failed: "追加失败",
    interrupted: "追加已中断", unknown: "追加结果待核对"})[status] || "执行器已排队";
}

function supportsLiveSteering(thread) {
  if (thread.liveRun?.stages && !thread.liveRun.turnId) return false;
  return (thread.liveRun?.provider || thread.activeProvider) === "codex";
}

function queueAction(thread, item, index, onCard = false) {
  const live = supportsLiveSteering(thread);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "composer-queue-btn steer";
  button.dataset.qAct = "steer";
  button.textContent = live ? (onCard ? "引导当前任务" : "引导") : (index ? "优先执行" : "下一条");
  button.dataset.tooltip = live ? "尝试实时引导，不支持时排到下一条" : "当前任务完成后优先执行";
  button.disabled = Boolean(thread.queueBlockReason && thread.queueBlockReason !== "等待上一条任务结束") || needsCheck(thread.liveRun) || pendingSteers.has(thread.id) || (!live && !index);
  if (pendingSteers.get(thread.id) === item.id) button.textContent = live ? "引导中…" : "调整中…";
  else if (item.steerUncertain) {
    button.disabled = true;
    button.textContent = "待核对";
    button.dataset.tooltip = "引导待核对，已暂停自动发送";
  }
  button.addEventListener("click", () => steerQueuedTurn(thread, item));
  return button;
}

function steerNotice(result) {
  if (result.steered) return "已实时引导";
  if (result.executorQueued) return "执行器已排队";
  if (result.prioritized) return "未实时引导，已排到下一条";
  if (result.alreadyStarted) return "这条消息已开始执行";
  if (result.pending) return "正在引导，请勿重复提交";
  if (result.uncertain) return "引导待核对，已暂停自动发送";
  return "引导结果未确认，请先核对对话";
}

async function steerQueuedTurn(thread, item) {
  if (pendingSteers.has(thread.id) || item.steerUncertain || needsCheck(thread.liveRun) || taskRequests.has(thread.id)) return;
  pendingSteers.set(thread.id, item.id);
  renderMessages();
  const path = "/api/threads/" + encodeURIComponent(thread.id);
  const target = thread.liveRun?.turnId;
  const query = target ? "?expectedTurnId=" + encodeURIComponent(target) : "";
  let result;
  try {
    // The executor can take 30s. Never repeat a POST after a lost response.
    result = await api(path + "/queue/" + encodeURIComponent(item.id) + "/steer" + query,
      { method: "POST", signal: AbortSignal.timeout(45000) });
  } catch (error) {
    result = { status: error.status };
  }
  if (!result.thread) {
    // A gateway can disconnect while the executor is still accepting the input.
    // Recheck only the receipt, never submit the same instruction twice.
    for (const delay of [0, 500, 1000, 2000, 4000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const snapshot = await api(path).catch(() => null);
      if (snapshot?.thread) result.thread = snapshot.thread;
      const current = state.threads.find(t => t.id === thread.id);
      const latest = current?.updatedAt > result.thread?.updatedAt ? current : result.thread || current;
      const receipt = latest?.turns?.find(t => t.queueId === item.id ||
        (item.clientRequestId && t.clientRequestId === item.clientRequestId && t.role === "user"));
      if (receipt) {
        result.steered = receipt.steered;
        result.executorQueued = receipt.executorQueued;
        result.alreadyStarted = true;
        break;
      }
      if (result.uncertain || [401, 404, 409].includes(result.status) || !snapshot ||
          !latest?.queuedTurns?.some(q => q.id === item.id && q.steerUncertain)) break;
    }
  }
  pendingSteers.delete(thread.id);
  const current = state.threads.find(t => t.id === thread.id);
  if (!current) return;
  if (result.thread && !(current.updatedAt > result.thread.updatedAt)) replaceThread(result.thread);
  if (state.activeThreadId !== thread.id) return;
  renderThreads();
  renderMessages();
  watchThread(!result.thread || result.pending);
  if (result.status === 401 && !result.alreadyStarted) showToast("请重新登录后核对引导状态");
  else if (result.status === 404 && !result.alreadyStarted) showToast("排队任务已变更");
  else if (result.status === 409 && !result.alreadyStarted) showToast("任务状态已变化，请核对队列");
  else showToast(result.prioritized && !supportsLiveSteering(thread) ? "已排到下一条" : steerNotice(result));
}

function renderQueuedTurns(thread) {
  const bar = $("composer-queue-bar");
  if (!bar) return;
  const queued = Array.isArray(thread?.queuedTurns) ? thread.queuedTurns : [];
  bar.replaceChildren();
  bar.classList.toggle("hidden", !queued.length);
  if (!queued.length) return;
  const header = document.createElement("div");
  header.className = "composer-queue-header";
  header.textContent = thread.queueBlockReason || (needsCheck(thread.liveRun) ? "后续任务暂缓" : queued.some(q => q.steerUncertain && pendingSteers.get(thread.id) !== q.id)
    ? "请核对引导记录，再编辑或删除待核对项"
    : !supportsLiveSteering(thread) ? "当前模型不支持实时引导，任务结束后按顺序执行"
    : `待执行队列 (${queued.length}) · 当前任务完成后将自动追加执行`);
  bar.appendChild(header);
  queued.forEach((item, idx) => {
    const row = document.createElement("div");
    row.className = "composer-queue-item";
    row.innerHTML = `
      <span class="composer-queue-index">${idx + 1}</span>
      <span class="composer-queue-text"></span>
      <span class="composer-queue-actions">
        <button type="button" class="composer-queue-btn" data-q-act="edit" data-tooltip="移回输入框修改">编辑</button>
        <button type="button" class="composer-queue-btn danger" data-q-act="remove" data-tooltip="删除排队任务" aria-label="删除排队任务">✕</button>
      </span>
    `;
    row.querySelector(".composer-queue-text").textContent = item.content || "";
    row.querySelector(".composer-queue-actions").prepend(queueAction(thread, item, idx));
    if (pendingSteers.has(thread.id)) {
      for (const button of row.querySelectorAll("button")) button.disabled = true;
    }
    row.querySelector('[data-q-act="edit"]').addEventListener("click", () => changeQueueItem(thread, item, "edit"));
    row.querySelector('[data-q-act="remove"]').addEventListener("click", async () => {
      const confirmed = await showConfirmDialog({
        title: "删除排队任务",
        message: "确定删除这条排队任务吗？可在「快速跳转」中恢复。",
        detail: (item.content || "").slice(0, 160),
        confirmText: "确认删除", cancelText: "取消", tone: "danger",
      });
      if (confirmed) await changeQueueItem(thread, item, "remove");
    });
    bar.appendChild(row);
  });
}

async function restoreQueueItem(thread, item) {
  const confirmed = await showConfirmDialog({
    title: "恢复排队任务",
    message: item.steerUncertain ? "引导结果待核对，恢复后仍暂停自动发送。" : "恢复到队列，核对完成且对话空闲后按顺序执行。",
    detail: item.content,
    confirmText: "确认恢复",
  });
  if (confirmed && activeThread()?.id === thread.id) await changeQueueItem(thread, item, "restore");
}

const pendingQueueChanges = new Set();
async function changeQueueItem(thread, item, action) {
  const path = `/api/threads/${encodeURIComponent(thread.id)}/queue/${encodeURIComponent(item.id)}`;
  if (pendingQueueChanges.has(path)) return;
  pendingQueueChanges.add(path);
  try {
    const result = action === "remove"
      ? await api(path, { method: "DELETE" })
      : await api(path + "/" + action, { method: "POST" });
    replaceThread(result.thread);
    renderThreads();
    renderMessages();
    if (action === "edit" && activeThread()?.id === thread.id) {
      const input = $("composer-input");
      const { provider, model, effort, serviceTier } = result.item;
      if (state.providers.some(p => p.id === provider && p.models.includes(model))) {
        state.selectedProvider = provider;
        state.selectedModel = model;
        state.selectedEffort = effort || null;
        state.selectedServiceTier = serviceTier ?? null;
        renderProviderControls();
      }
      input.value = result.item.content || "";
      saveCurrentDraft();
      autoResizeComposer();
      input.focus();
    } else if (action === "restore") {
      watchThread();
      showToast("已恢复排队任务");
    }
  } catch (err) {
    showToast(`操作失败: ${err.message}`);
  } finally {
    pendingQueueChanges.delete(path);
  }
}

const expandedSteps = new Map();
const expandedRunPanels = new Map();
let renderedRunPanel;

function setRunText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function renderRunProgress(thread) {
  const run = thread.liveRun;
  if (!run) {
    renderedRunPanel = null;
    return null;
  }
  const items = run.items || [];
  const busy = runIsBusy(run);
  const runKey = `${thread.id}:${run.turnId || run.clientRequestId || "run"}`;
  const openKey = run.status === "completed" ? `${runKey}:completed` : runKey;
  if (renderedRunPanel?.key !== runKey) {
    const panel = document.createElement("details");
    panel.className = "run-progress-details";
    panel.setAttribute("aria-label", "实际工作步骤");

    const summary = document.createElement("summary");
    summary.className = "run-progress-summary";
    summary.innerHTML = '<span class="cc-run-head"><span class="run-progress-triangle" aria-hidden="true">▶</span><span class="cc-dot"></span><span></span></span>';

    const hint = document.createElement("p");
    hint.className = "cc-step-hint";
    const timeline = document.createElement("div");
    timeline.className = "cc-steps-timeline";
    const view = { key: runKey, panel, summary, hint, timeline, steps: new Map() };
    panel.addEventListener("toggle", () => expandedRunPanels.set(view.openKey, panel.open));
    renderedRunPanel = view;
  }

  const { panel, summary, hint, timeline, steps } = renderedRunPanel;
  if (renderedRunPanel.openKey !== openKey) {
    renderedRunPanel.openKey = openKey;
    panel.open = expandedRunPanels.get(openKey) ?? (busy && !isMobileViewport());
  }
  const progress = runProgress(thread);
  const steeredCount = Array.isArray(run.steeredItems) ? run.steeredItems.length : 0;
  const elapsedSec = run.startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(run.startedAt)) / 1000)) : null;
  const elapsedText = progress.active && Number.isFinite(elapsedSec) ? ` · ${elapsedSec}s` : "";
  const [, dot, label] = summary.firstElementChild.children;
  dot.className = `cc-dot ${progress.active ? "running" : run.status === "completed" && !needsCheck(run) ? "done" : "failed"}`;
  setRunText(label, [
    progress.label,
    items.length ? ` · ${items.length} 步` : "",
    elapsedText,
    steeredCount ? ` · ⚡已合并 ${steeredCount} 条引导` : "",
  ].join(""));
  reconcileChildren(panel, [summary, items.length ? timeline : hint]);
  const start = progress.stageStartedAt ? " · " + formatTime(progress.stageStartedAt) + " 启动" : "";
  setRunText(hint, progress.hint + start);

  // Keep visible steps attached across polls so the browser can anchor the reader's scroll.
  const nextSteps = new Map();
  items.forEach((item, index) => {
    const key = item.id || `${item.type}:${index}`;
    const step = renderRunStep(item, steps.get(key), `${runKey}:${key}`, progress.active);
    step.element.dataset.stepKey = key;
    nextSteps.set(key, step);
  });
  reconcileChildren(timeline, [...nextSteps.values()].map(({ element }) => element));
  renderedRunPanel.steps = nextSteps;
  return panel;
}

const runStepNames = {
  commandExecution: "Bash", fileChange: "Edit", toolCall: "Tool",
  mcpToolCall: "MCP", webSearch: "Search", plan: "Plan",
};

function renderRunStep(item, previous, key, active) {
  if (item.type === "agentMessage") {
    const element = previous?.element.tagName === "P" ? previous.element : document.createElement("p");
    element.className = "run-commentary";
    setRunText(element, item.text ?? "");
    return { element };
  }

  const result = {completed:"已完成",failed:"失败",interrupted:"已中断",cancelled:"已中断",unknown:"结果待核对"}[item.status] || (!active && "结果待核对");
  const done = !!result;
  const openKey = done ? `${key}:done` : key;
  if (previous?.element.tagName !== "DETAILS") {
    const element = document.createElement("details");
    element.className = "run-step cc-step";

    const summary = document.createElement("summary");
    summary.className = "cc-step-summary";
    summary.innerHTML = '<span class="cc-dot"></span><span class="cc-tool-badge"></span><span class="cc-step-cmd"></span>';
    const output = document.createElement("pre");
    const exit = document.createElement("small");
    const view = { element, summary, output, exit, openKey: null };
    element.addEventListener("toggle", () => expandedSteps.set(view.openKey, element.open));
    previous = view;
  }
  if (previous.openKey !== openKey) {
    previous.openKey = openKey;
    previous.element.open = expandedSteps.get(openKey) ?? !done;
  }
  const [dot, badge, command] = previous.summary.children;
  dot.className = `cc-dot ${item.status === "completed" ? "done" : done ? "failed" : "running"}`;
  setRunText(badge, runStepNames[item.type] || item.type);
  setRunText(command, item.command ? item.command.slice(0, 160) : item.title || result || "执行中…");

  const text = [
    item.output,
    ...(item.changes || []).map((change) => `${change.kind} ${change.path}`),
    ...(item.steps || []).map((step) => `${step.status} ${step.step}`),
  ].filter(Boolean).join("\n");
  const children = [previous.summary];
  if (text) {
    setRunText(previous.output, text);
    children.push(previous.output);
  }
  if (item.exitCode != null) {
    setRunText(previous.exit, `exit ${item.exitCode}`);
    children.push(previous.exit);
  }
  reconcileChildren(previous.element, children);
  return previous;
}

function setQuotaCollapsed(collapsed) {
  collapsed = Boolean(collapsed);
  if (state.quotaCollapsed === collapsed) return;
  state.quotaCollapsed = collapsed;
  localStorage.setItem("zmy-quota-collapsed", String(collapsed));
  applyQuotaCollapsed();
}

function setArchivedSectionOpen(open) {
  open = Boolean(open);
  state.archivedSectionOpen = open;
  const section = document.querySelector(".thread-list > .archived-threads-section");
  if (section && section.open !== open) section.open = open;
}

function applyQuotaCollapsed() {
  const dock = $("quota-dock");
  const handle = $("quota-collapse-handle");
  if (dock) dock.dataset.collapsed = String(state.quotaCollapsed);
  if (handle) handle.setAttribute("aria-expanded", String(!state.quotaCollapsed));
}

function applyTheme() {
  const isLight = state.theme === "light";
  document.documentElement.dataset.theme = state.theme;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", isLight ? "#f3f4f9" : "#0b0f14");
  const btn = $("theme-toggle-btn");
  if (btn) {
    const label = isLight ? "切换暗色主题" : "切换亮色主题";
    btn.setAttribute("aria-pressed", String(isLight));
    btn.setAttribute("aria-label", label);
    btn.setAttribute("title", label);
  }
}

function renderBuildInfo() {
  const el = $("build-version-bar");
  if (!el || !state.buildInfo) return;
  el.textContent = [state.buildInfo.version, state.buildInfo.releasedAt].filter(Boolean).join(" · ");
}

function formatSubscriptionExpiry(dateStr, source) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) {
    return { text: "+到期日", title: "点击设置订阅到期时间", state: "unset" };
  }
  const [y, m, d] = String(dateStr).split("-").map(Number);
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetUtc = Date.UTC(y, m - 1, d);
  const diffDays = Math.round((targetUtc - todayUtc) / 86400000);
  const mm = String(m).padStart(2, "0");
  const dd = String(d).padStart(2, "0");
  const shortDate = y === now.getFullYear() ? `${mm}-${dd}` : `${String(y).slice(-2)}-${mm}-${dd}`;
  const srcLabel = source === "auto" ? "自动获取" : "手动设置";
  if (diffDays < 0) {
    return {
      text: `已到期 ${shortDate}`,
      title: `订阅已于 ${dateStr} 到期（${srcLabel}，点击修改）`,
      state: "expired",
    };
  }
  if (diffDays === 0) {
    return {
      text: `今日到期`,
      title: `订阅今日到期 ${dateStr}（${srcLabel}，点击修改）`,
      state: "soon",
    };
  }
  if (diffDays <= 3) {
    return {
      text: `到期 ${shortDate}`,
      title: `订阅到期 ${dateStr}（剩余 ${diffDays} 天，${srcLabel}，点击修改）`,
      state: "soon",
    };
  }
  return {
    text: `到期 ${shortDate}`,
    title: `订阅到期 ${dateStr}（剩余 ${diffDays} 天，${srcLabel}，点击修改）`,
    state: "ok",
  };
}

async function saveSubscriptionExpiry(provider, expiresAt) {
  try {
    const res = await api("/api/quotas/subscription-expiry", {
      method: "PATCH",
      body: JSON.stringify({ provider, expiresAt: expiresAt || null }),
    });
    if (res?.quotas) {
      state.quotas = res.quotas;
    } else if (state.quotas?.items) {
      const target = state.quotas.items.find((it) => it.provider === provider);
      if (target) {
        target.subscriptionExpiresAt = expiresAt || null;
        target.subscriptionExpirySource = expiresAt ? "manual" : null;
      }
    }
    renderQuotas();
  } catch (err) {
    showToast(`保存订阅到期时间失败：${err.message || err}`);
    renderQuotas();
  }
}

function quotaTime(iso) {
  const date = new Date(iso);
  return iso && Number.isFinite(date.getTime()) ? date.toTimeString().slice(0, 8) : "--:--:--";
}

function renderQuotas() {
  applyQuotaCollapsed();
  renderBuildInfo();
  const list = $("quota-list");
  list.replaceChildren();
  if (!state.quotas) return;
  $("quota-updated-at").textContent = quotaTime(state.quotas.updatedAt);

  for (const item of state.quotas.items) {
    const row = document.createElement("div");
    row.className = "quota-row";
    const displayLabel = item.label || providerShortLabel(item.provider);
    const rawWindow = String(item.windowLabel || "").trim();
    const winMatch = rawWindow.match(/^(\d+[hdw])\s*窗口(?:\s*·\s*)?(.*)$/i);
    const hasPrimaryReset = Boolean(item.resetIn && item.resetIn !== "—" && item.resetIn !== "滚动窗口");
    const pctText = item.usedPct === null
      ? "未知"
      : `${hasPrimaryReset ? `${item.resetIn} · ` : ""}剩 ${item.usedPct}%`;
    const subLeftParts = [];
    const restWindow = winMatch ? winMatch[2].trim() : rawWindow;
    if (restWindow) subLeftParts.push(restWindow);
    if (item.secondaryResetIn) subLeftParts.push(item.secondaryResetIn);
    const planText = item.plan && item.plan !== "实时" ? item.plan : "";
    const observedText = item.observedAt ? quotaTime(item.observedAt) : "";
    const subRightParts = [];
    if (observedText) subRightParts.push(observedText);
    if (planText) subRightParts.push(planText);
    const titleParts = [];
    if (observedText) titleParts.push(`采样时间 ${observedText}`);
    if (item.error) titleParts.push(`采样异常：${String(item.error).slice(0, 120)}`);
    const subRightTitle = titleParts.length ? ` data-tooltip="${escHtml(titleParts.join(' · '))}"` : "";
    const secRemainMatch = rawWindow.match(/周剩\s*(\d+)%/);
    const secRemainVal = secRemainMatch ? Number(secRemainMatch[1]) : null;
    const isLowQuota = (typeof item.usedPct === "number" && item.usedPct <= 15) || (secRemainVal !== null && secRemainVal <= 15);
    if (item.status === "stale") row.classList.add("is-stale");
    if (isLowQuota) row.classList.add("is-low-quota");
    const safeProvider = String(item.provider || "").replace(/[^a-z0-9_-]/gi, "");
    const safeManageUrl = /^https?:\/\//i.test(String(item.manageUrl || "")) ? escHtml(item.manageUrl) : "";
    const pctWidth = Number.isFinite(Number(item.usedPct)) ? Math.max(0, Math.min(100, Number(item.usedPct))) : 0;
    const expiryInfo = formatSubscriptionExpiry(item.subscriptionExpiresAt, item.subscriptionExpirySource);
    const expiryBtnClass = `quota-expiry-btn is-${expiryInfo.state}`;
    row.dataset.provider = safeProvider;
    row.innerHTML = `
      <div class="quota-row-top">
        <span class="quota-provider-name">
          <button type="button" class="quota-logo-btn" data-provider="${safeProvider}" data-tooltip="点击刷新 ${escHtml(displayLabel)} 额度" aria-label="刷新 ${escHtml(displayLabel)} 额度">
            ${vendorBadge3dSvg(safeProvider)}
          </button>
          <span>${escHtml(displayLabel)}</span>
        </span>
        <span class="quota-row-right">
          <span class="quota-pct">${escHtml(pctText)}</span>
        </span>
      </div>
      <div class="quota-bar-track">
        <div class="quota-bar-fill ${safeProvider}" style="width:${pctWidth}%"></div>
      </div>
      <div class="quota-row-sub">
        <span class="quota-sub-left">${escHtml(subLeftParts.join(" · "))}</span>
        <button type="button" class="${expiryBtnClass}" data-provider="${safeProvider}" data-tooltip="${escHtml(expiryInfo.title)}" aria-label="${escHtml(displayLabel)} 订阅到期时间">${escHtml(expiryInfo.text)}</button>
        ${
          safeManageUrl
            ? `<a class="quota-link" href="${safeManageUrl}" target="_blank" rel="noreferrer">管理</a>`
            : `<span class="quota-sub-right"${subRightTitle}>${escHtml(subRightParts.join(" · "))}</span>`
        }
      </div>
    `;
    row.querySelector(".quota-logo-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      void refreshQuotas(item.provider, e.currentTarget);
    });
    row.querySelector(".quota-expiry-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const btnEl = e.currentTarget;
      const editor = document.createElement("span");
      editor.className = "quota-expiry-editor";
      const input = document.createElement("input");
      input.type = "date";
      input.className = "quota-expiry-input";
      input.value = item.subscriptionExpiresAt || "";
      input.setAttribute("aria-label", `${displayLabel} 订阅到期日期`);
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "quota-expiry-clear";
      clearBtn.dataset.tooltip = "清除订阅到期时间";
      clearBtn.textContent = "×";
      editor.append(input, clearBtn);
      btnEl.replaceWith(editor);
      let settled = false;
      const finish = (val, shouldSave) => {
        if (settled) return;
        settled = true;
        if (shouldSave) {
          void saveSubscriptionExpiry(item.provider, val);
        } else {
          renderQuotas();
        }
      };
      input.addEventListener("change", () => finish(input.value, true));
      input.addEventListener("keydown", (ke) => {
        if (ke.key === "Escape") {
          ke.preventDefault();
          finish(null, false);
        } else if (ke.key === "Enter") {
          ke.preventDefault();
          finish(input.value, true);
        }
      });
      clearBtn.addEventListener("mousedown", (me) => me.preventDefault());
      clearBtn.addEventListener("click", (ce) => {
        ce.stopPropagation();
        finish(null, true);
      });
      input.addEventListener("blur", () => {
        setTimeout(() => {
          if (!editor.contains(document.activeElement)) finish(null, false);
        }, 120);
      });
      input.focus();
      if (typeof input.showPicker === "function") {
        try { input.showPicker(); } catch {}
      }
    });
    list.appendChild(row);
  }
}

async function refreshQuotas(providerId = null, itemBtn = null, { silent = false } = {}) {
  const btn = $("quota-refresh-btn");
  const updatedEl = $("quota-updated-at");
  const listEl = $("quota-list");
  const allLogoBtns = Array.from(document.querySelectorAll("#quota-list .quota-logo-btn"));
  const targetLogoBtn = itemBtn || (providerId ? allLogoBtns.find((b) => b.dataset.provider === providerId) : null);

  if (btn) {
    btn.disabled = true;
    btn.classList.add("spinning");
  }
  if (updatedEl) {
    updatedEl.textContent = "刷新中…";
    updatedEl.classList.add("refreshing");
  }
  const allRows = Array.from(document.querySelectorAll("#quota-list .quota-row"));
  const targetRow = providerId ? allRows.find((r) => r.dataset.provider === providerId) : null;
  if (providerId) {
    if (targetLogoBtn) {
      targetLogoBtn.disabled = true;
      targetLogoBtn.classList.add("is-refreshing-single");
    }
    targetRow?.classList.add("is-refreshing");
  } else {
    listEl?.classList.add("is-refreshing");
    allRows.forEach((r) => r.classList.add("is-refreshing"));
    allLogoBtns.forEach((logoBtn, idx) => {
      logoBtn.disabled = true;
      logoBtn.style.setProperty("--logo-stagger", `${idx * 90}ms`);
      logoBtn.classList.add("is-refreshing-all");
    });
  }
  try {
    const qs = providerId ? `?refresh=1&provider=${encodeURIComponent(providerId)}` : "?refresh=1";
    state.quotas = await api(`/api/quotas${qs}`);
    renderQuotas();
    const refreshedRows = providerId
      ? document.querySelectorAll(`#quota-list .quota-row[data-provider="${CSS.escape(providerId)}"]`)
      : document.querySelectorAll("#quota-list .quota-row");
    refreshedRows.forEach((r, idx) => {
      r.classList.remove("just-refreshed");
      void r.offsetWidth;
      r.classList.add("just-refreshed");
      const logoBtn = r.querySelector(".quota-logo-btn");
      if (logoBtn) {
        logoBtn.style.setProperty("--logo-stagger", providerId ? "0ms" : `${idx * 70}ms`);
        logoBtn.classList.remove("just-refreshed-single", "just-refreshed-all");
        void logoBtn.offsetWidth;
        logoBtn.classList.add(providerId ? "just-refreshed-single" : "just-refreshed-all");
      }
    });
    const summary = (state.quotas?.items || [])
      .filter((x) => !providerId || x.provider === providerId)
      .map((x) => `${x.label || providerShortLabel(x.provider)} 剩余 ${x.usedPct === null ? "未知" : x.usedPct + "%"}`)
      .join(" · ");
    if (!silent) showToast(`已刷新：${summary || "完成"}`);
  } catch (err) {
    if (!silent) showToast(`刷新失败: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("spinning");
    }
    updatedEl?.classList.remove("refreshing");
    listEl?.classList.remove("is-refreshing");
    allRows.forEach((r) => r.classList.remove("is-refreshing"));
    if (targetLogoBtn) {
      targetLogoBtn.disabled = false;
      targetLogoBtn.classList.remove("is-refreshing-single");
    }
    allLogoBtns.forEach((logoBtn) => {
      logoBtn.disabled = false;
      logoBtn.classList.remove("is-refreshing-all");
    });
  }
}

function switchProvider(providerId) {
  state.selectedProvider = providerId;
  const p = state.providers.find((x) => x.id === providerId);
  if (p) state.selectedModel = p.defaultModel;
  state.selectedServiceTier = null;
  state.selectedEffort = null;
  renderProviderControls();
}

async function releaseEmptyThreadIfIdle(prevThreadId) {
  if (!prevThreadId) return;
  const prev = state.threads.find((t) => t.id === prevThreadId);
  if (!prev || prev.turnsLoaded === false || threadTurnCount(prev) > 0 || prev.queuedTurns?.length || prev.deletedQueuedTurns?.length) return;
  if (prev.liveRun && !["completed", "failed", "interrupted"].includes(prev.liveRun.status)) return;
  state.threads = state.threads.filter((t) => t.id !== prevThreadId);
  renderThreads();
  try {
    await api(`/api/threads/${prevThreadId}`, { method: "DELETE" });
  } catch {
    // Best-effort cleanup for empty draft threads.
  }
}

const draftsByThread = new Map();
const attachmentsByThread = new Map();
function currentAttachments() {
  return attachmentsByThread.get(currentDraftKey()) || [];
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}
let activeUploadState = null;

function cancelActiveUpload() {
  if (!activeUploadState) return;
  activeUploadState.controller.abort();
}

function renderComposerAttachments() {
  const box = $("composer-attachments");
  if (!box) return;
  const key = currentDraftKey();
  const list = currentAttachments();
  const uploadingHere = activeUploadState && activeUploadState.key === key ? activeUploadState : null;
  box.replaceChildren();
  box.classList.toggle("hidden", list.length === 0 && !uploadingHere);
  for (const att of list) {
    const chip = document.createElement("span");
    chip.className = "attachment-chip";
    chip.innerHTML = `<span class="attachment-chip-name"></span><span class="attachment-chip-size">${formatBytes(att.size)}</span><button type="button" class="attachment-remove" aria-label="移除附件">✕</button>`;
    chip.querySelector(".attachment-chip-name").textContent = `📎 ${att.name}`;
    chip.querySelector(".attachment-remove").addEventListener("click", () => {
      const next = currentAttachments().filter((x) => x.id !== att.id);
      attachmentsByThread.set(currentDraftKey(), next);
      renderComposerAttachments();
    });
    box.appendChild(chip);
  }
  if (uploadingHere) {
    const chip = document.createElement("span");
    chip.className = "attachment-chip is-uploading";
    chip.innerHTML = `<span class="attachment-chip-name"></span><span class="attachment-chip-size" data-upload-pct>${uploadingHere.prefix}${uploadingHere.progress}%</span><button type="button" class="attachment-remove" aria-label="取消上传">取消 ✕</button>`;
    chip.querySelector(".attachment-chip-name").textContent = `⏳ ${uploadingHere.fileName}`;
    chip.querySelector(".attachment-remove").addEventListener("click", () => cancelActiveUpload());
    box.appendChild(chip);
  }
}
function uploadSingleFile(file, onProgress, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("已取消上传");
      err.name = "AbortError";
      reject(err);
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbortSignal = () => xhr.abort();
    const cleanup = () => {
      if (signal) signal.removeEventListener("abort", onAbortSignal);
    };
    if (signal) signal.addEventListener("abort", onAbortSignal, { once: true });
    xhr.open("POST", appBase + "/api/uploads");
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name || "upload.bin"));
    xhr.timeout = 300000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && typeof onProgress === "function") {
        onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
      }
    };
    xhr.onload = () => {
      cleanup();
      let data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else if (xhr.status === 408) {
        reject(new Error("上传超时（HTTP 408），请检查网络或代理链路"));
      } else {
        reject(new Error(data.error || `HTTP ${xhr.status}`));
      }
    };
    xhr.onabort = () => {
      cleanup();
      const err = new Error("已取消上传");
      err.name = "AbortError";
      reject(err);
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error("网络连接中断，请检查网络或代理"));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(new Error("上传超时，请检查网络或代理链路"));
    };
    xhr.send(file);
  });
}
async function uploadFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (activeUploadState) {
    showToast("当前已有附件正在上传，请先等待或取消");
    return;
  }
  const btn = $("upload-file-btn");
  const origText = "📎";
  const origTitle = "上传文件或图片（支持多选/粘贴/拖拽）";
  const controller = new AbortController();
  const key = currentDraftKey();
  const list = [...(attachmentsByThread.get(key) || [])];
  let added = 0;
  try {
    for (let i = 0; i < files.length; i++) {
      if (controller.signal.aborted) {
        const err = new Error("已取消上传");
        err.name = "AbortError";
        throw err;
      }
      const file = files[i];
      if (file.size > 20 * 1024 * 1024) {
        showToast(`${file.name} 超过 20MB 限制`);
        continue;
      }
      const prefix = files.length > 1 ? `(${i + 1}/${files.length}) ` : "";
      activeUploadState = { controller, key, fileName: file.name || "upload.bin", prefix, progress: 0 };
      if (btn) {
        btn.textContent = `取消 ${prefix}0%`;
        delete btn.dataset.tooltip;
      }
      renderComposerAttachments();
      showToast(`正在上传 ${prefix}${file.name}…`);
      const meta = await uploadSingleFile(file, (pct) => {
        if (activeUploadState) activeUploadState.progress = pct;
        if (btn) btn.textContent = `取消 ${prefix}${pct}%`;
        const pctEl = $("composer-attachments")?.querySelector("[data-upload-pct]");
        if (pctEl) pctEl.textContent = `${prefix}${pct}%`;
      }, controller.signal);
      list.push(meta);
      attachmentsByThread.set(key, [...list]);
      added++;
      renderComposerAttachments();
    }
    if (added > 0) showToast(`已添加 ${added} 个附件`);
  } catch (err) {
    if (err?.name === "AbortError") {
      showToast(added > 0 ? `已取消剩余上传（已保留 ${added} 个附件）` : "已取消上传");
    } else {
      showToast(`上传失败: ${err.message}`);
    }
  } finally {
    activeUploadState = null;
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
      btn.dataset.tooltip = origTitle;
    }
    renderComposerAttachments();
  }
}
function currentDraftKey() {
  return state.activeThreadId || "__draft__";
}
function saveCurrentDraft() {
  composerRevision++;
  const el = $("composer-input");
  if (!el) return;
  draftsByThread.set(currentDraftKey(), el.value);
}
function restoreCurrentDraft() {
  hideSuggestBanner();
  const el = $("composer-input");
  if (!el) return;
  el.value = draftsByThread.get(currentDraftKey()) || "";
  autoResizeComposer();
  renderComposerAttachments();
}

const threadDetailInFlight = new Map();
// Keep a full streaming update only while an older detail read can still race it.
const duringDetail = new Map();
let bootUpdates = null;
const ACTIVE_THREAD_CACHE_KEY = "zmy-active-thread-v1";

function writeActiveThreadCache(thread) {
  if (!thread || !thread.id || !Array.isArray(thread.turns) || !thread.turns.length) return;
  try {
    const recentTurns = thread.turns.slice(-12).map((t) => ({
      ...t,
      content: typeof t.content === "string" && t.content.length > 6000 ? t.content.slice(0, 6000) : t.content,
    }));
    localStorage.setItem(ACTIVE_THREAD_CACHE_KEY, JSON.stringify({
      id: thread.id,
      updatedAt: thread.updatedAt || null,
      turns: recentTurns,
      cachedAt: Date.now(),
    }));
  } catch {
    // Ignore storage quota errors
  }
}

function readActiveThreadCache(threadId) {
  if (!threadId) return null;
  try {
    const raw = localStorage.getItem(ACTIVE_THREAD_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.id === threadId && Array.isArray(parsed.turns) && parsed.turns.length) {
      return parsed.turns;
    }
  } catch {
    // Ignore parse errors
  }
  return null;
}

async function loadThreadDetail(threadId) {
  if (!threadId) return null;
  const flightKey = threadId;
  if (threadDetailInFlight.has(flightKey)) return threadDetailInFlight.get(flightKey);
  const url = "/api/threads/" + encodeURIComponent(threadId) + "?tail=30";
  const task = api(url)
    .then((data) => {
      const streamed = duringDetail.get(flightKey);
      const fullThread = streamed && !(Date.parse(data?.thread?.updatedAt) > Date.parse(streamed.updatedAt))
        ? streamed : data?.thread;
      if (!fullThread || !fullThread.id) return null;
      const current = state.threads.find(t => t.id === threadId);
      if (olderSnapshot(fullThread, current)) return current;
      fullThread.turnsLoaded = true;
      replaceThread(fullThread);
      if (state.activeThreadId === fullThread.id) {
        writeActiveThreadCache(fullThread);
      }
      renderThreads();
      if (state.activeThreadId === fullThread.id) {
        if (!userScrolledChat) {
          pendingScrollToBottomThreadId = fullThread.id;
        }
        renderProviderControls();
        renderMessages();
        updateRunStatus();
      }
      return fullThread;
    })
    .catch((err) => {
      if (state.activeThreadId === threadId) {
        showToast(`加载对话失败: ${err.message}`);
      }
      return null;
    })
    .finally(() => {
      threadDetailInFlight.delete(flightKey);
      duringDetail.delete(flightKey);
    });
  threadDetailInFlight.set(flightKey, task);
  return task;
}

function scheduleRecentThreadPrefetch() {
  const candidates = state.threads
    .filter((t) => !t.archived && t.id !== state.activeThreadId && t.turnsLoaded === false)
    .slice(0, 5)
    .map((t) => t.id);
  if (!candidates.length) return;
  let idx = 0;
  const next = () => {
    if (idx >= candidates.length || document.hidden) return;
    const id = candidates[idx++];
    const cur = state.threads.find((t) => t.id === id);
    if (!cur || cur.turnsLoaded !== false) {
      next();
      return;
    }
    void loadThreadDetail(id).finally(() => {
      if (idx >= candidates.length) return;
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(next, { timeout: 2500 });
      } else {
        window.setTimeout(next, 250);
      }
    });
  };
  window.setTimeout(() => {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(next, { timeout: 2500 });
    } else {
      next();
    }
  }, 600);
}

// Mobile selections stay in this page. Only desktop links follow sidebar selections.
let composerRevision = 0;
function activateThread(threadId, syncDesktop = false) {
  composerRevision++;
  state.activeThreadId = threadId;
  if (!syncDesktop || isMobileViewport()) return;
  const url = new URL(window.location.href);
  if (threadId) url.searchParams.set("thread", threadId);
  else url.searchParams.delete("thread");
  window.history.replaceState(window.history.state, "", url);
}

function selectThread(threadId, opts = {}) {
  const jumpSearch = opts?.jumpSearch || null;
  saveCurrentDraft();
  if (threadId !== state.activeThreadId) clearQuotedTurn();
  const prevId = state.activeThreadId;
  if (prevId && prevId !== threadId) {
    void releaseEmptyThreadIfIdle(prevId);
  }
  activateThread(threadId, true);
  restoreCurrentDraft();
  const t = activeThread();
  if (t) {
    state.selectedProvider = t.activeProvider;
    state.selectedModel = t.activeModel;
    state.selectedEffort = t.activeEffort || null;
    state.selectedServiceTier = t.activeServiceTier ?? null;
  }
  if (jumpSearch && Array.isArray(jumpSearch.turnIds) && jumpSearch.turnIds.length) {
    state.inChatSearch = {
      threadId,
      query: jumpSearch.query,
      turnIds: jumpSearch.turnIds,
      index: jumpSearch.index ?? jumpSearch.turnIds.length - 1,
    };
  } else {
    state.inChatSearch = null;
  }
  renderThreads();
  renderProviderControls();
  if (state.inChatSearch) {
    userScrolledChat = true;
    pendingScrollToBottomThreadId = null;
  } else {
    userScrolledChat = false;
    pendingScrollToBottomThreadId = threadId;
  }
  renderMessages();
  if (state.inChatSearch) {
    clearInChatSearchHighlights();
    if (!jumpToInChatSearchIndex(state.inChatSearch.index)) {
      const {query,turnIds} = state.inChatSearch;
      clearInChatSearch();
      showSource(threadId,turnIds.at(-1),{ids:turnIds,query});
    }
  } else {
    clearInChatSearchHighlights();
    updateInChatSearchBar();
    if (t && t.turnsLoaded === false) {
      void loadThreadDetail(threadId);
    }
  }
  watchThread();
  if (isMobileViewport()) {
    setDrawerOpen(false);
  }
}

function startNewDraftThread() {
  saveCurrentDraft();
  const prevId = state.activeThreadId;
  if (prevId) {
    void releaseEmptyThreadIfIdle(prevId);
  }
  activateThread(null);
  state.selectedServiceTier = null;
  restoreCurrentDraft();
  watchThread();
  renderThreads();
  renderProviderControls();
  renderMessages();
  if (isMobileViewport()) {
    setDrawerOpen(false);
  }
  if (state.composerCollapsed) {
    setComposerCollapsed(false, true);
  } else {
    $("composer-input")?.focus();
  }
}

async function createThread({ activate = true } = {}) {
  const ws = activeWorkspace();
  const thread = await api("/api/threads", {
    method: "POST",
    body: JSON.stringify({
      workspaceId: ws?.id,
      provider: state.selectedProvider,
      model: state.selectedModel,
      serviceTier: state.selectedServiceTier,
      ...(state.selectedEffort ? { effort: state.selectedEffort } : {}),
    }),
  });
  state.threads.unshift(thread);
  if (activate) activateThread(thread.id);
  return thread;
}

let submitting=false;
const receipts = createReceipts("zmy-receipts-v1:" + appBase);
function reconcileReceipt(thread) {
  const pending = receipts.get(thread.id);
  if (!pending) return false;
  const outcome = receiptState(thread, pending.requestId);
  if (outcome === "unknown") return false;
  receipts.finish(pending);
  const active = thread.id === state.activeThreadId;
  if (outcome === "deleted") {
    if (active) showToast("排队任务已删除，可从快速跳转恢复");
    return true;
  }
  if (pending.attachments) {
    const input = $("composer-input");
    const draft = active ? input.value : draftsByThread.get(thread.id);
    const files = attachmentsByThread.get(thread.id) || [];
    if (draftUnchanged(pending, draft, files)) {
      draftsByThread.delete(thread.id);
      attachmentsByThread.delete(thread.id);
      if (active) {
        input.value = "";
        hideSuggestBanner();
        renderComposerAttachments();
        autoResizeComposer();
      }
    }
  }
  if (active && pending.uncertain) showToast(outcome === "queued" ? "已核对，任务已排队" : "已核对，消息已送达");
  return true;
}
let pollTimer;
let pollGeneration=0;
const taskRequests = new Set();
const runIsBusy=run=>run && !['completed','failed','interrupted'].includes(run.status);
function olderSnapshot(incoming, current) {
  return Date.parse(current?.updatedAt) > Date.parse(incoming?.updatedAt);
}
function replaceThread(thread) {
  const i=state.threads.findIndex(t=>t.id===thread.id);
  const resolved = reconcileReceipt(thread);
  if (olderSnapshot(thread, state.threads[i])) return resolved;
  bootUpdates?.add(thread.id);
  if (Array.isArray(thread.turns) && threadDetailInFlight.has(thread.id)) duringDetail.set(thread.id, thread);
  if (Array.isArray(thread.turns) && thread.turns.length > 30) {
    thread = { ...thread, turnCount: thread.turns.length, turns: thread.turns.slice(-30), hasMoreTurns: true };
  }
  if(i>=0)state.threads[i]=thread;
  else state.threads.unshift(thread);
  return resolved;
}
function formatRunError(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/aborted due to timeout/i.test(s)) return '执行器启动超时，请稍后重试或切换模型';
  if (/Authentication required/i.test(s)) return '执行器鉴权失效，请检查登录状态或重新认证';
  if (/unfinished or unknown task|Execution outcome unknown/i.test(s)) return '请先核对上次任务结果，避免重复执行';
  if (/Unsupported native AGY configuration|Native AGY configuration value unavailable/i.test(s)) return '当前模型配置暂不可用，请切换模型或思考强度后重试';
  return s.slice(0, 250);
}
// One persistent, accessible row per silent task, including other conversations.
const reportRows = new Map();
const reportPanel = document.createElement('div');
reportPanel.id = 'task-reports';
reportPanel.setAttribute('role','status');
reportPanel.setAttribute('aria-live','polite');
reportPanel.style.cssText = 'flex:none;max-height:25vh;overflow:auto;overflow-wrap:anywhere';
function renderTaskReport(report) {
  const {id,clear,title,text,at} = report;
  if (clear) {
    reportRows.get(id)?.remove();
    reportRows.delete(id);
    return;
  }
  if (!reportPanel.isConnected) document.querySelector('.chat-stage')?.before(reportPanel);
  let row = reportRows.get(id);
  if (!row) {
    row = document.createElement('button');
    row.type = 'button';
    row.className = 'run-status';
    row.style.cssText = 'display:block;width:100%;min-height:44px;text-align:left;cursor:pointer;background:var(--bg-hover,rgba(100,150,200,.12));color:inherit;border:0;white-space:normal';
    row.addEventListener('click', () => { if (state.threads.some(t=>t.id===id)) selectThread(id); });
    reportRows.set(id,row);
    reportPanel.prepend(row);
  }
  const time = new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  row.textContent = time+' · '+title+' · '+text;
  const active = activeThread();
  if (active?.id === id && active.liveRun && renderedRunPanel?.panel.isConnected) renderRunProgress(active);
}
function updateRunStatus() {
  const pendingSubmission = receipts.get(state.activeThreadId);
  const thread=activeThread(),run=thread?.liveRun;
  const status=$('run-status');
  let text=submitting?'正在准备发送，尚未确认送达…':'';
  if(pendingSubmission && pendingSubmission.threadId===thread?.id)text=pendingSubmission.uncertain?'正在核对消息和排队任务，请勿重复发送':'正在发送，尚未确认送达…';
  else if(run) {
    text=runProgress(thread).detail;
    if(run.error)text+=' · '+formatRunError(run.error);
    if(thread?.id && ['starting','running','completed','failed','interrupted','unknown'].includes(run.status)) text+=' · 对话 '+thread.id;
    if(run.turnId && (text || ['starting','running','completed'].includes(run.status)))text+=' · 任务 '+run.turnId.slice(-12);
    text=text.replace(/^ · /,'');
  }
  const notice = taskNotice(thread, formatDateTime);
  if (notice && !pendingSubmission) {
    text = thread.queueBlockReason === "等待上一条任务结束" && !needsCheck(run) && text
      ? [text,notice].join(" · ") : notice;
  }
  const expected = !notice && !submitting && !pendingSubmission && recoveryKey(thread);
  const canRecover = Boolean(expected);
  const canUnlockPending=Boolean(pendingSubmission?.uncertain && pendingSubmission.threadId===thread?.id);
  const refillText = canRecover && recoveryText(thread);
  const canRefill = Boolean(refillText);
  const nextKey=`${notice ? actionKey(thread) : ""}|${text}|${expected}|${canRefill}|${canUnlockPending}|${pendingSubmission?.requestId || ""}`;
  if(status.dataset.renderKey!==nextKey){
    status.dataset.renderKey=nextKey;
    status.replaceChildren();
    if(text){
      const span=document.createElement('span');
      span.textContent=text;
      status.appendChild(span);
    }
    if(notice && !pendingSubmission) addTaskActions(status, thread, requestTaskAction);
    if(canUnlockPending){
      const unlockBtn=document.createElement('button');
      unlockBtn.type='button';
      unlockBtn.className='run-recover-btn';
      unlockBtn.textContent='立即核对';
      unlockBtn.addEventListener('click',()=>watchThread(true));
      const abandon = document.createElement('button');
      abandon.type='button';
      abandon.className='run-recover-btn';
      abandon.textContent='放弃核对';
      abandon.addEventListener('click', async () => {
        const confirmed = await showConfirmDialog({
          title: "放弃核对这条消息？",
          message: "原任务可能已送达。放弃核对不会取消任务，再次发送可能重复执行。",
          detail: pendingSubmission.requestId, confirmText: "放弃核对", cancelText: "继续核对", tone: "danger",
        });
        if (!confirmed || !receipts.finish(pendingSubmission)) return;
        renderMessages();
        updateRunStatus();
      });
      status.appendChild(abandon);
      status.appendChild(unlockBtn);
    }
    if(canRecover){
      const btn=document.createElement('button');
      btn.type='button';
      btn.className='run-recover-btn';
      btn.textContent='解锁并继续';
      btn.dataset.tooltip='重置卡住的执行会话句柄，恢复继续对话';
      btn.addEventListener('click',()=>void recoverFailedThread(thread.id, expected));
      status.appendChild(btn);
    }
    if(canRefill){
      const retryBtn=document.createElement('button');
      retryBtn.type='button';
      retryBtn.className='run-recover-btn';
      retryBtn.textContent='解锁并回填';
      retryBtn.dataset.tooltip='解锁会话并将上一条消息回填到输入框';
      retryBtn.addEventListener('click',()=>void recoverFailedThread(thread.id, expected, refillText));
      status.appendChild(retryBtn);
    }
  }
  status.dataset.status=needsCheck(run)?'unknown':run?.status||'idle';
  status.hidden=!text;
  const sendBtn=$('send-btn');
  const busy=Boolean(runIsBusy(run) && !needsCheck(run));
  const paused = Boolean(notice && !busy);
  const hasInput=Boolean(($('composer-input')?.value||'').trim()||currentAttachments().length);
  const locked=submitting||Boolean(pendingSubmission && pendingSubmission.threadId===thread?.id);
  const needsModel = hasInput && state.composerMode === "normal" && !selectedModelReady();
  const waiting = taskRequests.has(thread?.id);
  status.querySelectorAll("[data-recover]").forEach(btn => { btn.disabled = waiting; });
  sendBtn.disabled=locked || needsModel || waiting || Boolean(paused && !hasInput);
  if(submitting){
    sendBtn.textContent='发送中…';
    sendBtn.dataset.mode='sending';
  }else if(needsModel){
    sendBtn.textContent="等待模型目录…";
    sendBtn.dataset.mode="send";
  }else if (paused) {
    sendBtn.textContent=hasInput?'加入队列 ↵':'待核对';
    sendBtn.dataset.mode=hasInput?'queue':'waiting';
  }else if(busy && !hasInput){
    sendBtn.textContent='停止任务 ■';
    sendBtn.dataset.mode='stop';
  }else if(busy && hasInput){
    sendBtn.textContent='追加任务 ↵';
    sendBtn.dataset.mode='queue';
  }else{
    sendBtn.textContent='发送 ↵';
    sendBtn.dataset.mode='send';
  }
}
async function recoverFailedThread(threadId, expectedRun, refillText = "") {
  const draft = () => {
    const input = $("composer-input");
    return { threadId: state.activeThreadId, revision: composerRevision, input,
      empty: input?.value === "" && !currentAttachments().length && !state.quotedTurn };
  };
  const before = draft();
  const blocked = () => submitting || receipts.get(threadId) || state.activeThreadId !== threadId;
  if (blocked() || recoveryKey(activeThread()) !== expectedRun) return;
  try {
    const res = await api(`/api/threads/${encodeURIComponent(threadId)}/resume`, {
      method: "POST", body: JSON.stringify({ expectedRun }),
    });
    if (blocked() || !res.unlocked || !acceptsRecovery(activeThread(), res.thread, expectedRun)) return;
    replaceThread(res.thread);
    renderThreads();
    renderMessages();
    updateRunStatus();
    if (before.revision !== composerRevision || blocked() || activeThread()?.liveRun) return;
    if (refillText && canRefillRecovery(before, draft())) {
      const { input } = before;
      input.value = refillText;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    }
    showToast("已解锁对话，可继续发送消息");
  } catch (err) {
    if (!blocked()) showToast(err.status >= 400 && err.status < 500
      ? err.message : "解锁结果未知，请刷新核对，勿重复发送");
  }
}

async function requestTaskAction(action, thread) {
  const {id} = thread;
  const key = actionKey(thread);
  if (taskRequests.has(id) || actionKey(activeThread()) !== key) return;
  const stopping = action === "stop" || action === "goal/stop";
  const run = thread.liveRun;
  const body = stopping ? {
    clientRequestId: run?.clientRequestId, turnId: run?.turnId, attemptId: run?.attemptId,
    acceptedAt: run?.acceptedAt, goalId: thread.goal?.id,
  } : checkBody(thread, action);
  if (!body) return;
  taskRequests.add(id);
  updateRunStatus();
  try {
    if (action === "release" || action === "resume") {
      if (!await confirmRelease(thread, action === "resume")) return;
      if (actionKey(activeThread()) !== key) return showToast("任务已变化，请重新核对");
    }
    const path = stopping ? action + "?protocol=2" : "recover";
    const response = await api(`/api/threads/${encodeURIComponent(id)}/${path}`, {
      method: "POST", body: JSON.stringify(body),
    });
    if (response.thread?.id === id) {
      replaceThread(response.thread);
      rerenderThread(id);
    }
    if (id !== state.activeThreadId) return;
    if (stopping) {
      const message = stopMessage(response);
      showToast(action === "goal/stop" && response.thread?.goal?.status === "stopped"
        ? "已暂停目标自动推进 · " + message : message);
    } else if (action === "check") {
      const current = activeThread();
      showToast(needsCheck(current?.liveRun) || current?.workflow?.detailPending ? "原任务结果仍待核对" : "已更新原任务状态");
    } else {
      showToast(action === "resume" ? "已提交恢复队列请求" : "已提交放行请求，原任务结果仍未知");
    }
  } catch (error) {
    if (id !== state.activeThreadId) return;
    showToast(error.status >= 400 && error.status < 500 ? error.message : "操作结果待核对，请勿重复提交");
    void loadThreadDetail(id);
  } finally {
    taskRequests.delete(id);
    updateRunStatus();
  }
}

async function stopActiveRun() {
  const thread = activeThread();
  if (!thread || !runIsBusy(thread.liveRun)) return;
  return requestTaskAction(needsCheck(thread.liveRun) ? "check" : "stop", thread);
}
function threadFingerprint(thread) {
  return JSON.stringify(thread);
}
let useRecentEvents = true;
let sseSource = null;
let previouslyConnected = false;
let sseConnected = false;

const paint = createPaintQueue({
  schedule: fn => requestAnimationFrame(fn),
  cancel: id => cancelAnimationFrame(id),
  render: ids => {
    renderThreads();
    if (ids.has(state.activeThreadId)) renderMessages();
  },
});

function connectEventStream() {
  if (typeof EventSource === "undefined" || sseSource) return;
  try {
    const source = new EventSource(appBase + "/api/events" + (useRecentEvents ? "?tail=30&reuse=1" : ""));
    sseSource = source;
    let readWindow = createWindowReader();
    sseSource.addEventListener("connected", () => {
      if (source !== sseSource) return;
      readWindow = createWindowReader();
      reportRows.clear();
      reportPanel.replaceChildren();
      sseConnected = true;
      if (previouslyConnected) {
        triggerThreadListSync(0);
        if (state.activeThreadId && !receipts.get(state.activeThreadId)) void loadThreadDetail(state.activeThreadId);
      }
      previouslyConnected = true;
      if (!receipts.get(state.activeThreadId)?.uncertain) clearTimeout(pollTimer);
    });
    sseSource.addEventListener("task.report", (event) => {
      if (source === sseSource) renderTaskReport(JSON.parse(event.data));
    });
    sseSource.addEventListener("thread.updated", (e) => {
      try {
        if (source !== sseSource) return;
        let thread;
        try {
          thread = readWindow(JSON.parse(e.data || "{}"));
        } catch {
          if (useRecentEvents) {
            useRecentEvents = false;
            reconnectEventStream(true);
          }
          return;
        }
        if (!thread || !thread.id) return;
        const isActive = thread.id === state.activeThreadId;
        const existing = state.threads.find((t) => t.id === thread.id);
        if (olderSnapshot(thread, existing)) return;
        const before = existing ? threadFingerprint(existing) : "";
        const resolved = replaceThread(thread);
        if (resolved || before !== threadFingerprint(state.threads.find(t => t.id === thread.id))) {
          paint(thread.id, !document.hidden && !resolved && progressOnly(existing, thread));
          garden.onThreadUpdated(thread);
        }
        if (isActive) updateRunStatus();
      } catch {}
    });
    sseSource.addEventListener("threads.changed", () => {
      triggerThreadListSync(400);
    });
    sseSource.onerror = () => {
      if (source !== sseSource) return;
      const wasConnected = sseConnected;
      sseConnected = false;
      if (wasConnected && state.activeThreadId) {
        const cur = activeThread();
        if (cur && (runIsBusy(cur.liveRun) || receipts.get(cur.id))) {
          watchThread();
        }
      }
    };
  } catch {
    sseConnected = false;
  }
}

function reconnectEventStream(force = false) {
  if (typeof EventSource === "undefined") return;
  if (!force && sseSource && sseConnected && sseSource.readyState === EventSource.OPEN) return;
  if (sseSource) {
    try { sseSource.close(); } catch {}
    sseSource = null;
  }
  sseConnected = false;
  connectEventStream();
}

function watchThread(force = false) {
  clearTimeout(pollTimer);
  const generation=++pollGeneration;
  const id=state.activeThreadId;
  if(!id)return;
  if(sseConnected && !force && !receipts.get(id)?.uncertain)return;
  let delay = 1000;
  const poll=async()=>{
    if(generation!==pollGeneration)return;
    try {
      const needsFull = receipts.get(id);
      const data=await api('/api/threads/'+encodeURIComponent(id)+(needsFull ? '' : '?tail=30'));const {thread}=data;
      if(generation!==pollGeneration)return;
      if (olderSnapshot(thread, activeThread())) {
        pollTimer=setTimeout(poll,delay);
        return;
      }
      const before=threadFingerprint(activeThread());
      const resolved = replaceThread(thread);
      if(resolved || before!==threadFingerprint(activeThread())){renderThreads();renderMessages();garden.onThreadUpdated(thread);}
      updateRunStatus();
      if (!receipts.get(id) && !data.refreshing && (sseConnected || !runIsBusy(thread.liveRun))) return;
      if (!receipts.get(id)?.uncertain || (!sseConnected && runIsBusy(thread.liveRun))) delay = 1000;
      else delay = Math.min(30000, delay * 2);
    } catch(error) {
      if(generation!==pollGeneration)return;
      if (!receipts.get(id)?.uncertain) {
        const status=$('run-status');status.hidden=false;status.textContent='连接中断，正在重新核对任务；不要重复发送。';
        delete status.dataset.renderKey;
      }
      delay = Math.min(30000, Math.max(3000, delay * 2));
    }
    pollTimer=setTimeout(poll,delay);
  };
  pollTimer=setTimeout(poll,100);
}
function selectedModelReady() {
  return state.providers.some(p => p.id === state.selectedProvider && p.models.includes(state.selectedModel));
}
function reviewTarget() {
  return {threadId: state.activeThreadId || "", cwd: activeThread()?.worktreePath || "",
    draft: $("composer-input").value, workspace: state.activeWorkspaceId, revision: composerRevision,
    provider: state.selectedProvider, model: state.selectedModel, mode: state.composerMode,
    quote: state.quotedTurn?.id, files: currentAttachments().map(a => a.id)};
}

async function verifyDraft(content, quote) {
  const original = JSON.stringify(reviewTarget());
  try {
    if (quote) {
      if (quote.threadId !== state.activeThreadId) throw new Error("请在原对话中重新引用");
      const {selected} = await getSource(api,quote.threadId,quote.id,state.activeWorkspaceId);
      if (state.quotedTurn !== quote || original !== JSON.stringify(reviewTarget())) throw new Error("对话或草稿已变化，请重新核对后发送");
      if (quoteChanged(quote, selected)) {
        showSource(quote.threadId,quote.id,{previous:quote});
        return false;
      }
      if (!selected.sourceHash) throw new Error("原文版本缺失，请重新核对");
      quote.sha256 = selected.sourceHash;
    }
    if (hasReview(content)) {
      await verifyReview(content, reviewTarget, detail => window.dispatchEvent(new CustomEvent("zmy-verify-review",{detail})));
    }
    return true;
  } catch(error) {
    showToast(error.message);
    return false;
  }
}

async function sendMessage() {
  haptic(10);
  const input=$('composer-input');
  const draftKey=currentDraftKey();
  const attachments=[...currentAttachments()];
  const rawDraft=input.value;
  const autoAssist = state.composerMode === 'normal' && state.autoAssist && !hasReview(rawDraft);
  const rawText=rawDraft.trim();
  const content=rawText||(attachments.length?'请查看上传的附件':'');
  if(!content||submitting||receipts.get(state.activeThreadId)||taskRequests.has(state.activeThreadId))return;
  if (!selectedModelReady()) {
    showToast("请等待模型目录加载并选择可用模型，草稿已保留");
    void refreshCatalog();
    return;
  }
  submitting=true; updateRunStatus();
  const provider=state.selectedProvider,model=state.selectedModel,effort=state.selectedEffort,serviceTier=state.selectedServiceTier;
  let threadId=state.activeThreadId;
  const quote = state.quotedTurn;
  let pending;
  try {
    if ((quote || hasReview(content)) && !await verifyDraft(content,quote)) return;
    if(!threadId){
      const created = await createThread({ activate: false });
      threadId = created.id;
      if (currentDraftKey() === draftKey) activateThread(threadId);
      else if (draftsByThread.has(draftKey)) draftsByThread.set(threadId, draftsByThread.get(draftKey));
      if (attachmentsByThread.has(draftKey)) {
        attachmentsByThread.set(threadId, attachmentsByThread.get(draftKey));
        attachmentsByThread.delete(draftKey);
      }
      draftsByThread.delete(draftKey);
    }
    const requestId=crypto.randomUUID();
    // Long quotes are resolved server-side via quotedTurn.id; only short ones carry the body.
    const quotedTurn=quotedTurnPayload(quote);
    if (state.quotedTurn === quote) clearQuotedTurn();
    pending={threadId,requestId,content,quotedTurn,rawDraft,attachments};
    receipts.begin(pending);
    renderMessages();
    const result=await api(`/api/threads/${threadId}/turns`,{
      method:'POST',
      body:JSON.stringify({
        content,
        provider,
        model,
        clientRequestId:requestId,
        autoAssist,
        ...(effort?{effort}:{}),
        serviceTier,
        ...(attachments.length?{attachments}:{}),
        ...(quotedTurn?{quotedTurn}:{}),
      }),
    });
    // A newer streamed receipt can beat this response.
    if (receipts.get(threadId) !== pending) return;
    if (receiptState(result.thread, requestId) === "unknown") throw new Error("缺少消息回执");
    replaceThread(result.thread);
    if (result.queued && result.thread?.queueBlockReason && state.activeThreadId === threadId) {
      showToast("已排队 · " + result.thread.queueBlockReason);
    } else if (result.queued && state.activeThreadId === threadId) {
      const position = result.queueLength || 1;
      showToast(isMobileViewport()
        ? t("已排队 · 第 {position} 条", { position })
        : `已追加到任务队列（第 ${position} 条），当前任务完成后自动执行`);
    }
    autoResizeComposer();renderThreads();
    if(state.activeThreadId===threadId)renderMessages();
  } catch(error) {
    if (!pending) showToast('建立会话失败：'+error.message);
    else if (receipts.get(threadId) === pending) {
      if (error.status >= 400 && error.status < 500 && error.status !== 408) {
        receipts.finish(pending);
        if (quote && !state.quotedTurn && state.activeThreadId === threadId) {
          state.quotedTurn = quote;
          renderQuoteBar();
        }
        showToast('未提交：'+error.message);
      } else {
        pending.uncertain=true;
        showToast('正在核对消息和排队任务，请勿重复发送');
      }
    }
    renderMessages();
  } finally {
    submitting=false;
    updateRunStatus();
    const run = activeThread()?.liveRun;
    watchThread(run?.provider === "claude" && run.status === "starting");
  }
}

function renderGoalStatus(thread) {
  const bar = $("goal-status-bar");
  if (!bar) return;
  const g = thread?.goal;
  if (!g) {
    if (bar.dataset.renderKey) delete bar.dataset.renderKey;
    bar.classList.add("hidden");
    bar.replaceChildren();
    return;
  }
  // Skip identical rebuilds so SSE ticks don't steal focus from the stop button.
  const renderKey = `${actionKey(thread)}|${g.id}|${g.status}|${g.round}|${g.maxRounds}|${g.text}`;
  if (bar.dataset.renderKey === renderKey && !bar.classList.contains("hidden")) return;
  bar.dataset.renderKey = renderKey;
  const hadFocus = bar.contains(document.activeElement);
  bar.classList.remove("hidden");
  bar.replaceChildren();
  bar.dataset.goalStatus = g.status || "";
  const statusMap = {
    running: `推进中 · 第 ${g.round}/${g.maxRounds} 轮`,
    pending_review: `待核验 · 已推进 ${g.round} 轮，等待验收`,
    completed: `已达成 · 共 ${g.round} 轮`,
    max_rounds: `已达最大轮次 (${g.maxRounds} 轮)，未确认达成`,
    stopped: `已暂停 · 第 ${g.round}/${g.maxRounds} 轮`,
  };
  const info = document.createElement("span");
  info.className = "goal-status-info";
  info.textContent = `🎯 ${statusMap[g.status] || `状态未知（${g.status || "无"}）`} · ${g.text}`;
  bar.appendChild(info);
  if (g.status === "running") {
    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "goal-stop-btn";
    stopBtn.textContent = "暂停目标";
    stopBtn.addEventListener("click", () => requestTaskAction("goal/stop", thread));
    bar.appendChild(stopBtn);
    if (hadFocus) stopBtn.focus({ preventScroll: true });
  }
}

/* ── Workflow & Goal Mode ───────────────────────────────────── */
function syncComposerPlaceholder() {
  const hints = {
    normal: ["输入指令…", "输入指令… (Enter 发送，Shift+Enter 换行；可随时切换 Claude / Antigravity / Codex)"],
    workflow: ["描述你的任务…", "描述你的任务… (系统将自动分析并分配给最合适的模型执行)"],
    goal: ["设定最终目标…", "设定最终目标… (Agent 将按轮次自动推进并验证，直到闭环或达到最大轮次)"],
  };
  $("composer-input").placeholder = hints[state.composerMode][isMobileViewport() ? 0 : 1];
}

function setComposerMode(mode) {
  hideSuggestBanner();
  state.composerMode = mode;
  $("auto-assist").closest("label").classList.toggle("hidden", mode !== "normal");
  $("sheet-auto-assist").closest(".sheet-assist").classList.toggle("hidden", mode !== "normal");
  $("composer-controls-toggle")?.classList.toggle("hidden", mode === "workflow");
  for (const option of $("mode-sheet").querySelectorAll("[data-mode]")) {
    const selected = option.dataset.mode === mode;
    option.setAttribute("aria-pressed", String(selected));
    if (selected) $("mode-current").textContent = { normal: "普通", workflow: "工作流", goal: "目标" }[mode];
  }
  syncComposerPlaceholder();
  const normalBtn = $("mode-normal-btn");
  const workflowBtn = $("mode-workflow-btn");
  const goalBtn = $("mode-goal-btn");
  const goalConfig = $("goal-config-row");
  const controlsPanel = $("composer-controls-panel");
  if (normalBtn) normalBtn.classList.toggle("active", mode === "normal");
  if (workflowBtn) workflowBtn.classList.toggle("active", mode === "workflow");
  if (goalBtn) goalBtn.classList.toggle("active", mode === "goal");
  if (goalConfig) goalConfig.classList.toggle("hidden", mode !== "goal");
  if (mode === "workflow") {
    setComposerControlsOpen(false);
    if (controlsPanel) controlsPanel.style.display = "none";
  } else {
    if (controlsPanel) controlsPanel.style.display = "";
  }
  autoResizeComposer();
}

/* ── Normal mode → workflow handoff ────────────────────────────── */
async function convertThreadToWorkflow(note) {
  const thread = activeThread();
  if (!thread || thread.workflow) return;
  const input = $("composer-input");
  const extra = typeof note === "string" ? note : input.value.trim();
  if (state.quotedTurn || hasReview(extra)) return showToast("批注和引用仅能发到原对话");
  if (typeof note !== "string") {
    const ok = window.confirm(t(`把当前对话交给 Hermes 工作流继续执行？\n\nHermes 会带上最近的对话内容重新规划，并把子任务分给多个模型。${extra ? "\n输入框里的内容会作为补充说明。" : ""}`));
    if (!ok) return;
  }
  const btn = $("header-to-workflow-btn"); if (btn) btn.disabled = true;
  try {
    const res = await api(`/api/threads/${encodeURIComponent(thread.id)}/to-workflow`, { method: "POST", body: JSON.stringify({ note: extra }) });
    if (res.sourceThread) replaceThread(res.sourceThread);
    state.threads.unshift(res.thread);
    activateThread(res.thread.id);
    state.selectedProvider = res.thread.activeProvider;
    state.selectedModel = res.thread.activeModel;
    state.selectedServiceTier = null;
    if (extra) { input.value = ""; saveCurrentDraft(); autoResizeComposer(); }
    renderThreads(); renderProviderControls(); renderMessages();
    showToast("Hermes 已接手，正在规划并分派…");
    watchThread();
  } catch (err) { showToast(`转为工作流失败：${err.message}`); }
  finally { if (btn) btn.disabled = false; }
}
function updateToWorkflowButton() {
  const t = activeThread();
  const consultBtn = $("header-consult-btn");
  if (consultBtn) {
    const canConsult = Boolean(t && threadTurnCount(t) > 0);
    consultBtn.classList.toggle("hidden", !canConsult);
    const running = Boolean(t && garden.isConsultRunning(t.id));
    const label = running ? "三方复核中…" : "三方复核";
    if (consultBtn.textContent !== label) consultBtn.textContent = label;
  }
  const btn = $("header-to-workflow-btn");
  if (!btn) return;
  btn.classList.toggle("hidden", !t || Boolean(t.workflow) || !(t.turns || []).some((x) => x.role === "user"));
}

async function sendGoal() {
  const input = $("composer-input");
  const goalText = input.value.trim();
  if (!goalText || submitting || taskRequests.has(state.activeThreadId)) return;
  if (state.quotedTurn) return showToast("请切回普通模式发送引用，或先取消引用");
  submitting = true;
  updateRunStatus();
  try {
    if (hasReview(goalText) && !await verifyDraft(goalText)) return;
    let threadId = state.activeThreadId;
    if (!threadId) {
      await createThread();
      threadId = state.activeThreadId;
    }
    const maxRounds = Number($("goal-max-rounds")?.value || 5);
    const criteria = ($("goal-criteria-input")?.value || "").trim();
    const res = await api(`/api/threads/${encodeURIComponent(threadId)}/goal`, {
      method: "POST",
      body: JSON.stringify({
        goal: goalText,
        criteria,
        maxRounds,
        provider: state.selectedProvider,
        model: state.selectedModel,
        serviceTier: state.selectedServiceTier,
        ...(state.selectedEffort ? { effort: state.selectedEffort } : {}),
      }),
    });
    if (res.thread) replaceThread(res.thread);
    input.value = "";
    if ($("goal-criteria-input")) $("goal-criteria-input").value = "";
    autoResizeComposer();
    renderThreads();
    renderMessages();
    setComposerMode("normal");
    showToast(`🎯 已启动目标自动推进（最多 ${maxRounds} 轮）`);
  } catch (err) {
    showToast(`启动目标失败: ${err.message}`);
  } finally {
    submitting = false;
    updateRunStatus();
    watchThread();
  }
}
async function sendWorkflow() {
  const input = $("composer-input");
  const content = input.value.trim();
  if (!content || submitting || taskRequests.has(state.activeThreadId)) return;
  if (state.quotedTurn) return showToast("请切回普通模式发送引用，或先取消引用");
  submitting = true;
  updateRunStatus();
  const ws = activeWorkspace();
  try {
    if (hasReview(content)) return showToast("批注和引用仅能发到原对话");
    const res = await api("/api/workflows", { method: "POST", body: JSON.stringify({ task: content, workspaceId: ws?.id }) });
    state.threads.unshift(res.thread);
    activateThread(res.thread.id);
    state.selectedProvider = res.thread.activeProvider;
    state.selectedModel = res.thread.activeModel;
    state.selectedServiceTier = null;
    input.value = "";
    autoResizeComposer(); renderThreads(); renderProviderControls(); renderMessages();
    showToast(`Hermes 已接管任务，正在规划并执行…`);watchThread();
  } catch (err) { showToast(`工作流创建失败: ${err.message}`); }
  finally { submitting = false; updateRunStatus(); input.focus(); }
}

function openPalette({ restoreThreadId } = {}) {
  if (isMobileViewport()) setDrawerOpen(false);
  const backdrop = $("palette-backdrop");
  backdrop.classList.remove("hidden");
  const input = $("palette-input");
  input.dataset.restoreThread = restoreThreadId || "";
  input.placeholder = t(restoreThreadId ? "搜索已删除的排队任务…" : "搜索对话列表、或切换模型…");
  input.value = "";
  renderPaletteItems("");
  input.focus();
}

function closePalette() {
  $("palette-backdrop").classList.add("hidden");
}

function renderPaletteItems(query) {
  const list = $("palette-list");
  const q = query.trim().toLowerCase();
  const fillPrompt = (text) => {
    const input = $("composer-input");
    if (!input) return;
    if (state.composerCollapsed) setComposerCollapsed(false, false);
    input.value = text;
    saveCurrentDraft();
    autoResizeComposer();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  };
  const curThread = activeThread();
  const deleted = curThread?.deletedQueuedTurns || [];
  const restoreId = $("palette-input").dataset.restoreThread;
  if (restoreId) {
    if (curThread?.id !== restoreId) return closePalette();
    return renderPaletteEntries(list, deleted.filter(item => (item.content || "").toLowerCase().includes(q)).map(item => ({
      label: (item.content || "").slice(0, 160), literal: true, tag: "已删除",
      run: () => restoreQueueItem(curThread, item),
    })));
  }
  const quickActions = [
    ...(deleted.length ? [{
      label: "恢复排队任务",
      tag: "已删除",
      run: () => openPalette({ restoreThreadId: curThread.id }),
    }] : []),
    ...(curThread && !curThread.workflow ? [{
      label: "🔄 把当前对话转为工作流",
      tag: "工作流",
      run: () => void convertThreadToWorkflow(),
    }] : []),
    ...(curThread ? [
      {
        label: "📥 导出当前对话为 Markdown",
        tag: "导出/迁移",
        run: () => window.open(`/zhimengyuan/api/threads/${encodeURIComponent(curThread.id)}/export?format=md`, "_blank"),
      },
      {
        label: "📦 导出当前对话为 JSON（跨机迁移）",
        tag: "导出/迁移",
        run: () => window.open(`/zhimengyuan/api/threads/${encodeURIComponent(curThread.id)}/export?format=json`, "_blank"),
      },
    ] : []),
    {
      label: "⚡ 双引擎并行对比（先核对工作目录）",
      tag: "并行对比",
      run: () => void runFanoutCompare(),
    },
    {
      label: isDesignInspectActive() ? "🎯 关闭 Design Mode 元素点选" : "🎯 开启 Design Mode（点选页面元素填入输入框）",
      tag: "Design Mode",
      run: () => {
        if (isDesignInspectActive()) {
          stopDesignInspect();
          showToast("已关闭 Design Mode");
          return;
        }
        showToast("Design Mode 已开启：点击任意页面元素采集样式（ESC 取消）");
        startDesignInspect({
          onPick: (promptText) => {
            fillPrompt(promptText);
            showToast("已采集元素选择器与样式到输入框");
          },
          onCancel: () => showToast("已退出 Design Mode"),
        });
      },
    },
    {
      label: "📋 复制外部页面 Design Mode Bookmarklet 脚本",
      tag: "Design Mode",
      run: async () => {
        try {
          await navigator.clipboard.writeText(getExternalBookmarkletCode());
          showToast("已复制 Bookmarklet：保存为浏览器书签即可在任意开发页点选元素");
        } catch {
          showToast("复制失败，请检查浏览器剪贴板权限");
        }
      },
    },
    {
      label: "🔍 引用当前工作区 Git 变更到输入框审查",
      tag: "Diff 审查",
      run: async () => {
        try {
          const data = await api("/api/git/status");
          const files = (data.files || data.changed || []).map((f) => typeof f === "string" ? f : (f.path || f.file || "")).filter(Boolean);
          fillPrompt(files.length
            ? `请审查当前工作区以下变更文件的 Diff，指出潜在风险与优化建议：\n${files.slice(0, 20).map((f) => `- ${f}`).join("\n")}`
            : "请检查当前工作区的 Git 变更记录与最近提交，指出潜在风险与优化建议。");
          showToast(files.length ? `已引用 ${files.length} 个变更文件` : "已填入审查模板");
        } catch {
          fillPrompt("请审查当前工作区的 Git Diff，指出潜在风险与优化建议。");
        }
      },
    },
    {
      label: "🚀 模板：开发 → 交叉 Review → 测试发布（含决策门）",
      tag: "协作模板",
      run: () => fillPrompt("请按以下多智能体流程推进：\n1. 完成代码实现并运行全量自动化测试；\n2. 进行边界条件与安全交叉审查；\n3. 【安全决策门】测试通过后先输出变更摘要，待我确认后再执行发布上线。"),
    },
    {
      label: "🩺 模板：三节点全链路健康巡检（本地 / 远端 / 测试）",
      tag: "协作模板",
      run: () => fillPrompt("请巡检本地生产、远端枢纽、测试管控台三节点的服务状态、容器资源水位、earlyoom 与定时任务日志，汇总异常并给出修复建议。"),
    },
  ];
  const entries = [
    ...quickActions,
    ...state.providers.map((p) => ({
      label: `切换到 ${p.name}`,
      tag: p.badge,
      run: () => switchProvider(p.id),
    })),
    ...state.threads.map((t) => ({
      label: t.title,
      literal: true,
      tag: "对话列表",
      run: () => selectThread(t.id),
    })),
  ].filter((e) => !q || `${e.label} ${e.tag} ${t(e.label)} ${t(e.tag)}`.toLowerCase().includes(q));

  renderPaletteEntries(list, entries);
}

function renderPaletteEntries(list, entries) {
  list.replaceChildren();
  for (const entry of entries) {
    const li = document.createElement("li");
    const labelSpan = document.createElement("span");
    labelSpan.textContent = entry.label;
    labelSpan.style.overflowWrap = "anywhere";
    if (entry.literal) labelSpan.dataset.i18nIgnore = "";
    const tagSpan = document.createElement("span");
    tagSpan.style.cssText = "color:var(--text-dim);font-size:11px;flex-shrink:0;";
    tagSpan.textContent = entry.tag;
    li.append(labelSpan, tagSpan);
    li.tabIndex = 0;
    li.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        li.click();
      }
    });
    li.addEventListener("click", () => {
      closePalette();
      entry.run();
    });
    list.appendChild(li);
  }
}

function bindEvents() {
  const toggles = [$("auto-assist"), $("sheet-auto-assist")];
  for (const control of toggles) {
    control.checked = state.autoAssist;
    control.addEventListener("change", () => {
      state.autoAssist = control.checked;
      for (const toggle of toggles) toggle.checked = state.autoAssist;
      localStorage.setItem("zmy-auto-assist", String(state.autoAssist));
      if (state.autoAssist) hideSuggestBanner();
    });
  }
  // Responsive viewport height (mobile soft-keyboard aware)
  syncViewportHeight();
  window.addEventListener("resize", syncViewportHeight);
  window.visualViewport?.addEventListener("resize", syncViewportHeight);

  const mq = window.matchMedia(MOBILE_QUERY);
  function syncInputHints() {
    $("thread-search").placeholder = mq.matches ? "搜索…" : "搜索对话名称或内容…";
    syncComposerPlaceholder();
  }
  syncInputHints();
  mq.addEventListener("change", (e) => {
    if (!e.matches) {
      state.drawerOpen = false;
    }
    applyLayoutStates();
    syncInputHints();
    autoResizeComposer();
  });

  // Sidebar Drawer (Mobile) + Sidebar Collapse (Desktop)
  $("sidebar-open-btn")?.addEventListener("click", () => {
    if (isMobileViewport()) {
      setDrawerOpen(!state.drawerOpen);
    } else {
      state.sidebarCollapsed = false;
      localStorage.setItem("zmy-sidebar-collapsed", "false");
      applyLayoutStates();
    }
  });

  $("sidebar-collapse-btn")?.addEventListener("click", () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    localStorage.setItem("zmy-sidebar-collapsed", String(state.sidebarCollapsed));
    applyLayoutStates();
  });

  $("sidebar-close-btn")?.addEventListener("click", () => setDrawerOpen(false));
  $("drawer-backdrop")?.addEventListener("click", () => setDrawerOpen(false));

  // Light / Dark Theme Toggle (bottom-left version row)
  applyTheme();
  $("theme-toggle-btn")?.addEventListener("click", () => {
    state.theme = state.theme === "light" ? "dark" : "light";
    localStorage.setItem("zmy-theme", state.theme);
    applyTheme();
  });

  // Manual Popular Wallpaper Toggle (next to theme toggle; right-click clears)
  // Deferred + low-priority off-screen preload so wallpaper never blocks startup.
  let wallpaperLoadSeq = 0;
  let activeWallpaperUrl = "";
  let liveWallpaperDeferTimer = 0;
  const isCoarseMobile = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  const applyWallpaper = (url, title = "", { defer = false } = {}) => {
    const btn = $("bg-shuffle-btn");
    if (btn) {
      btn.dataset.tooltip = url && title
        ? `当前壁纸：${title}（点击换下一张，右键清除）`
        : "点击切换热门背景图（右键清除）";
    }
    if (!url) {
      wallpaperLoadSeq += 1;
      activeWallpaperUrl = "";
      if (liveWallpaperDeferTimer) {
        window.clearTimeout(liveWallpaperDeferTimer);
        liveWallpaperDeferTimer = 0;
      }
      stopLiveWallpaper();
      document.documentElement.style.removeProperty("--custom-wallpaper");
      document.body.classList.remove("has-wallpaper");
      return;
    }
    if (url.startsWith("live://")) {
      if (url === activeWallpaperUrl) return;
      const seq = ++wallpaperLoadSeq;
      activeWallpaperUrl = url;
      if (liveWallpaperDeferTimer) {
        window.clearTimeout(liveWallpaperDeferTimer);
        liveWallpaperDeferTimer = 0;
      }
      document.documentElement.style.removeProperty("--custom-wallpaper");
      const preset = url.slice(7);
      const launchLive = () => {
        if (seq !== wallpaperLoadSeq) return;
        startLiveWallpaper(preset);
      };
      if (defer) {
        const delayMs = isCoarseMobile ? 950 : 450;
        liveWallpaperDeferTimer = window.setTimeout(() => {
          liveWallpaperDeferTimer = 0;
          if (seq !== wallpaperLoadSeq) return;
          if (typeof window.requestIdleCallback === "function") {
            window.requestIdleCallback(launchLive, { timeout: 1200 });
          } else {
            launchLive();
          }
        }, delayMs);
      } else {
        launchLive();
      }
      return;
    }
    if (liveWallpaperDeferTimer) {
      window.clearTimeout(liveWallpaperDeferTimer);
      liveWallpaperDeferTimer = 0;
    }
    stopLiveWallpaper();
    if (url === activeWallpaperUrl && document.body.classList.contains("has-wallpaper")) return;
    const seq = ++wallpaperLoadSeq;
    const startLoad = () => {
      if (seq !== wallpaperLoadSeq) return;
      const img = new Image();
      img.decoding = "async";
      try { img.fetchPriority = "low"; } catch {}
      img.onload = () => {
        const commit = () => {
          if (seq !== wallpaperLoadSeq) return;
          activeWallpaperUrl = url;
          document.documentElement.style.setProperty("--custom-wallpaper", `url("${url}")`);
          document.body.classList.add("has-wallpaper");
        };
        if (typeof img.decode === "function") {
          img.decode().then(commit, commit);
        } else {
          commit();
        }
      };
      img.src = url;
    };
    if (defer) {
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(startLoad, { timeout: 1500 });
      } else {
        window.setTimeout(startLoad, 150);
      }
    } else {
      startLoad();
    }
  };
  window.__applyWallpaper = applyWallpaper;
  const savedWallpaperUrl = localStorage.getItem("zmy-wallpaper-url") || "";
  const savedWallpaperTitle = localStorage.getItem("zmy-wallpaper-title") || "";
  if (savedWallpaperUrl) {
    applyWallpaper(savedWallpaperUrl, savedWallpaperTitle, { defer: true });
  }
  const bgShuffleBtn = $("bg-shuffle-btn");
  initPointerFx();
  let bgLongPressTimer = 0;
  let bgLongPressTriggered = false;

  const openWallpaperPicker = async () => {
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
      listEl.innerHTML = "";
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
  };

  const clearBgLongPress = () => {
    if (bgLongPressTimer) {
      window.clearTimeout(bgLongPressTimer);
      bgLongPressTimer = 0;
    }
  };
  bgShuffleBtn?.addEventListener("pointerdown", (e) => {
    if (e.button === 2) return;
    bgLongPressTriggered = false;
    clearBgLongPress();
    bgLongPressTimer = window.setTimeout(() => {
      bgLongPressTriggered = true;
      void openWallpaperPicker();
    }, 450);
  });
  bgShuffleBtn?.addEventListener("pointerup", clearBgLongPress);
  bgShuffleBtn?.addEventListener("pointerleave", clearBgLongPress);
  bgShuffleBtn?.addEventListener("pointercancel", clearBgLongPress);

  bgShuffleBtn?.addEventListener("click", async () => {
    if (bgLongPressTriggered) {
      bgLongPressTriggered = false;
      return;
    }
    const curUrl = localStorage.getItem("zmy-wallpaper-url") || "";
    const catalogVer = window.__maWallpaperCatalogVer || "2.8.96";
    if (localStorage.getItem("zmy-wallpaper-catalog-v") !== catalogVer) {
      localStorage.setItem("zmy-wallpaper-catalog-v", catalogVer);
      localStorage.setItem("zmy-wallpaper-idx", "0");
    }
    let idx = Number.parseInt(localStorage.getItem("zmy-wallpaper-idx") || "0", 10) || 0;
    if (!curUrl.startsWith("live://") && idx >= 14) idx = 0;
    try {
      const data = await api(`/api/wallpaper/next?idx=${idx}`);
      if (data?.url) {
        localStorage.setItem("zmy-wallpaper-url", data.url);
        localStorage.setItem("zmy-wallpaper-title", data.title || "");
        localStorage.setItem("zmy-wallpaper-idx", String(data.nextIdx ?? (idx + 1)));
        applyWallpaper(data.url, data.title || "");
        showToast(`壁纸：${data.title || "已切换"}`);
      }
    } catch {
      // Ignore transient wallpaper fetch error
    }
  });
  bgShuffleBtn?.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (bgLongPressTriggered) return;
    localStorage.removeItem("zmy-wallpaper-url");
    localStorage.removeItem("zmy-wallpaper-title");
    localStorage.setItem("zmy-wallpaper-idx", "0");
    applyWallpaper("");
    showToast("已清除背景壁纸");
    void api("/api/wallpaper/clear", { method: "POST" }).catch(() => {});
  });

  $("header-new-thread-btn")?.addEventListener("click", startNewDraftThread);
  $("mobile-palette-btn")?.addEventListener("click", openPalette);

  // Mobile Header Overflow Menu (⋯)
  const mobileMoreBtn = $("mobile-header-more-btn");
  const mobileHeaderMenu = $("mobile-header-menu");
  const closeMobileHeaderMenu = () => {
    if (!mobileHeaderMenu || mobileHeaderMenu.classList.contains("hidden")) return;
    mobileHeaderMenu.classList.add("hidden");
    mobileMoreBtn?.setAttribute("aria-expanded", "false");
  };
  initToday({
    api, selectThread, threadId: () => state.activeThreadId,
    showSource,
    trialContext: () => ({
      workspace:state.activeWorkspaceId, threads:state.threads,
      empty:!!activeThread() && state.composerMode === "normal" && !$("composer-input").value &&
        !state.quotedTurn && !currentAttachments().length,
    }),
    insertDraft: insertIntoComposerDraft, closeMenu: closeMobileHeaderMenu,
    openInsights: (opener, onDismiss) => garden.openInsights(opener, onDismiss),
    prepareOpen: () => {
      if (isMobileViewport() && state.drawerOpen) {
        setDrawerOpen(false);
        return $("sidebar-open-btn");
      }
    },
  });
  const syncMobileHeaderMenu = () => {
    const consultHeader = $("header-consult-btn");
    const menuConsult = $("mobile-menu-consult-btn");
    if (menuConsult && consultHeader) menuConsult.classList.toggle("hidden", consultHeader.classList.contains("hidden"));
    const wfBtn = $("header-to-workflow-btn");
    const menuWf = $("mobile-menu-workflow-btn");
    if (menuWf && wfBtn) {
      menuWf.classList.toggle("hidden", wfBtn.classList.contains("hidden"));
      menuWf.disabled = wfBtn.disabled;
    }
    const diffBadge = $("header-diff-badge")?.textContent?.trim() || "";
    const menuDiffBadge = $("mobile-menu-diff-badge");
    if (menuDiffBadge) {
      menuDiffBadge.textContent = diffBadge;
      menuDiffBadge.classList.toggle("hidden", !diffBadge);
    }
  };
  mobileMoreBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!mobileHeaderMenu) return;
    const willOpen = mobileHeaderMenu.classList.contains("hidden");
    if (willOpen) {
      syncMobileHeaderMenu();
      mobileHeaderMenu.classList.remove("hidden");
      mobileMoreBtn.setAttribute("aria-expanded", "true");
    } else {
      closeMobileHeaderMenu();
    }
  });
  $("mobile-menu-palette-btn")?.addEventListener("click", () => {
    closeMobileHeaderMenu();
    openPalette();
  });
  $("mobile-menu-workflow-btn")?.addEventListener("click", () => {
    closeMobileHeaderMenu();
    void convertThreadToWorkflow();
  });
  $("mobile-menu-consult-btn")?.addEventListener("click", () => {
    closeMobileHeaderMenu();
    if (state.activeThreadId) garden.openConsult(state.activeThreadId, mobileMoreBtn);
  });
  $("mobile-menu-diff-btn")?.addEventListener("click", () => {
    closeMobileHeaderMenu();
    $("header-diff-btn")?.click();
  });
  $("mobile-menu-terminal-btn")?.addEventListener("click", () => {
    closeMobileHeaderMenu();
    $("header-terminal-btn")?.click();
  });
  document.addEventListener("click", (e) => {
    if (!mobileHeaderMenu || mobileHeaderMenu.classList.contains("hidden")) return;
    if (mobileHeaderMenu.contains(e.target) || mobileMoreBtn?.contains(e.target)) return;
    closeMobileHeaderMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMobileHeaderMenu();
  });

  // Collapsible Quota Dock (Header tap)
  const toggleQuota = () => {
    setQuotaCollapsed(!state.quotaCollapsed);
    // 额度与已归档对话互斥：收起额度 → 展开归档；展开额度 → 收起归档
    setArchivedSectionOpen(state.quotaCollapsed);
  };
  $("quota-card-header")?.addEventListener("click", (e) => {
    if (e.target.closest("#quota-refresh-btn,#claude-pool-btn")) return;
    toggleQuota();
  });

  // Collapsible Composer Dock + Collapsible Model/Agent Picker
  $("composer-collapse-handle")?.addEventListener("click", () => {
    setComposerCollapsed(!state.composerCollapsed, false);
  });
  $("composer-collapsed-bar")?.addEventListener("click", () => {
    setComposerCollapsed(false, true);
  });
  $("composer-controls-toggle")?.addEventListener("click", () => {
    setComposerControlsOpen(!state.composerControlsOpen);
  });
  $("composer-controls-close-btn")?.addEventListener("click", () => {
    setComposerControlsOpen(false);
  });
  $("model-sheet-backdrop")?.addEventListener("click", () => {
    setComposerControlsOpen(false);
  });
  // Swipe down on the bottom sheet drag handle or header to dismiss smoothly
  (() => {
    const sheet = $("mobile-model-sheet");
    const dragZone = $("model-sheet-handle");
    const sheetHead = sheet?.querySelector(".composer-controls-sheet-head");
    if (!sheet) return;
    let startY = 0;
    let dragY = 0;
    let dragging = false;
    const onStart = (e) => {
      if (!state.composerControlsOpen || !isMobileViewport() || e.touches.length !== 1) return;
      if (e.target.closest("button")) return;
      startY = e.touches[0].clientY;
      dragY = 0;
      dragging = true;
      sheet.style.transition = "none";
    };
    const onMove = (e) => {
      if (!dragging || e.touches.length !== 1) return;
      dragY = Math.max(0, e.touches[0].clientY - startY);
      sheet.style.transform = `translateY(${dragY}px)`;
    };
    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      sheet.style.transition = "";
      sheet.style.transform = "";
      if (dragY > 64) {
        haptic(6);
        setComposerControlsOpen(false);
      }
    };
    for (const el of [dragZone, sheetHead].filter(Boolean)) {
      el.addEventListener("touchstart", onStart, { passive: true });
      el.addEventListener("touchmove", onMove, { passive: true });
      el.addEventListener("touchend", onEnd, { passive: true });
      el.addEventListener("touchcancel", onEnd, { passive: true });
    }
  })();
  document.addEventListener("pointerdown", (e) => {
    if (!state.composerControlsOpen) return;
    const sheet = $("mobile-model-sheet");
    const toggle = $("composer-controls-toggle");
    if (sheet?.contains(e.target) || toggle?.contains(e.target)) return;
    setComposerControlsOpen(false);
  });

  // Transcript scroll-to-bottom button
  $("chat-messages").addEventListener("scroll", updateScrollBottomButton, { passive: true });
  $("scroll-bottom-btn")?.addEventListener("click", () => {
    markUserScroll();
    unseenCount = 0; haptic();
    const container = $("chat-messages");
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  });
  $("scroll-top-btn")?.addEventListener("click", () => { markUserScroll(); haptic(); $("chat-messages").scrollTo({ top: 0, behavior: "smooth" }); });
  $("scroll-prev-btn")?.addEventListener("click", () => {
    haptic();
    const ctx = state.inChatSearch;
    if (ctx && ctx.threadId === state.activeThreadId && ctx.totalMarks > 0) {
      jumpToInChatSearchIndex((ctx.index - 1 + ctx.totalMarks) % ctx.totalMarks);
      return;
    }
    scrollToMessage(-1);
  });
  $("scroll-next-btn")?.addEventListener("click", () => {
    haptic();
    const ctx = state.inChatSearch;
    if (ctx && ctx.threadId === state.activeThreadId && ctx.totalMarks > 0) {
      jumpToInChatSearchIndex((ctx.index + 1) % ctx.totalMarks);
      return;
    }
    scrollToMessage(1);
  });

  // Threads, quotas
  $("thread-search").addEventListener("input", (e) => {
    state.threadQuery = e.target.value;
    renderThreads();
    scheduleThreadContentSearch(state.threadQuery);
  });

  $("new-thread-btn").addEventListener("click", startNewDraftThread);
  const threadTitleEl = $("thread-title");
  if (threadTitleEl) {
    const triggerTitleRename = () => {
      const t = activeThread();
      if (t) startInlineRename(t, threadTitleEl);
    };
    threadTitleEl.addEventListener("dblclick", triggerTitleRename);
    let lastTitleTapAt = 0;
    threadTitleEl.addEventListener("touchend", (e) => {
      if (e.target && e.target.tagName === "INPUT") return;
      const now = Date.now();
      if (now - lastTitleTapAt > 0 && now - lastTitleTapAt < 350) {
        lastTitleTapAt = 0;
        e.preventDefault();
        triggerTitleRename();
      } else {
        lastTitleTapAt = now;
      }
    });
  }
  $("claude-pool-btn")?.addEventListener("click", () => openAccountPool(state.activeThreadId,state.selectedProvider));
  $("quota-refresh-btn").addEventListener("click", () => void refreshQuotas());

  $("provider-select").addEventListener("change", (e) => switchProvider(e.target.value));
  $("model-select").addEventListener("change", (e) => {
    state.selectedModel = e.target.value;
    state.selectedServiceTier = null;
    state.selectedEffort = null;
    renderProviderControls();
  });
  $("speed-select").addEventListener("change", selectSpeed);
  $("sheet-speed-section").addEventListener("change", selectSpeed);
  $("effort-select")?.addEventListener("change", (e) => {
    state.selectedEffort = e.target.value || null;
    if (state.selectedEffort) {
      localStorage.setItem(effortStorageKey(state.selectedProvider, state.selectedModel), state.selectedEffort);
    }
    renderProviderControls();
  });

  const modeSheet = $("mode-sheet");
  const dismissMode = () => modeSheet.close();
  const modeHead = modeSheet.querySelector("header");
  $("mobile-mode").addEventListener("click", () => {
    setComposerControlsOpen(false);
    modeSheet.querySelector("[aria-pressed=true]").autofocus = true;
    modeSheet.showModal();
  });
  modeHead.querySelector("button").addEventListener("click", dismissMode);
  modeSheet.addEventListener("click", (event) => {
    const option = event.target.closest("[data-mode]");
    if (option) {
      dismissMode();
      setComposerMode(option.dataset.mode);
    } else if (event.target === modeSheet && !("closedBy" in modeSheet)) {
      const rect = modeSheet.getBoundingClientRect();
      if (event.clientY < rect.top || event.clientX < rect.left || event.clientX > rect.right) dismissMode();
    }
  });
  modeSheet.addEventListener("close", () => modeSheet.querySelector("[autofocus]")?.removeAttribute("autofocus"));
  bindSheetSwipeDismiss(modeSheet, modeSheet, [modeHead], dismissMode, haptic);
  mq.addEventListener("change", dismissMode);
  $("mode-normal-btn")?.addEventListener("click", () => setComposerMode("normal"));
  $("mode-workflow-btn")?.addEventListener("click", () => setComposerMode("workflow"));
  $("mode-goal-btn")?.addEventListener("click", () => setComposerMode("goal"));

  $("send-btn").addEventListener("click", () => {
    if ($("send-btn").dataset.mode === "stop") {
      void stopActiveRun();
      return;
    }
    if (state.composerMode === "workflow") void sendWorkflow();
    else if (state.composerMode === "goal") void sendGoal();
    else void sendMessage();
  });
  $("header-to-workflow-btn")?.addEventListener("click", () => void convertThreadToWorkflow());
  const composerInput = $("composer-input");
  composerInput.addEventListener("input", () => updateRunStatus());
  let imeComposing = false;
  let imeGuardUntil = 0;
  composerInput.addEventListener("compositionstart", () => { imeComposing = true; });
  composerInput.addEventListener("compositionend", () => {
    imeComposing = false;
    imeGuardUntil = Date.now() + 100;
  });
  composerInput.addEventListener("input", () => {
    saveCurrentDraft();
    autoResizeComposer();
  });
  composerInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      // A phone's return key should allow multiline drafts, including during IME entry.
      if (isMobileViewport() && window.matchMedia("(pointer: coarse)").matches && !e.ctrlKey && !e.metaKey) return;
      if (e.isComposing || e.keyCode === 229 || imeComposing || Date.now() < imeGuardUntil) {
        return;
      }
      e.preventDefault();
      if (state.composerMode === "workflow") void sendWorkflow();
      else if (state.composerMode === "goal") void sendGoal();
      else void sendMessage();
    }
  });

  $("cmd-palette-btn").addEventListener("click", openPalette);
  $("palette-close-btn")?.addEventListener("click", closePalette);
  $("palette-backdrop").addEventListener("mousedown", (e) => {
    if (e.target === e.currentTarget) closePalette();
  });
  $("build-version-bar")?.addEventListener("click", () => void openReleaseModal());
  $("release-modal-close-btn")?.addEventListener("click", closeReleaseModal);
  $("release-modal-backdrop")?.addEventListener("mousedown", (e) => {
    if (e.target === e.currentTarget) closeReleaseModal();
  });
  $("palette-input").addEventListener("input", (e) => renderPaletteItems(e.target.value));

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if ($("palette-backdrop").classList.contains("hidden")) openPalette();
      else closePalette();
    } else if (e.key === "Escape") {
      closePalette();
      closeReleaseModal();
      if (state.composerControlsOpen) setComposerControlsOpen(false);
      if (state.drawerOpen) setDrawerOpen(false);
    }
  });
}

function writeBootstrapCache(data) {
  try {
    const slimThreads = (data.threads || []).slice(0, 30).map((t) => {
      const turns = threadTurns(t);
      const { turns: _turns, ...rest } = t;
      const liveRun = rest.liveRun ? { ...rest.liveRun, items: undefined } : undefined;
      return {
        ...rest,
        ...(liveRun ? { liveRun } : {}),
        turnCount: threadTurnCount(t),
        lastTurnAt: t.lastTurnAt || (turns.length ? turns[turns.length - 1]?.createdAt || null : null),
        lastAssistantAt: t.lastAssistantAt || lastTaskCompletedAt(t),
        turns: [],
        turnsLoaded: false,
      };
    });
    localStorage.setItem(BOOTSTRAP_CACHE_KEY, JSON.stringify({
      providers: data.providers || [],
      workspaces: data.workspaces || [],
      threads: slimThreads,
      quotas: data.quotas || null,
      buildInfo: data.buildInfo || null,
      cachedAt: Date.now(),
    }));
  } catch {
    // Ignore storage quota errors
  }
}

function applyBootstrapData(data, { preserveActive = false } = {}) {
  const existingById = new Map(state.threads.map(t => [t.id, t]));
  state.providers = data.providers || [];
  state.workspaces = data.workspaces || [];
  state.threads = (data.threads || []).map((raw) => {
    const next = normalizeBootstrapThread(raw);
    if (!next) return null;
    const prev = existingById.get(next.id);
    // A response already in flight must not undo an SSE or POST receipt,
    // including a correction that shares the original timestamp.
    if (prev && bootUpdates?.has(next.id) && !olderSnapshot(prev, next)) return prev;
    if (preserveActive && next.turnsLoaded === false) {
      if (prev && prev.turnsLoaded !== false && prev.updatedAt === next.updatedAt && threadTurnCount(prev) === threadTurnCount(next)) {
        return { ...next, turns: prev.turns, hasMoreTurns: prev.hasMoreTurns, liveRun: prev.liveRun ?? next.liveRun, workflow: prev.workflow ?? next.workflow, turnsLoaded: true };
      }
    }
    return next;
  }).filter(Boolean);
  if (bootUpdates?.size) {
    const ids = new Set(state.threads.map(t => t.id));
    for (const id of bootUpdates) {
      if (!ids.has(id) && existingById.has(id)) state.threads.unshift(existingById.get(id));
    }
  }
  state.quotas = data.quotas;
  state.buildInfo = data.buildInfo || null;
  if ($("claude-pool-btn")) $("claude-pool-btn").hidden=!state.buildInfo?.claudePool;
  if (data.wallpaperCatalogVersion) {
    window.__maWallpaperCatalogVer = `2.8.96:${data.wallpaperCatalogVersion}`;
  }
  if (Object.prototype.hasOwnProperty.call(data, "wallpaper")) {
    const wp = data.wallpaper;
    if (wp && wp.url) {
      localStorage.setItem("zmy-wallpaper-url", wp.url);
      localStorage.setItem("zmy-wallpaper-title", wp.title || "");
      if (typeof wp.nextIdx === "number") localStorage.setItem("zmy-wallpaper-idx", String(wp.nextIdx));
      if (typeof window.__applyWallpaper === "function") {
        window.__applyWallpaper(wp.url, wp.title || "", { defer: true });
      }
    } else if (wp === null) {
      localStorage.removeItem("zmy-wallpaper-url");
      localStorage.removeItem("zmy-wallpaper-title");
      if (typeof window.__applyWallpaper === "function") {
        window.__applyWallpaper("");
      }
    }
  }
  if (!preserveActive || !state.workspaces.some((w) => w.id === state.activeWorkspaceId)) {
    state.activeWorkspaceId = state.workspaces[0]?.id || null;
  }
  const lostActive = state.activeThreadId && !state.threads.some(t => t.id === state.activeThreadId);
  if (!preserveActive || lostActive) {
    const mobile = isMobileViewport();
    const requested = preserveActive ? null : launchThreadId;
    state.activeThreadId = initialThreadId(state.threads, state.activeWorkspaceId, requested, mobile);
    if (mobile && !state.activeThreadId && (lostActive || requested)) {
      activateThread(null);
      setDrawerOpen(true);
    }
  }
  const active = state.threads.find((t) => t.id === state.activeThreadId) || state.threads[0];
  if (active) {
    state.selectedProvider = active.activeProvider;
    state.selectedModel = active.activeModel;
    state.selectedEffort = active.activeEffort || null;
    state.selectedServiceTier = active.activeServiceTier ?? null;
    // Instant 0ms hydration of recent turns for the active thread (background refresh still runs)
    if (active.turnsLoaded === false && (!Array.isArray(active.turns) || active.turns.length === 0)) {
      const cachedTurns = readActiveThreadCache(active.id);
      if (cachedTurns) {
        active.turns = cachedTurns;
      }
    }
  }
  if (state.activeThreadId && (!preserveActive || !userScrolledChat)) {
    pendingScrollToBottomThreadId = state.activeThreadId;
  }
  renderThreads();
  renderProviderControls();
  autoResizeComposer();
  renderMessages();
  renderQuotas();
  if (state.activeThreadId) {
    const cur = activeThread();
    if (cur && cur.turnsLoaded === false) {
      void loadThreadDetail(cur.id);
    }
  }
}

let studioLoadPromise = null;
let gitBadgeTimer = null;
async function refreshHeaderGitBadge() {
  const badge = $("header-diff-badge");
  const btn = $("header-diff-btn");
  if (!badge || !btn) return;
  try {
    const res = await fetch(appBase + "/api/git/status?view=count", { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const data = await res.json();
    const count = data.count ?? data.files?.length ?? 0;
    badge.textContent = count > 0 ? (count > 99 ? "99+" : String(count)) : "";
    $("mobile-more-badge")?.classList.toggle("hidden", count === 0);
    const menuDiffBadge = $("mobile-menu-diff-badge");
    if (menuDiffBadge) {
      menuDiffBadge.textContent = badge.textContent;
      menuDiffBadge.classList.toggle("hidden", count === 0);
    }
    btn.dataset.tooltip = count > 0
      ? `查看代码变更（${count} 个文件已修改 · ⌘⇧D）`
      : "查看代码变更 (Git Diff & Commit · ⌘⇧D)";
  } catch {}
}

function bindStudioLazyLoader() {
  const bindings = [
    [$("header-diff-btn"), "diff"],
    [$("header-terminal-btn"), "terminal"],
  ];
  const ensureLoaded = async () => {
    if (!studioLoadPromise) {
      const version = state.buildInfo?.version || "v2.8.25";
      const q = `?v=${encodeURIComponent(version)}`;
      studioLoadPromise = (async () => {
        if (!document.querySelector('link[data-studio-css="1"]')) {
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.dataset.studioCss = "1";
          link.href = `/zhimengyuan/zhimengyuan-studio/zhimengyuan-studio.css${q}`;
          document.head.appendChild(link);
        }
        await import(`/zhimengyuan/zhimengyuan-studio/zhimengyuan-studio.js${q}`);
      })().catch((err) => {
        studioLoadPromise = null;
        throw err;
      });
    }
    await studioLoadPromise;
  };
  const openTab = async (tab) => {
    try {
      await ensureLoaded();
      window.dispatchEvent(new CustomEvent("zmy-set-cwd", {detail: activeThread()?.worktreePath || ""}));
      window.dispatchEvent(new CustomEvent("zmy-open-tab", { detail: tab }));
    } catch (err) {
      showToast(`加载工具栏失败: ${err?.message || err}`);
    }
  };
  for (const [btn, tab] of bindings) {
    if (!btn) continue;
    btn.addEventListener("click", () => void openTab(tab));
  }
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      void openTab("diff");
    } else if (e.ctrlKey && e.key === "`") {
      e.preventDefault();
      void openTab("terminal");
    }
  });
  window.setTimeout(() => {
    if (!document.hidden) void refreshHeaderGitBadge();
  }, 2500);
  clearInterval(gitBadgeTimer);
  gitBadgeTimer = setInterval(() => {
    if (!document.hidden) void refreshHeaderGitBadge();
  }, 25_000);
}

function renderCompareGroupBar(thread = activeThread()) {
  const bar = $("compare-group-bar");
  window.dispatchEvent(new CustomEvent("zmy-set-cwd", { detail: thread?.worktreePath || "" }));
  if (!bar) return;
  const groupId = thread?.compareGroupId;
  if (!groupId) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  const siblings = state.threads.filter((t) => t.workspaceId === thread.workspaceId && t.compareGroupId === groupId && !t.archived);
  if (siblings.length < 2) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  bar.hidden = false;
  const label = siblings.every(s => s.compareCwdVerifiedAt) ? "目录预检通过" : "目录未核实";
  bar.innerHTML = `<button type="button" class="compare-tab" data-compare-results>对比结果</button><span class="compare-group-label">⚡ ${label}</span>` + siblings.map((s) => {
    const active = s.id === thread.id;
    const status = classifyThreadStatus(s, state.unreadThreadIds);
    const statusIcon = ["running","checking"].includes(status) ? "⏳" : status === "verified" ? "✅" : isAttentionStatus(status) ? "⚠️" : status === "idle" ? "○" : "☑️";
    const wtTag = s.worktreeBranch ? ` · ${escHtml(s.worktreeBranch.split("/").pop())}` : "";
    return `<button type="button" class="compare-tab ${active ? "is-active" : ""}" data-compare-thread-id="${escHtml(s.id)}">${statusIcon} ${escHtml(providerShortLabel(s.activeProvider))}${wtTag}</button>`;
  }).join("");
}

let comparing = false;
async function runFanoutCompare() {
  if (comparing) return;
  const origin = state.activeThreadId;
  const input = $("composer-input");
  const draft = String(input?.value || "").trim();
  const promptText = draft || window.prompt(t("输入要让 Claude 和 Codex 并行对比执行的任务："), "");
  if (!promptText || !promptText.trim()) return;
  if (hasReview(promptText) || state.quotedTurn) return showToast("批注和引用仅能发到原对话");
  let submitted = false;
  try {
    comparing = true;
    showToast("核对 Git 基准与执行器目录中。工作树不隔离数据库、端口和外部操作。", 8000);
    const created = await api("/api/threads/fanout", {
      signal: AbortSignal.timeout(60000),
      method: "POST",
      body: JSON.stringify({
        workspaceId: state.activeWorkspaceId || undefined,
        prompt: promptText.trim(),
        targets: [{ provider: "claude" }, { provider: "codex" }],
        createWorktrees: true,
      }),
    });
    const threads = Array.isArray(created.threads) ? created.threads : [];
    if (threads.length !== 2 || !created.worktreesCreated || threads.some(th => !th.compareCwdVerifiedAt)) {
      throw new Error("执行器工作目录未核实");
    }
    for (const th of threads) {
      if (!state.threads.some((x) => x.id === th.id)) {
        state.threads.unshift(th);
      }
    }
    renderThreads();
    submitted = true;
    const results = await Promise.allSettled(
      threads.map(async (th) => {
        const pending = { threadId: th.id, requestId: "fanout-" + th.compareTargetId, content: promptText.trim() };
        if (receipts.get(th.id)) throw new Error("对比任务仍待核对");
        receipts.begin(pending);
        try {
          const result = await api(`/api/threads/${encodeURIComponent(th.id)}/turns`, {
            method: "POST",
            body: JSON.stringify({
              content: promptText.trim(),
              provider: th.activeProvider,
              model: th.activeModel,
              effort: th.activeEffort,
              clientRequestId: pending.requestId,
            }),
          });
          if (result.thread) replaceThread(result.thread);
          if (receipts.get(th.id) === pending) throw new Error("对比回执待确认");
          return result;
        } catch (error) {
          if (error.status >= 400 && error.status < 500 && error.status !== 408) receipts.finish(pending);
          else pending.uncertain = true;
          throw error;
        } finally {
          if (state.activeThreadId === th.id) {
            renderMessages();
            updateRunStatus();
            watchThread();
          }
        }
      }),
    );
    const accepted = results.filter(r => r.status === "fulfilled" && r.value.accepted).length;
    if (accepted === threads.length) {
      if (origin === state.activeThreadId && String(input?.value || "").trim() === draft) {
        if (input) input.value = "";
        selectThread(threads[0].id);
      }
      showToast("两个对比任务已受理，请在对比栏查看执行状态");
    } else {
      const pending = threads.filter((_, i) => results[i].status !== "fulfilled" || !results[i].value.accepted);
      showToast(`${pending.map(t => t.compareRole).join("、")} 未确认受理，请先核对会话，避免重复发送`, 10000);
    }
  } catch (err) {
    if (submitted) return showToast("请核对各对比会话的受理状态，避免重复发送", 10000);
    showToast(`并行预检未完成，未发送任务。${err?.message || err}。可改用单引擎逐次发送。`, 10000);
  } finally {
    comparing = false;
  }
}

function bindGardenEntrances() {
  $("header-consult-btn")?.addEventListener("click", (e) => {
    if (state.activeThreadId) garden.openConsult(state.activeThreadId, e.currentTarget);
  });
}

function openInsightsFromDeepLink() {
  const { open, cleanUrl } = consumeInsightsParam(window.location.href);
  if (!open) return;
  if (cleanUrl && window.history?.replaceState) window.history.replaceState(null, "", cleanUrl);
  void garden.openInsights($("workday-open"));
}

function bindWorkspaceEnhancements() {
  bindGardenEntrances();
  const filterBar = $("thread-status-filter");
  if (filterBar) {
    filterBar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-status-filter]");
      if (!btn) return;
      state.threadStatusFilter = btn.dataset.statusFilter || "all";
      renderThreads();
    });
  }
  const compareBar = $("compare-group-bar");
  if (compareBar) {
    compareBar.addEventListener("click", (e) => {
      if (e.target.closest("[data-compare-results]")) {
        const thread = activeThread();
        if (!thread?.compareGroupId) return;
        const peers = state.threads.filter(t => t.workspaceId === thread.workspaceId && t.compareGroupId === thread.compareGroupId && !t.archived);
        return showComparison(peers, row => STATUS_LABELS[classifyThreadStatus(row)], selectThread, showSource);
      }
      const btn = e.target.closest("[data-compare-thread-id]");
      if (!btn) return;
      const tid = btn.dataset.compareThreadId;
      if (tid && tid !== state.activeThreadId) {
        selectThread(tid);
      }
    });
  }
  window.addEventListener("zmy-review-target", e => {
    e.detail.threadId = state.activeThreadId || "";
    e.detail.cwd = activeThread()?.worktreePath || "";
  });
  window.addEventListener("zmy-send-to-composer", (e) => {
    const detail = e?.detail || {};
    if (Object.hasOwn(detail,"threadId") && (detail.threadId !== (state.activeThreadId || "") || detail.cwd !== (activeThread()?.worktreePath || ""))) {
      showToast("批注目标已变化，请重新打开代码变更");
      return;
    }
    const text = String(detail.text || "").trim();
    const input = $("composer-input");
    if (!text || !input || submitting) return;
    if (state.composerCollapsed) setComposerCollapsed(false, false);
    input.value = input.value.trim() ? `${input.value}\n\n${text}` : text;
    hideSuggestBanner();
    saveCurrentDraft();
    autoResizeComposer();
    if (detail.autoFocus !== false) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    detail.accepted = true;
    updateRunStatus();
    showToast("已将 Diff 行级批注填入输入框");
  });
}

function bindReaderPosition(chat) {
  let anchor, thread, frame, intent = 0;
  function record() {
    frame = null;
    thread = state.activeThreadId;
    anchor = isChatAtBottom(chat) ? null : getChatScrollAnchor(chat);
  }
  function deferRecord() {
    if (!frame) frame = requestAnimationFrame(record);
  }
  for (const event of ["touchstart","touchmove","wheel","pointerdown","keydown"]) {
    chat.addEventListener(event, () => { intent++; anchor = null; }, {passive:true});
  }
  chat.addEventListener("scroll", deferRecord, {passive:true});
  chat.addEventListener("click", event => {
    const summary = event.target.closest("summary");
    if (!summary) return;
    const token = intent, current = state.activeThreadId;
    const mark = {anchor:summary,offset:summary.getBoundingClientRect().top};
    requestAnimationFrame(() => {
      if (current === state.activeThreadId && intent === token && summary.isConnected) restoreChatScrollAnchor(chat,mark);
      deferRecord();
    });
  }, true);
  chat.addEventListener("load", event => {
    if (!(event.target instanceof HTMLImageElement) || !anchor || state.activeThreadId !== thread || frame) return;
    restoreChatScrollAnchor(chat,anchor);
    deferRecord();
  }, true);
}

async function init() {
  bindEvents();
  bindWorkspaceEnhancements();
  bindStudioLazyLoader();
  const chatEl = $("chat-messages");
  if (chatEl) {
    // When the keyboard or a growing draft takes space, only follow an already pinned transcript.
    let previousHeight = chatEl.clientHeight;
    new ResizeObserver(() => {
      const height = chatEl.clientHeight;
      if (height < previousHeight && isMobileViewport() && $("composer-wrap").contains(document.activeElement)
          && chatEl.scrollHeight - chatEl.scrollTop - previousHeight <= 24) {
        scrollChatToBottom();
      }
      previousHeight = height;
    }).observe(chatEl);
    bindReaderPosition(chatEl);
    // A long card can replace its estimated height after the initial scroll.
    // Follow the tail only until the reader scrolls or switches conversations.
    let tailFrame = null;
    chatEl.addEventListener("contentvisibilityautostatechange", event => {
      if (event.skipped || userScrolledChat || tailFrame !== null || !event.target.matches(".msg-card")) return;
      const id = state.activeThreadId;
      tailFrame = requestAnimationFrame(() => {
        tailFrame = null;
        if (id && id === state.activeThreadId && !userScrolledChat && !isChatAtBottom(chatEl)) {
          scrollChatToBottom(true, true);
        }
      });
    }, true);
    let touchStartY = null;
    chatEl.addEventListener("wheel", markUserScroll, { passive: true });
    chatEl.addEventListener("touchstart", (event) => {
      touchStartY = event.touches?.[0]?.clientY ?? null;
    }, { passive: true });
    chatEl.addEventListener("touchmove", (event) => {
      const y = event.touches?.[0]?.clientY;
      if (touchStartY !== null && typeof y === "number" && Math.abs(y - touchStartY) > 8) {
        markUserScroll();
      }
    }, { passive: true });
    chatEl.addEventListener("touchend", () => { touchStartY = null; }, { passive: true });
    chatEl.addEventListener("touchcancel", () => { touchStartY = null; }, { passive: true });
    chatEl.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch") markUserScroll();
    }, { passive: true });
    chatEl.addEventListener("keydown", (event) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
        markUserScroll();
      }
    });
  }
  applyLayoutStates();

  // iOS-style instant launch: hydrate from local snapshot immediately (0ms),
  // then revalidate in background with automatic retry.
  let cached = readBootstrapCache();
  // Only 30 summaries are cached. Never let a partial snapshot override an explicit link.
  if (launchThreadId && !cached?.threads.some(t => t.id === launchThreadId)) {
    cached = null;
  }
  const statusEl = $("run-status");
  if (cached) {
    try {
      applyBootstrapData(cached);
      statusEl.hidden = false;
      statusEl.textContent = "已加载本地快照，正在同步最新状态…";
    } catch {
      cached = null;
      try { localStorage.removeItem(BOOTSTRAP_CACHE_KEY); } catch {}
      statusEl.hidden = false;
      statusEl.textContent = "正在连接工作台…";
    }
  } else {
    statusEl.hidden = false;
    statusEl.textContent = "正在连接工作台…";
  }

  try {
    bootUpdates = new Set();
    const data = await fetchBootstrapWithRetry(launchThreadId);
    applyBootstrapData(data, { preserveActive: Boolean(cached) });
    const saveCache = () => writeBootstrapCache({ ...data, threads: state.threads });
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(saveCache, { timeout: 1500 });
    } else {
      window.setTimeout(saveCache, 50);
    }
    // A cache banner overwrites the status DOM even when server and cache agree.
    delete statusEl.dataset.renderKey;
    updateRunStatus();
    watchThread();
    if (!isMobileViewport()) scheduleRecentThreadPrefetch();
    void refreshCatalog();
    void refreshQuotas(null, null, { silent: isMobileViewport() }).catch(() => {});
  } catch (error) {
    statusEl.hidden = false;
    statusEl.textContent = cached
      ? `同步失败（${error.message}），当前显示离线快照，请刷新重试。`
      : `加载失败：${error.message}。请刷新重试。`;
  } finally {
    bootUpdates = null;
  }
  // /zhimengyuan/?insights=1 opens 工作复盘 even if bootstrap sync failed.
  openInsightsFromDeepLink();
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  // Esc inside a native <dialog> only closes the dialog — never stops a running task.
  if (document.querySelector("dialog[open]") || e.target?.closest?.("dialog")) return;
  const paletteOpen = !$("palette-backdrop")?.classList.contains("hidden");
  const wsModalOpen = !$("ws-modal-backdrop")?.classList.contains("hidden");
  if (paletteOpen || wsModalOpen) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || (tag === "TEXTAREA" && document.activeElement.value.trim().length > 0)) return;
  const thread = activeThread();
  if (thread && runIsBusy(thread.liveRun)) {
    e.preventDefault();
    void stopActiveRun();
  }
});

// Mobile visualViewport keyboard inset + unified swipe-down dismiss + auto-hide header
initVisualViewportSync();
bindSheetSwipeDismiss(
  $("palette-modal"),
  $("palette-backdrop"),
  [$("palette-sheet-handle"), $("palette-modal")?.querySelector(".palette-input-row")],
  closePalette,
  haptic
);
bindSheetSwipeDismiss(
  $("release-modal"),
  $("release-modal-backdrop"),
  [$("release-sheet-handle"), $("release-modal")?.querySelector(".release-modal-head")],
  closeReleaseModal,
  haptic
);
initStudioDrawerSwipe(haptic);
initAutoHideHeader();

import { appBase } from "./js/deployment.js";
import { initToday } from "./js/today.js";
void init();


async function togglePinThread(thread) {
  try {
    const updated = await api(`/api/threads/${thread.id}`, {
      method: "PATCH",
      body: JSON.stringify({ pinned: !thread.pinned }),
    });
    const idx = state.threads.findIndex((t) => t.id === updated.id);
    if (idx >= 0) state.threads[idx] = updated;
    renderThreads();
    showToast(updated.pinned ? "已置顶对话" : "已取消置顶");
  } catch (err) {
    showToast(`操作失败: ${err.message}`);
  }
}

function startInlineRename(thread, titleEl) {
  if (!thread || !titleEl || titleEl.querySelector(".thread-rename-input")) return;
  const originalTitle = thread.title || "";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "thread-rename-input";
  input.value = originalTitle;
  input.maxLength = 80;
  input.setAttribute("aria-label", "重命名对话标题");

  let finished = false;
  const restore = (text) => {
    if (input.parentElement === titleEl) titleEl.textContent = text;
  };
  const commit = async () => {
    if (finished) return;
    finished = true;
    const trimmed = input.value.trim();
    if (!trimmed || trimmed === originalTitle) {
      restore(originalTitle);
      return;
    }
    input.disabled = true;
    try {
      const updated = await api(`/api/threads/${thread.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: trimmed }),
      });
      const idx = state.threads.findIndex((t) => t.id === updated.id);
      if (idx >= 0) state.threads[idx] = updated;
      restore(updated.title);
      renderThreads();
      if (state.activeThreadId === updated.id) $("thread-title").textContent = updated.title;
      showToast("对话标题已更新");
    } catch (err) {
      restore(originalTitle);
      showToast(`重命名失败: ${err.message}`);
    }
  };
  const cancel = () => {
    if (finished) return;
    finished = true;
    restore(originalTitle);
  };

  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("dblclick", (e) => e.stopPropagation());
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });
  input.addEventListener("blur", () => {
    void commit();
  });

  titleEl.textContent = "";
  titleEl.appendChild(input);
  input.focus();
  input.select();
}

function renderQuoteBar() {
  const bar = $("composer-quote-bar");
  if (!bar) return;
  if (!state.quotedTurn) {
    bar.classList.add("hidden");
    bar.replaceChildren();
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = `
    <div class="composer-quote-content">
      <span class="composer-quote-meta"></span>
      <span class="composer-quote-preview"></span>
    </div>
    <button type="button" class="composer-quote-clear" data-tooltip="取消引用" aria-label="取消引用">✕</button>
  `;
  bar.querySelector(".composer-quote-meta").textContent = `引用 · ${state.quotedTurn.roleLabel || state.quotedTurn.role}`;
  bar.querySelector(".composer-quote-preview").textContent = state.quotedTurn.preview;
  const preview = document.createElement("button");
  preview.type = "button";
  preview.className = "garden-btn is-link";
  preview.textContent = `交接预览 · ${state.quotedTurn.content.length} 字`;
  preview.addEventListener("click", () => showHandoff(api,state.activeThreadId,state.selectedProvider,state.selectedModel,state.quotedTurn));
  bar.insertBefore(preview,bar.lastElementChild);
  bar.querySelector(".composer-quote-clear").addEventListener("click", clearQuotedTurn);
}

function setQuotedTurn(turn, roleLabel) {
  if (!turn.content?.trim() || turn.content.length > 60000) return showToast("请选择 60,000 字以内的原文");
  if (state.composerMode !== "normal") setComposerMode("normal");
  hideSuggestBanner();
  state.quotedTurn = {
    sha256: turn.sourceHash, threadId: state.activeThreadId,
    id: turn.id,
    role: turn.role,
    roleLabel,
    preview: compactQuotePreview(turn.content),
    content: turn.content || "",
  };
  renderQuoteBar();
  if (state.composerCollapsed) {
    setComposerCollapsed(false, true);
  } else {
    $("composer-input")?.focus();
  }
}

function clearQuotedTurn() {
  state.quotedTurn = null;
  renderQuoteBar();
}

function buildQuoteRefEl(quoted) {
  if (!quoted) return null;
  const ref = document.createElement(quoted.id ? "button" : "div");
  if (quoted.id) ref.type = "button";
  ref.className = "msg-quote-ref";
  ref.dataset.tooltip = "点击定位到原消息";
  ref.innerHTML = `
    <span class="msg-quote-ref-meta"></span>
    <span class="msg-quote-ref-text"></span>
  `;
  ref.querySelector(".msg-quote-ref-meta").textContent = `引用 · ${quoted.roleLabel || quoted.role || "历史消息"}`;
  ref.querySelector(".msg-quote-ref-text").textContent = quoted.preview || "";
  if (quoted.id) {
    ref.addEventListener("click", async () => {
      const target = document.querySelector(`.msg-card[data-turn-id="${CSS.escape(quoted.id)}"]`);
      if (!target) return showSource(state.activeThreadId,quoted.id,{previous:quoted});
      const local = threadTurns(activeThread()).find(t => t.id === quoted.id);
      const id = state.activeThreadId;
      if (!local || quoteChanged(quoted,local)) return showSource(id,quoted.id,{previous:quoted});
      if (quoted.sha256 && !local.sourceHash) {
        try {
          const {selected} = await getSource(api,id,quoted.id,state.activeWorkspaceId);
          if (state.activeThreadId !== id || !ref.isConnected) return;
          if (quoteChanged(quoted,selected) || selected.content !== local.content || !target.isConnected) {
            return showSource(id,quoted.id,{previous:quoted});
          }
        } catch (error) {
          if (id === state.activeThreadId) showToast(error.message);
          return;
        }
      }
      markUserScroll();
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("quote-highlight");
      setTimeout(() => target.classList.remove("quote-highlight"), 1400);
    });
  }
  return ref;
}

async function deleteThread(thread) {
  const ok = await showConfirmDialog({
    title: "删除对话",
    message: `确定删除对话「${thread.title}」吗？`,
    detail: "此操作不可撤销，对话记录将被永久移除。",
    confirmText: "确认删除",
    cancelText: "取消",
    tone: "danger",
  });
  if (!ok) return;
  try {
    await api(`/api/threads/${thread.id}?force=1`, { method: "DELETE" });
    state.threads = state.threads.filter((t) => t.id !== thread.id);
    if (state.activeThreadId === thread.id) {
      const next = state.threads.find((t) => !state.activeWorkspaceId || t.workspaceId === state.activeWorkspaceId);
      activateThread(next ? next.id : null);
    }
    renderThreads();
    renderMessages();
    showToast("已删除对话");
  } catch (err) {
    showToast(`删除失败: ${err.message}`);
  }
}

let lastAutoQuotaRefreshAt = 0;
let autoQuotaRefreshInFlight = false;
function triggerAutoQuotaRefresh(minIntervalMs = 15_000) {
  if (document.hidden || autoQuotaRefreshInFlight) return;
  const now = Date.now();
  if (now - lastAutoQuotaRefreshAt < minIntervalMs) return;
  lastAutoQuotaRefreshAt = now;
  autoQuotaRefreshInFlight = true;
  api("/api/quotas")
    .then((q) => { state.quotas = q; renderQuotas(); })
    .catch(() => {})
    .finally(() => { autoQuotaRefreshInFlight = false; });
}
setInterval(() => triggerAutoQuotaRefresh(55_000), 60_000);

let catalogRefreshInFlight = false;
async function refreshCatalog() {
  if (document.hidden || catalogRefreshInFlight) return;
  if (state.providers.length && !state.providers.some(p => !p.models.length && (!p.retryAt || p.retryAt <= Date.now()))) return;
  catalogRefreshInFlight = true;
  try {
    const { providers } = await api("/api/model-catalogs");
    if (Array.isArray(providers) && providers.length) {
      state.providers = providers;
      renderProviderControls();
      updateRunStatus();
    }
  } catch {
    // Keep the last readback and let the next visible poll retry.
  } finally {
    catalogRefreshInFlight = false;
  }
}
setInterval(refreshCatalog, 15_000);
document.addEventListener("visibilitychange", () => triggerAutoQuotaRefresh(15_000));

let lastThreadListSyncAt = 0;
let threadListSyncInFlight = false;
function triggerThreadListSync(minIntervalMs = 4_000) {
  if (document.hidden || threadListSyncInFlight || submitting) return;
  const now = Date.now();
  if (now - lastThreadListSyncAt < minIntervalMs) return;
  lastThreadListSyncAt = now;
  threadListSyncInFlight = true;
  api("/api/threads?view=summary")
    .then((res) => {
      if (!Array.isArray(res?.threads)) return;
      const beforeListSig = state.threads.map(threadFingerprint).join("\n");
      const activeId = state.activeThreadId;
      const beforeActive = activeId ? threadFingerprint(activeThread()) : "";
      const pendingId = receipts.get(activeId)?.threadId || null;
      const existingById = new Map(state.threads.map((t) => [t.id, t]));
      let activeNeedsRefresh = false;
      const merged = res.threads.map((rawRemote) => {
        const remote = normalizeBootstrapThread(rawRemote);
        if (!remote) return null;
        if (pendingId && remote.id === pendingId) {
          const local = existingById.get(pendingId);
          if (local) return local;
        }
        const local = existingById.get(remote.id);
        if (olderSnapshot(remote, local)) return local;
        if (local && local.turnsLoaded !== false) {
          const changed =
            threadTurnCount(remote) !== threadTurnCount(local) ||
            (remote.updatedAt || "") !== (local.updatedAt || "") ||
            (remote.liveRun?.status || "") !== (local.liveRun?.status || "") ||
            (remote.liveRun?.turnId || "") !== (local.liveRun?.turnId || "") ||
            (remote.liveRun?.checkedAt || "") !== (local.liveRun?.checkedAt || "") ||
            (remote.workflow?.status || "") !== (local.workflow?.status || "");
          if (!changed) {
            return { ...remote, turns: local.turns, hasMoreTurns: local.hasMoreTurns, liveRun: local.liveRun ?? remote.liveRun, workflow: local.workflow ?? remote.workflow, turnsLoaded: true };
          }
          if (remote.id === activeId) {
            activeNeedsRefresh = true;
            return { ...remote, turns: local.turns, hasMoreTurns: local.hasMoreTurns, liveRun: local.liveRun ?? remote.liveRun, workflow: local.workflow ?? remote.workflow, turnsLoaded: true };
          }
        }
        return remote;
      }).filter(Boolean);
      // Keep any local unsaved draft thread not yet on server
      if (pendingId && !merged.some((t) => t.id === pendingId)) {
        const local = existingById.get(pendingId);
        if (local) merged.unshift(local);
      }
      state.threads = merged;
      const afterListSig = state.threads.map(threadFingerprint).join("\n");
      if (beforeListSig !== afterListSig) {
        renderThreads();
      }
      if (activeId) {
        const current = activeThread();
        const afterActive = current ? threadFingerprint(current) : "";
        if (activeNeedsRefresh) {
          void loadThreadDetail(activeId);
        } else if (afterActive && beforeActive !== afterActive) {
          renderMessages();
          if (runIsBusy(current.liveRun)) watchThread();
        }
      }
    })
    .catch(() => {})
    .finally(() => { threadListSyncInFlight = false; });
}
setInterval(() => {
  if (!sseConnected) triggerThreadListSync(4_000);
}, 5_000);
setInterval(() => {
  if (sseConnected) triggerThreadListSync(25_000);
}, 30_000);
let lastHiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    lastHiddenAt = Date.now();
    return;
  }
  const hiddenDuration = lastHiddenAt ? Date.now() - lastHiddenAt : 0;
  lastHiddenAt = 0;
  if (hiddenDuration >= 30_000 || !sseConnected || !sseSource || sseSource.readyState !== EventSource.OPEN) {
    reconnectEventStream(true);
  }
  if (receipts.get(state.activeThreadId)?.uncertain) {
    watchThread(true);
  }
  triggerThreadListSync(1_500);
});
window.addEventListener("online", () => {
  reconnectEventStream(true);
  if (receipts.get(state.activeThreadId)?.uncertain) {
    watchThread(true);
  }
  triggerThreadListSync(1_500);
});
connectEventStream();


(() => {
  const fileInput = $("file-upload-input");
  const uploadBtn = $("upload-file-btn");
  const composerCard = document.querySelector(".composer-card");
  uploadBtn?.addEventListener("click", () => {
    if (activeUploadState) {
      cancelActiveUpload();
      return;
    }
    fileInput?.click();
  });
  fileInput?.addEventListener("change", (e) => {
    void uploadFiles(e.target.files);
    e.target.value = "";
  });
  $("composer-input")?.addEventListener("paste", (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const files = items.filter((i) => i.kind === "file").map((i) => i.getAsFile()).filter(Boolean);
    if (files.length) {
      e.preventDefault();
      void uploadFiles(files);
    }
  });
  if (composerCard) {
    composerCard.addEventListener("dragover", (e) => {
      e.preventDefault();
      composerCard.classList.add("drag-over");
    });
    composerCard.addEventListener("dragleave", () => composerCard.classList.remove("drag-over"));
    composerCard.addEventListener("drop", (e) => {
      e.preventDefault();
      composerCard.classList.remove("drag-over");
      if (e.dataTransfer?.files?.length) void uploadFiles(e.dataTransfer.files);
    });
  }
})();


async function unarchiveThread(thread) {
  try {
    const updated = await api(`/api/threads/${thread.id}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: false }),
    });
    const idx = state.threads.findIndex((t) => t.id === updated.id);
    if (idx >= 0) state.threads[idx] = updated;
    renderThreads();
    showToast("已取消归档");
  } catch (err) {
    showToast(`取消归档失败: ${err.message}`);
  }
}

async function archiveThread(thread) {
  const ok = await showConfirmDialog({
    title: "归档对话",
    message: `确定归档对话「${thread.title}」吗？`,
    detail: "归档后将从当前列表隐藏，可在归档视图中随时恢复。",
    confirmText: "确认归档",
    cancelText: "取消",
    tone: "warning",
  });
  if (!ok) return;
  try {
    const updated = await api(`/api/threads/${thread.id}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: true }),
    });
    const idx = state.threads.findIndex((t) => t.id === updated.id);
    if (idx >= 0) state.threads[idx] = updated;
    if (state.activeThreadId === updated.id) {
      const next = state.threads.find((t) => !t.archived && (!state.activeWorkspaceId || t.workspaceId === state.activeWorkspaceId));
      activateThread(next ? next.id : null);
    }
    renderThreads();
    renderMessages();
    showToast("已归档对话");
  } catch (err) {
    showToast(`归档失败: ${err.message}`);
  }
}

initPowerInteractions({
  state,
  switchProvider,
  applyLayoutStates,
  setComposerCollapsed,
  setDrawerOpen,
  haptic,
  showToast,
});

// ── v2.12.0: Non-blocking Dual-Node Live System Telemetry HUD ──
(function initSystemHud() {
  const btn = $("system-hud-btn");
  const dot = $("system-hud-dot");
  const label = $("system-hud-label");
  const pill = $("system-hud-pill");
  const pop = $("system-hud-popover");
  if (!btn || !pop) return;

  let hudTimer = null;
  const renderHud = (d) => {
    if (!d || !d.ok) {
      if (dot) dot.className = "hud-dot is-warn";
      if (label) label.textContent = "编排服务未连接";
      if (pill) pill.textContent = "待检";
      pop.innerHTML = `<div class="hud-row"><span class="hud-row-k">编排遥测</span><span class="hud-row-v is-warn">${escHtml(d?.degraded || "暂不可达")}</span></div>`;
      return;
    }
    const allOk = d.hermes?.llmAvailable !== false && d.memory?.ok !== false && (!d.remote || d.remote.ok) && (!d.verify || d.verify.ok);
    if (dot) dot.className = `hud-dot ${allOk ? "is-ok" : "is-warn"}`;
    const tkAvail = d.remote?.memAvailMb != null ? `远端 ${(d.remote.memAvailMb / 1024).toFixed(1)}G` : "远端在线";
    const gateTxt = d.verify ? `门禁 ${d.verify.passedSuites}/${d.verify.totalSuites}` : "双节点";
    if (label) label.textContent = `${tkAvail} · ${gateTxt}`;
    if (pill) pill.textContent = d.hermes?.liveRuns > 0 ? `在途 ${d.hermes.liveRuns}` : (allOk ? "在线" : "注意");
    const rows = [
      ["Hermes", `v${d.hermes?.version || "?"} · 在途 ${d.hermes?.liveRuns ?? 0} · 护栏 ${d.hermes?.guardrailsActive ?? 0}`, "is-ok"],
      ["本地主机", d.host?.memAvailMb != null ? `可用 ${(d.host.memAvailMb / 1024).toFixed(1)}/${(d.host.memTotalMb / 1024).toFixed(1)}G · load ${d.host.load1m ?? "-"}` : "-", ""],
      ["远端节点", d.remote ? `可用 ${d.remote.memAvailMb ?? "?"}M · 盘 ${d.remote.diskPct ?? "?"}% · 活跃 ${d.remote.activeJobs ?? 0}` : "未同步", d.remote?.ok ? "is-ok" : "is-warn"],
      ["共享记忆", d.memory?.ok ? `DB ${d.memory.dbKb ?? "?"}KB · WAL ${d.memory.walKb ?? 0}KB` : "异常", d.memory?.ok ? "is-ok" : "is-err"],
      ["全栈门禁", d.verify ? `${d.verify.passedSuites}/${d.verify.totalSuites} (${d.verify.durationSec ?? "?"}s · 漂移 ${d.verify.driftCount ?? 0})` : "待运行", d.verify?.ok ? "is-ok" : "is-warn"],
    ];
    pop.innerHTML = rows
      .map(([k, v, cls]) => `<div class="hud-row"><span class="hud-row-k">${escHtml(k)}</span><span class="hud-row-v ${cls}">${escHtml(v)}</span></div>`)
      .join("");
  };

  const fetchHud = async () => {
    try {
      const data = await api("/api/system-hud");
      renderHud(data);
    } catch {
      /* keep silent on transient network error */
    }
  };

  btn.addEventListener("click", () => {
    const open = pop.classList.toggle("hidden") === false;
    btn.setAttribute("aria-expanded", String(open));
    if (open) void fetchHud();
  });

  // Lazy non-blocking refresh after initial paint
  setTimeout(() => {
    void fetchHud();
    hudTimer = setInterval(() => {
      if (!document.hidden && !pop.classList.contains("hidden")) void fetchHud();
    }, 45_000);
  }, 1800);
  window.addEventListener("beforeunload", () => { if (hudTimer) clearInterval(hudTimer); });
})();


function hideSuggestBanner() {
  document.getElementById("workflow-suggest-banner")?.remove();
}

// Tier 2: Proactive workflow suggestion for complex multi-step prompts (calls POST /api/workflows/suggest)
(() => {
  let suggestTimer = null;
  let suggestSeq = 0;
  let dismissedText = "";
  let dismissedKey = "";

  document.addEventListener("input", (ev) => {
    if (ev.target?.id !== "composer-input") return;
    const text = ev.target.value.trim();
    const key = currentDraftKey();
    const mode = state.composerMode;
    clearTimeout(suggestTimer);
    const reqSeq = ++suggestSeq;
    hideSuggestBanner();
    if (text.length < 80 || (mode === "normal" && state.autoAssist) || mode === "workflow" || hasReview(text) || state.quotedTurn ||
        (key === dismissedKey && text === dismissedText)) return;
    suggestTimer = setTimeout(async () => {
      try {
        if (mode === "normal" && state.autoAssist) return;
        const res = await api("/api/workflows/suggest", {
          method: "POST",
          body: JSON.stringify({ task: text, localOnly: true }),
        });
        if ((mode === "normal" && state.autoAssist) || !res?.suggest || reqSeq !== suggestSeq || key !== currentDraftKey() ||
            state.composerMode !== mode || ev.target.value.trim() !== text) return;
        const banner = document.createElement("div");
        banner.id = "workflow-suggest-banner";
        const steps = Array.isArray(res.steps) ? res.steps.length : 0;
        const msg = document.createElement("span");
        msg.textContent = steps
          ? `检测到复杂多步任务（建议拆为 ${steps} 步），推荐使用 Hermes 工作流执行`
          : "检测到复杂多步任务，推荐使用 Hermes 工作流执行";
        const actions = document.createElement("span");
        actions.style.cssText = "display:flex;gap:6px;flex-shrink:0;";
        const btnUse = document.createElement("button");
        btnUse.type = "button";
        btnUse.textContent = "一键转工作流";
        btnUse.style.cssText = "padding:2px 8px;border-radius:6px;border:none;background:#2563eb;color:#fff;cursor:pointer;font-size:12px;";
        btnUse.addEventListener("click", async () => {
          hideSuggestBanner();
          if (key !== currentDraftKey() || submitting || state.quotedTurn || mode !== state.composerMode ||
              text !== ev.target.value.trim() || reqSeq !== suggestSeq) return;
          try {
            const created = await api("/api/workflows", {
              method: "POST",
              body: JSON.stringify({ task: text, workspace: state?.activeWorkspace || undefined }),
            });
            if (created?.thread) {
              replaceThread(created.thread);
              activateThread(created.thread.id);
              ev.target.value = "";
              renderThreads();
              renderMessages();
              showToast("已一键升级为 Hermes 多模型工作流");
            }
          } catch (err) {
            showToast("转工作流失败：" + (err?.message || err));
          }
        });
        const btnDismiss = document.createElement("button");
        btnDismiss.type = "button";
        btnDismiss.textContent = "忽略";
        btnDismiss.style.cssText = "padding:2px 8px;border-radius:6px;border:1px solid rgba(148,163,184,0.4);background:transparent;color:inherit;cursor:pointer;font-size:12px;";
        btnDismiss.addEventListener("click", () => {
          dismissedText = text;
          dismissedKey = key;
          hideSuggestBanner();
          autoResizeComposer();
          updateRunStatus();
        });
        actions.append(btnUse, btnDismiss);
        banner.append(msg, actions);
        const context = $("composer-context");
        context.prepend(banner);
        context.scrollTop = 0;
      } catch {
        // Silent fail-open: never block normal typing
      }
    }, 1200);
  });
})();
