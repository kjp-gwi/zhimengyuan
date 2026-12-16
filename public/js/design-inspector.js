/**
 * Lightweight Web Design Mode Inspector (ORCA-inspired).
 * - In-page element picker: hover highlights element, click injects selector + computed styles into composer.
 * - Bookmarklet generator: copy a one-liner to inspect external dev pages and paste into WebUI.
 */

export function buildElementSelector(el) {
  if (!el || el.nodeType !== 1) return "";
  if (el.id) return `#${el.id}`;
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && parts.length < 4) {
    let seg = cur.tagName.toLowerCase();
    if (cur.id) {
      parts.unshift(`#${cur.id}`);
      break;
    }
    const classes = Array.from(cur.classList || [])
      .filter((c) => c && !c.startsWith("design-inspect"))
      .slice(0, 2);
    if (classes.length) seg += "." + classes.join(".");
    parts.unshift(seg);
    cur = cur.parentElement;
  }
  return parts.join(" > ");
}

export function describeElementForPrompt(el) {
  const selector = buildElementSelector(el);
  const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
  const cs = typeof window !== "undefined" && window.getComputedStyle ? window.getComputedStyle(el) : null;
  const text = String(el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const styleSummary = cs
    ? `color=${cs.color}; bg=${cs.backgroundColor}; font=${cs.fontSize}/${cs.fontWeight}; padding=${cs.padding}; radius=${cs.borderRadius}`
    : "";
  return [
    `[Design Mode 选中元素]`,
    `- 选择器: \`${selector}\``,
    `- 尺寸: ${Math.round(rect.width)}×${Math.round(rect.height)}px`,
    styleSummary ? `- 样式: ${styleSummary}` : "",
    text ? `- 文本: "${text}"` : "",
    `请帮我调整这个元素的样式/布局：`,
  ].filter(Boolean).join("\n");
}

export function getExternalBookmarkletCode() {
  return `javascript:(()=>{const h=e=>{e.preventDefault();e.stopPropagation();document.removeEventListener('click',h,true);const t=e.target,cs=getComputedStyle(t),r=t.getBoundingClientRect(),s=t.id?'#'+t.id:t.tagName.toLowerCase()+(t.className&&typeof t.className==='string'?'.'+t.className.trim().split(/\\s+/).slice(0,2).join('.'):'');const txt='[Design Mode 选中元素]\\n- 页面: '+location.href+'\\n- 选择器: \`'+s+'\`\\n- 尺寸: '+Math.round(r.width)+'x'+Math.round(r.height)+'px\\n- 样式: color='+cs.color+'; bg='+cs.backgroundColor+'; font='+cs.fontSize+'/'+cs.fontWeight+'; padding='+cs.padding+'\\n- 文本: \"'+(t.innerText||'').trim().replace(/\\s+/g,' ').slice(0,80)+'\"\\n请帮我调整这个元素：';navigator.clipboard.writeText(txt).then(()=>alert('已复制元素信息，请粘贴到 zhimengyuan WebUI 输入框'));};document.addEventListener('click',h,true);alert('Design Mode 已开启：请点击页面上任意元素');})();`;
}

let activeCleanup = null;

export function isDesignInspectActive() {
  return Boolean(activeCleanup);
}

export function stopDesignInspect() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

export function startDesignInspect({ onPick, onCancel } = {}) {
  stopDesignInspect();
  const overlay = document.createElement("div");
  overlay.className = "design-inspect-overlay";
  overlay.style.cssText =
    "position:fixed;pointer-events:none;z-index:99999;border:2px solid #38bdf8;background:rgba(56,189,248,0.14);border-radius:4px;transition:all 60ms ease;display:none;";
  const label = document.createElement("div");
  label.className = "design-inspect-label";
  label.style.cssText =
    "position:fixed;pointer-events:none;z-index:100000;background:#0f172a;color:#e0f2fe;font:11px/1.3 ui-monospace,monospace;padding:3px 7px;border-radius:4px;border:1px solid #38bdf8;display:none;";
  document.body.appendChild(overlay);
  document.body.appendChild(label);

  const onMove = (e) => {
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target === overlay || target === label) return;
    const rect = target.getBoundingClientRect();
    overlay.style.display = "block";
    overlay.style.left = `${rect.left}px`;
    overlay.style.top = `${rect.top}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    label.style.display = "block";
    label.textContent = `${buildElementSelector(target)} (${Math.round(rect.width)}×${Math.round(rect.height)})`;
    label.style.left = `${Math.max(6, Math.min(window.innerWidth - 220, rect.left))}px`;
    label.style.top = `${Math.max(6, rect.top - 24)}px`;
  };

  const onClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const target = document.elementFromPoint(e.clientX, e.clientY);
    stopDesignInspect();
    if (target && typeof onPick === "function") {
      onPick(describeElementForPrompt(target), target);
    }
  };

  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      stopDesignInspect();
      if (typeof onCancel === "function") onCancel();
    }
  };

  let rafId = 0;
  let listenersAttached = false;
  rafId = requestAnimationFrame(() => {
    listenersAttached = true;
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
  });

  activeCleanup = () => {
    if (rafId) cancelAnimationFrame(rafId);
    if (listenersAttached) {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
    }
    overlay.remove();
    label.remove();
  };
}
