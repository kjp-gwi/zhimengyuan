/**
 * 执梦园 Knowledge Links 前端交互模块（零侵入独立挂载）
 * - 输入框 [[ 自动补全（上下键 / Enter / Esc）
 * - 输入框上方引用预览 Chip（显示 Token 估算，点击打开右侧 Reference Pane）
 * - 右侧 Reference Pane（Properties 标签管理、正向链接、反向链接、Obsidian .md 导出）
 */

const BASE = window.location.pathname.startsWith("/zhimengyuan") ? "/zhimengyuan" : "";

function apiUrl(path) {
  return `${BASE}${path}`;
}

function getActiveThreadId() {
  const url = new URL(window.location.href);
  const q = url.searchParams.get("thread") || url.searchParams.get("threadId");
  if (q) return q;
  const activeEl = document.querySelector("[data-thread-id].active, .thread-item.active[data-id]");
  return activeEl?.getAttribute("data-thread-id") || activeEl?.getAttribute("data-id") || "";
}

function getActiveWorkspaceId() {
  const sel = document.querySelector("#workspace-select, select[data-workspace-select]");
  return sel?.value || "";
}

function createEl(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function initKnowledgeUI() {
  const input = document.getElementById("composer-input");
  if (!input) return;

  // 1. 创建 [[ 自动补全浮层
  const suggest = createEl("div", "kn-suggest hidden");
  document.body.appendChild(suggest);

  // 2. 创建输入框上方引用 Chip 栏
  const chipBar = createEl("div", "kn-chip-bar hidden");
  input.parentNode.insertBefore(chipBar, input);

  // 3. 创建右侧 Reference Pane
  const refPane = createEl("aside", "kn-ref-pane");
  refPane.innerHTML = `
    <div class="kn-ref-header">
      <h3 id="kn-ref-title">知识关联 & 参考</h3>
      <div style="display:flex;gap:6px;">
        <button type="button" class="kn-btn" id="kn-export-md" data-tooltip="导出 Obsidian Markdown">↓ .md</button>
        <button type="button" class="kn-btn" id="kn-ref-close" aria-label="关闭">✕</button>
      </div>
    </div>
    <div class="kn-ref-body" id="kn-ref-body">
      <div style="opacity:0.7;">选择一个对话或输入 <code>[[</code> 引用历史对话。</div>
    </div>
  `;
  document.body.appendChild(refPane);

  // 4. 绑定顶栏原生「知识关联」按钮（融入现有 .header-actions，不再使用悬浮按钮）
  const headerBtn = document.getElementById("header-knowledge-btn");
  function setPaneOpen(open) {
    refPane.classList.toggle("open", open);
    headerBtn?.setAttribute("aria-expanded", open ? "true" : "false");
  }

  let suggestItems = [];
  let activeIdx = 0;
  let triggerStart = -1;
  let previewTimer = null;
  let currentRefThreadId = "";

  function hideSuggest() {
    suggest.classList.add("hidden");
    suggestItems = [];
    activeIdx = 0;
    triggerStart = -1;
  }

  function renderSuggest() {
    suggest.innerHTML = "";
    if (!suggestItems.length) {
      hideSuggest();
      return;
    }
    suggestItems.forEach((it, idx) => {
      const row = createEl("div", `kn-suggest-item${idx === activeIdx ? " active" : ""}`);
      row.appendChild(createEl("div", "kn-suggest-title", it.title));
      const meta = createEl("div", "kn-suggest-meta");
      if (it.pinned) meta.appendChild(createEl("span", "", "★ 置顶"));
      if (it.tags?.length) meta.appendChild(createEl("span", "", it.tags.map((t) => `#${t}`).join(" ")));
      row.appendChild(meta);
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        insertWikiLink(it);
      });
      suggest.appendChild(row);
    });
    const rect = input.getBoundingClientRect();
    suggest.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 340))}px`;
    suggest.style.bottom = `${Math.max(12, window.innerHeight - rect.top + 8)}px`;
    suggest.classList.remove("hidden");
  }

  function insertWikiLink(item) {
    if (triggerStart < 0) return;
    const val = input.value;
    const caret = input.selectionStart ?? val.length;
    const token = `[[thread:${item.id}|${item.title}]] `;
    input.value = val.slice(0, triggerStart) + token + val.slice(caret);
    const nextPos = triggerStart + token.length;
    input.setSelectionRange(nextPos, nextPos);
    input.focus();
    hideSuggest();
    schedulePreview();
  }

  async function querySuggest(q) {
    try {
      const params = new URLSearchParams({
        q,
        workspaceId: getActiveWorkspaceId(),
        excludeThreadId: getActiveThreadId(),
        limit: "10",
      });
      const resp = await fetch(apiUrl(`/api/knowledge/search?${params}`));
      if (!resp.ok) return hideSuggest();
      const data = await resp.json();
      suggestItems = data.items || [];
      activeIdx = 0;
      renderSuggest();
    } catch {
      hideSuggest();
    }
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    const text = input.value || "";
    if (!text.includes("[[")) {
      chipBar.classList.add("hidden");
      chipBar.innerHTML = "";
      return;
    }
    previewTimer = setTimeout(async () => {
      try {
        const resp = await fetch(apiUrl("/api/knowledge/context-preview"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            workspaceId: getActiveWorkspaceId(),
            currentThreadId: getActiveThreadId(),
          }),
        });
        if (!resp.ok) return;
        const data = await resp.json();
        chipBar.innerHTML = "";
        if (!data.items?.length) {
          chipBar.classList.add("hidden");
          return;
        }
        for (const it of data.items) {
          const chip = createEl("button", "kn-chip");
          chip.type = "button";
          chip.innerHTML = `<span>⇄ ${it.title}</span><span class="kn-chip-tokens">~${it.tokenEstimate}t</span>`;
          chip.dataset.tooltip = "点击在右侧参考栏预览";
          chip.addEventListener("click", () => openReferencePane(it.targetId));
          chipBar.appendChild(chip);
        }
        chipBar.classList.remove("hidden");
      } catch {
        // ignore transient preview failures
      }
    }, 260);
  }

  async function openReferencePane(threadId) {
    const id = threadId || getActiveThreadId();
    currentRefThreadId = id;
    setPaneOpen(true);
    const body = document.getElementById("kn-ref-body");
    const titleEl = document.getElementById("kn-ref-title");
    if (!id) {
      titleEl.textContent = "知识关联 & 参考";
      body.innerHTML = `<div style="opacity:0.7;">当前未选中对话，请先打开任意对话。</div>`;
      return;
    }
    body.innerHTML = `<div style="opacity:0.7;">加载中…</div>`;
    try {
      const resp = await fetch(apiUrl(`/api/knowledge/threads/${encodeURIComponent(id)}/links`));
      if (!resp.ok) throw new Error("not found");
      const data = await resp.json();
      const props = data.properties || { tags: [], status: "active", pinned: false };
      titleEl.textContent = `知识关联 · ${id.slice(0, 12)}`;
      body.innerHTML = "";

      // Properties 区
      const propSec = createEl("div");
      propSec.appendChild(createEl("div", "kn-section-title", "Properties & 标签"));
      const tagList = createEl("div", "kn-tag-list");
      for (const t of props.tags || []) tagList.appendChild(createEl("span", "kn-tag", `#${t}`));
      const addBtn = createEl("button", "kn-btn", "+ 添加标签");
      addBtn.type = "button";
      addBtn.addEventListener("click", async () => {
        const next = window.prompt("输入标签名（多个用逗号分隔）：", (props.tags || []).join(", "));
        if (next === null) return;
        const tags = next.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        await fetch(apiUrl(`/api/knowledge/threads/${encodeURIComponent(id)}/properties`), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tags }),
        });
        openReferencePane(id);
      });
      tagList.appendChild(addBtn);
      propSec.appendChild(tagList);
      body.appendChild(propSec);

      // 引用出去
      const outSec = createEl("div");
      outSec.appendChild(createEl("div", "kn-section-title", `引用出去 (${data.outlinks?.length || 0})`));
      if (!data.outlinks?.length) {
        outSec.appendChild(createEl("div", "kn-link-snippet", "暂无正向引用，可在输入框键入 [[ 引用其他对话。"));
      } else {
        for (const l of data.outlinks) {
          const item = createEl("div", "kn-link-item");
          item.appendChild(createEl("div", "", `→ ${l.title}${l.missing ? " (已删除)" : ""}`));
          if (l.snippet) item.appendChild(createEl("div", "kn-link-snippet", l.snippet));
          if (!l.missing) item.addEventListener("click", () => openReferencePane(l.targetId));
          outSec.appendChild(item);
        }
      }
      body.appendChild(outSec);

      // 反向链接
      const backSec = createEl("div");
      backSec.appendChild(createEl("div", "kn-section-title", `反向链接 · 谁引用了我 (${data.backlinks?.length || 0})`));
      if (!data.backlinks?.length) {
        backSec.appendChild(createEl("div", "kn-link-snippet", "暂无其他对话引用本对话。"));
      } else {
        for (const l of data.backlinks) {
          const item = createEl("div", "kn-link-item");
          item.appendChild(createEl("div", "", `← ${l.title}`));
          if (l.snippet) item.appendChild(createEl("div", "kn-link-snippet", l.snippet));
          if (l.turnId) {
            const source = createEl("button", "kn-btn", "查看引用原文");
            source.type = "button";
            source.addEventListener("click", event => {
              event.stopPropagation();
              window.dispatchEvent(new CustomEvent("zmy-show-source", {detail:{threadId:l.sourceId,turnId:l.turnId}}));
            });
            item.append(source);
          }
          item.addEventListener("click", () => openReferencePane(l.sourceId));
          backSec.appendChild(item);
        }
      }
      body.appendChild(backSec);
    } catch {
      body.innerHTML = `<div style="opacity:0.7;">无法加载该对话的知识关联。</div>`;
    }
  }

  input.addEventListener("input", () => {
    schedulePreview();
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, caret);
    const idx = before.lastIndexOf("[[");
    if (idx < 0 || before.slice(idx).includes("]]") || before.slice(idx).includes("\n")) {
      hideSuggest();
      return;
    }
    triggerStart = idx;
    querySuggest(before.slice(idx + 2));
  });

  input.addEventListener("keydown", (e) => {
    if (suggest.classList.contains("hidden") || !suggestItems.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % suggestItems.length;
      renderSuggest();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + suggestItems.length) % suggestItems.length;
      renderSuggest();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      insertWikiLink(suggestItems[activeIdx]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      hideSuggest();
    }
  });

  document.getElementById("kn-ref-close")?.addEventListener("click", () => setPaneOpen(false));
  document.getElementById("kn-export-md")?.addEventListener("click", () => {
    const id = currentRefThreadId || getActiveThreadId();
    if (!id) return;
    window.open(apiUrl(`/api/export/obsidian?threadId=${encodeURIComponent(id)}`), "_blank");
  });
  headerBtn?.addEventListener("click", () => {
    if (refPane.classList.contains("open")) setPaneOpen(false);
    else openReferencePane(getActiveThreadId());
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!suggest.classList.contains("hidden")) {
        hideSuggest();
      } else if (refPane.classList.contains("open")) {
        setPaneOpen(false);
      }
    } else if (e.altKey && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      if (refPane.classList.contains("open")) setPaneOpen(false);
      else openReferencePane(getActiveThreadId());
    }
  });

  // 5. 自动增强 Obsidian 语义 Callout 折叠块（> [!summary|tip|warning|danger|decision|note]）
  const CALLOUT_LABELS = {
    summary: "◈ 摘要",
    tip: "✦ 提示",
    warning: "▲ 风险提示",
    danger: "✕ 重要警示",
    decision: "◆ 决策记录",
    note: "▪ 说明",
  };
  function enhanceCallouts(root) {
    if (!root || !root.querySelectorAll) return;
    const quotes = root.querySelectorAll("blockquote:not([data-kn-callout])");
    for (const bq of quotes) {
      bq.setAttribute("data-kn-callout", "1");
      const firstP = bq.querySelector("p");
      if (!firstP) continue;
      const m = firstP.textContent.trim().match(/^\[!(summary|tip|warning|danger|decision|note)\]([+-])?\s*(.*)$/i);
      if (!m) continue;
      const type = m[1].toLowerCase();
      const collapsed = m[2] === "-";
      const title = m[3]?.trim() || CALLOUT_LABELS[type] || type;
      const details = createEl("details", "kn-callout");
      details.setAttribute("data-callout", type);
      if (!collapsed) details.open = true;
      details.appendChild(createEl("summary", "", title));
      const body = createEl("div", "kn-callout-body");
      firstP.remove();
      while (bq.firstChild) body.appendChild(bq.firstChild);
      details.appendChild(body);
      bq.replaceWith(details);
    }
  }
  const obs = new MutationObserver((mutations) => {
    for (const mut of mutations) {
      for (const node of mut.addedNodes) {
        if (node.nodeType === 1) enhanceCallouts(node);
      }
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  enhanceCallouts(document.body);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initKnowledgeUI);
} else {
  initKnowledgeUI();
}
