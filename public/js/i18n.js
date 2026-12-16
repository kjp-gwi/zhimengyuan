import { burstNeon } from './pointer-fx.js';
import { messages } from './i18n-catalog.js';

export const LANGUAGE_KEY = 'zmy-language';
let language = 'zh';
try { language = globalThis.localStorage?.getItem(LANGUAGE_KEY) === 'en' ? 'en' : 'zh'; } catch { /* Storage may be disabled. */ }
export const getLanguage = () => language;
export const getLocale = () => language === 'en' ? 'en-US' : 'zh-CN';
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phrases = new RegExp(Object.keys(messages).filter(key => key.length >= 2).sort((a, b) => b.length - a.length).map(escapeRegExp).join('|'), 'gu');

/** Translate presentation strings only. Never use translated values in requests or storage. */
export function t(source, params = {}) {
  const raw = String(source ?? '');
  let result = language === 'en'
    ? (messages[raw.trim()] ? raw.replace(raw.trim(), messages[raw.trim()]) : raw.replace(phrases, key => messages[key]))
    : raw;
  return result.replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(params, key) ? String(params[key]) : match);
}

// These are presentation strings assembled from quota snapshots, not catalog keys.
// Keep the original Chinese values for live refreshes and switching back to Chinese.
function quotaEnglish(source) {
  const expiry = source.match(/^订阅到期 (\d{4}-\d{2}-\d{2})（剩余 (\d+) 天，(自动获取|手动设置)，点击修改）$/);
  if (expiry) {
    const [, date, days, mode] = expiry;
    return `Expires ${date} · ${days} ${days === '1' ? 'day' : 'days'} left · ${mode === '自动获取' ? 'Automatic' : 'Manual'} · Click to edit`;
  }
  const past = source.match(/^订阅(?:已于 (\S+) 到期|今日到期 (\S+))（(自动获取|手动设置)，点击修改）$/);
  if (past) return `${past[1] ? 'Expired ' + past[1] : 'Expires today ' + past[2]} · ${past[3] === '自动获取' ? 'Automatic' : 'Manual'} · Click to edit`;
  return t(source
    .replace(/^采样时间 /, 'Sampled at ')
    .replace(/采样异常：/g, 'Sampling error: ')
    .replace(/周剩\s*([\d.]+%)/g, 'Week $1')
    .replace(/剩\s*([\d.]+%)/g, '$1 left')
    .replace(/^到期 (\d[\d-]*)$/, 'Exp. $1')
    .replace(/^\+到期日$/, '+ Expiry')
    .replace(/^今日到期$/, 'Due today')
    .replace(/当前 AGY 账号需要 Google 验证/g, 'Google verification required')
    .replace(/当前 AGY 账号暂无额度数据/g, 'No AGY quota data')
    .replace(/周窗口/g, 'Weekly')
    .replace(/当前窗口/g, 'Current period')
    .replace(/即将重置/g, 'Reset soon')
    .replace(/未获取到数据/g, 'No data')
    .replace(/暂不可用/g, 'Unavailable')
    .replace(/缓存/g, 'Cached'));
}

// Original source and last rendered value are kept separately, so rerenders and zh→en→zh
// never translate a translation or overwrite a new status with an old one.
const originals = new WeakMap();
const attributes = ['placeholder', 'aria-label', 'alt', 'data-tooltip', 'data-i18n-tooltip'];
const contentSelector = '[data-i18n-ignore], [translate="no"], script, style, pre, code, textarea, [contenteditable], .msg-body, .thread-item-title, .thread-item-snippet, #thread-title, .composer-queue-text, .composer-quote-preview, .garden-opinion-text, .attachment-chip, .sheet-model-name, .sheet-model-id, .garden-list li, .zmy-card-sub, .zmy-card-title, .zmy-file-chip span, .zmy-diff-note > span';
let observer;
let refreshTooltip = () => {};
const explicitHints = new WeakMap();
function renderValue(node, slot, read, write) {
  const current = read();
  let slots = originals.get(node);
  if (!slots) { slots = new Map(); originals.set(node, slots); }
  let record = slots.get(slot);
  if (!record || current !== record.rendered) record = { source: current, rendered: current };
  const el = node.nodeType === 3 ? node.parentElement : node;
  const next = language === 'en' && /\p{Script=Han}/u.test(record.source) && el?.closest('#quota-list')
    ? quotaEnglish(record.source) : t(record.source);
  if (current !== next) write(next);
  record.rendered = next;
  slots.set(slot, record);
}
function prepareElement(el) {
  if (el.matches('[data-ui-tooltip], [data-tooltip-description]')) return;
  // Text protection and UI hints are independent. On data-bearing elements only
  // complete catalog hints are UI; filenames and other literal metadata stay intact.
  const content = el.closest(contentSelector);
  const control = el.matches('button, select, input, textarea, [role="button"], .zmy-diff-line');
  if (el.hasAttribute('title') && isIconButton(el)) {
    el.setAttribute('data-tooltip', el.getAttribute('title'));
    el.removeAttribute('title');
  }
  for (const attr of attributes) {
    if (!el.hasAttribute(attr)) continue;
    const current = el.getAttribute(attr);
    const record = originals.get(el)?.get(attr);
    const source = record && current === record.rendered ? record.source : current;
    const literalMetadata = !control && el.closest('.attachment-chip, .zmy-file-chip, [data-i18n-literal-attributes]');
    if (!literalMetadata && (!content || control || Object.hasOwn(messages, source.trim()))) {
      renderValue(el, attr, () => el.getAttribute(attr), value => el.setAttribute(attr, value));
    }
  }
  if (el.hasAttribute('data-i18n') && !el.closest('[data-i18n-ignore], [translate="no"]')) {
    const source = el.getAttribute('data-i18n');
    const next = t(source);
    if (el.textContent !== next) el.textContent = next;
  }
  if (hasHint(el)) bindDescription(el);
}
const descriptions = new Map();
let descriptionId = 0;
// Only explicit supplemental hints or named icon buttons qualify.
function isIconButton(el) {
  if (!el.matches('button, [role="button"]')) return false;
  const clone = el.cloneNode(true);
  clone.querySelectorAll('svg, [aria-hidden="true"], .visually-hidden').forEach(node => node.remove());
  return !/[\p{L}\p{N}]/u.test(clone.textContent);
}
function hasHint(el) {
  return explicitHints.has(el) || el.matches('[data-tooltip], [data-i18n-tooltip]')
    || (isIconButton(el) && Boolean(el.getAttribute('aria-label') || el.getAttribute('title')));
}
function hintFor(el) {
  const explicit = explicitHints.get(el);
  if (explicit) return explicit[language === 'en' ? 1 : 0];
  if (el.hasAttribute('data-i18n-tooltip')) return t(originals.get(el)?.get('data-i18n-tooltip')?.source || el.dataset.i18nTooltip);
  if (el.hasAttribute('data-tooltip')) return el.dataset.tooltip;
  const label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent.trim().replace(/\s+/g, ' ');
  if (label && !/^[\p{P}\p{S}\d\s]+$/u.test(label)) return label;
  return '';
}
function bindDescription(el) {
  let description = descriptions.get(el);
  if (!description) {
    description = document.createElement('span');
    description.id = `ui-hint-${++descriptionId}`;
    description.className = 'visually-hidden';
    description.dataset.tooltipDescription = '';
    description.hidden = true;
    document.body.append(description);
    descriptions.set(el, description);
    // Append our description without replacing existing relationships.
    const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    el.setAttribute('aria-describedby', [...ids, description.id].join(' '));
  }
  const hint = hintFor(el);
  if (description.textContent !== hint) description.textContent = hint;
  if (!el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.textContent.trim() && el.matches('button')) el.setAttribute('aria-labelledby', description.id);
}
function cleanDescriptions() {
  for (const [el, description] of descriptions) if (!el.isConnected || !hasHint(el)) {
    const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== description.id);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
    if (el.getAttribute('aria-labelledby') === description.id) el.removeAttribute('aria-labelledby');
    description.remove(); descriptions.delete(el);
  }
}
export function translateUI(root = document.body) {
  if (!root) return;
  if (root.nodeType === 3) {
    const parent = root.parentElement;
    const chrome = parent?.closest('.md-copy, .md-code-head, .md-code-expand-btn');
    if (parent && (chrome || !parent.closest(contentSelector + ', [data-ui-tooltip], [data-tooltip-description]'))) {
      renderValue(root, 'text', () => root.data, value => { root.data = value; });
    }
    return;
  }
  if (root.nodeType !== 1 || root.matches('[data-ui-tooltip], [data-tooltip-description], script, style')) return;
  prepareElement(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.nodeType === 1 && node.matches('script, style, [data-ui-tooltip], [data-tooltip-description]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  while (walker.nextNode()) {
    if (walker.currentNode.nodeType === 1) prepareElement(walker.currentNode);
    else translateUI(walker.currentNode);
  }
}
export function setLanguage(value) {
  language = value === 'en' ? 'en' : 'zh';
  try { localStorage.setItem(LANGUAGE_KEY, language); } catch { /* Switching still works without persistence. */ }
  if (typeof document === 'undefined') return;
  document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
  const button = document.getElementById('language-toggle-btn');
  if (button) {
    button.dataset.i18nIgnore = '';
    button.textContent = language === 'en' ? 'ZH' : 'EN';
    explicitHints.set(button, ['切换界面语言为英文', 'Switch the interface to Chinese']);
    button.setAttribute('aria-label', language === 'en' ? 'Switch to Chinese' : '切换为英文');
    button.setAttribute('aria-pressed', String(language === 'en'));
  }
  translateUI();
  // Head title is deliberately outside the body observer.
  refreshTooltip();
  document.dispatchEvent(new CustomEvent('languagechange', { detail: { language } }));
}

function initTooltips() {
  const bubble = document.createElement('div');
  bubble.className = 'ui-tooltip';
  bubble.dataset.uiTooltip = '';
  bubble.setAttribute('role', 'tooltip');
  bubble.setAttribute('popover', 'hint');
  bubble.hidden = true;
  const badge = document.createElement('span'); badge.className = 'tt-badge';
  const body = document.createElement('span'); body.className = 'tt-body';
  const corners = document.createElement('span'); corners.className = 'tt-corners'; corners.setAttribute('aria-hidden', 'true');
  bubble.append(badge, body, corners);
  function render(el) {
    const type = el.matches('[role="tab"], a, .rail-btn') ? '导航'
      : el.closest('#terminal-panel, .zhimengyuan-studio, .zmy-drawer, #file-panel') ? '工具' : '操作';
    if (badge.textContent !== t(type)) badge.textContent = t(type);
    const hint = hintFor(el);
    if (body.textContent !== hint) body.textContent = hint;
  }
  document.body.append(bubble);
  const hasPopover = typeof bubble.showPopover === 'function';
  let active, hovered, focused, showTimer, hideTimer;
  let touchInput = false;
  function hide() {
    clearTimeout(showTimer); clearTimeout(hideTimer);
    if (hasPopover && bubble.matches(':popover-open')) bubble.hidePopover();
    bubble.hidden = true; active = null;
  }
  function position() {
    if (!active?.isConnected) { hide(); return; }
    const rect = active.getBoundingClientRect();
    const box = { width: bubble.offsetWidth, height: bubble.offsetHeight };
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    bubble.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - box.width / 2, width - box.width - 8))}px`;
    const below = rect.bottom + 8;
    bubble.style.top = `${Math.max(8, Math.min(below + box.height <= height - 8 ? below : rect.top - box.height - 8, height - box.height - 8))}px`;
  }
  function show(el, delay = 260) {
    clearTimeout(hideTimer); clearTimeout(showTimer);
    if (active === el && !bubble.hidden) return;
    showTimer = setTimeout(() => {
      if (!el.isConnected) return;
      hide(); active = el;
      render(el);
      if (!hasPopover) (el.closest('dialog[open]') || document.body).append(bubble);
      bubble.hidden = false;
      if (hasPopover) bubble.showPopover();
      position();
      const box = bubble.getBoundingClientRect();
      burstNeon(box.left + box.width / 2, box.top + box.height / 2, 8);
    }, delay);
  }
  const trigger = (target, focus = false) => {
    if (!(target instanceof Element)) return null;
    if (focus && target.closest('textarea, input, [contenteditable], .xterm')) return null;
    const el = target.closest('button, select, input, [role="button"], [role="tab"], summary, [data-tooltip], [data-i18n-tooltip]');
    return el && hasHint(el) ? el : null;
  };
  function leave() {
    clearTimeout(showTimer);
    hideTimer = setTimeout(() => {
      if (bubble.matches(':hover')) return;
      if (focused?.isConnected) show(focused, 0);
      else hide();
    }, 160);
  }
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch' || bubble.contains(e.target)) return;
    const el = trigger(e.target);
    if (el === hovered) return;
    hovered = el;
    if (el) show(el); else leave();
  });
  document.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    if (active) {
      const box = bubble.getBoundingClientRect();
      bubble.style.setProperty('--tt-mx', `${e.clientX - box.left}px`);
      bubble.style.setProperty('--tt-my', `${e.clientY - box.top}px`);
    }
  });
  document.addEventListener('pointerout', e => {
    if (e.pointerType === 'touch') return;
    const next = trigger(e.relatedTarget);
    if (next !== hovered && !bubble.contains(e.relatedTarget)) { hovered = null; leave(); }
  });
  bubble.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  bubble.addEventListener('pointerleave', () => { if (hovered) show(hovered, 0); else leave(); });
  // A tap can focus the button after pointerup, even when the drawer has moved.
  document.addEventListener('focusin', e => {
    focused = touchInput ? null : trigger(e.target, true);
    if (focused) show(focused, 0); else hide();
  });
  document.addEventListener('focusout', () => { focused = null; leave(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') hide();
    else if (e.key === 'Tab' || e.key.startsWith('Arrow')) touchInput = false;
  }, true);
  document.addEventListener('pointerdown', e => {
    touchInput = e.pointerType === 'touch';
    if (touchInput) hovered = focused = null;
    if (touchInput || !bubble.contains(e.target)) hide();
  }, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
  refreshTooltip = () => { if (active) { if (!hasHint(active)) hide(); else { render(active); position(); } } };
}

export function initI18n() {
  if (observer) return;
  initTooltips();
  document.getElementById('language-toggle-btn')?.addEventListener('click', () => setLanguage(language === 'zh' ? 'en' : 'zh'));
  setLanguage(language);
  observer = new MutationObserver(records => {
    // Disconnect while presenting translations; our own mutations cannot form a loop.
    observer.disconnect();
    const roots = new Set();
    for (const record of records) {
      if (record.type === 'childList') for (const node of record.addedNodes) roots.add(node);
      else roots.add(record.target);
    }
    for (const root of roots) if (root.isConnected) translateUI(root);
    cleanDescriptions(); refreshTooltip(); observe();
  });
  function observe() {
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', ...attributes] });
  }
  observe();
  window.addEventListener('storage', event => { if (event.key === LANGUAGE_KEY) setLanguage(event.newValue); });
}
