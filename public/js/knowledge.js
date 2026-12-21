/**
 * 执梦园 Knowledge Links 前端交互模块（零侵入独立挂载）
 * - 输入框 [[ 自动补全（上下键 / Enter / Esc）
 * - 输入框上方引用预览 Chip（显示 Token 估算，点击打开右侧 Reference Pane）
 * - 右侧 Reference Pane（Properties 标签管理、正向链接、反向链接、Obsidian .md 导出）
 */

import { appBase } from "./deployment.js";
import { api } from "./api.js";

const apiUrl = path => appBase + path;
const getActiveThreadId = () => document.getElementById("thread-title")?.dataset.threadId || "";
const getActiveWorkspaceId = () => document.getElementById("thread-title")?.dataset.workspaceId || "";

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
  refPane.inert = true;
  function setPaneOpen(open) {
    if (!open) paneOwner = null;
    refPane.inert = !open;
    refPane.classList.toggle("open", open);
    headerBtn?.setAttribute("aria-expanded", open ? "true" : "false");
  }

  let suggestItems = [];
  let activeIdx = 0;
  let triggerStart = -1;
  let previewTimer, previewKey, paneOwner;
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
    input.dispatchEvent(new Event("input",{bubbles:true}));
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

  input.addEventListener("zmy-draft", () => queueMicrotask(schedulePreview));
  function schedulePreview() {
    const text = input.value, owner = getActiveThreadId(), workspaceId = getActiveWorkspaceId();
    if (paneOwner && (paneOwner.active !== owner || paneOwner.workspaceId !== workspaceId)) setPaneOpen(false);
    const key = JSON.stringify({text,workspaceId,currentThreadId:owner});
    if (key === previewKey) return;
    previewKey = key;
    clearTimeout(previewTimer);
    chipBar.replaceChildren();
    chipBar.classList.add("hidden");
    if (!text.includes("[[") || !workspaceId) return;
    previewTimer = setTimeout(async () => {
      try {
        const data = await api("/api/knowledge/context-preview", {method:"POST",body:key});
        if (key !== previewKey || !data.items?.length) return;
        for (const it of data.items) {
          const chip = createEl("button", "kn-chip");
          chip.type = "button";
          const name = it.decision ? `v${it.decision.version} · ${it.preview}` : it.title;
          chip.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;max-width:100%;max-height:8rem;overflow:auto";
          chip.setAttribute("data-i18n-ignore","");
          chip.append(createEl("span","","⇄ "+name),createEl("span","kn-chip-tokens",`~${it.tokenEstimate}t`));
          chip.dataset.tooltip = "点击在右侧参考栏预览";
          chip.addEventListener("click", () => openReferencePane(it.targetId));
          chipBar.appendChild(chip);
        }
        chipBar.classList.remove("hidden");
      } catch (err) {
        if (key !== previewKey) return;
        chipBar.textContent = err.status === 409 ? err.message : "引用预览失败，请重新核对";
        chipBar.classList.remove("hidden");
      }
    }, 260);
  }

  window.addEventListener("zmy-fix-decision", e => openReferencePane(e.detail.threadId, e.detail));

  function renderDecisions(body, {versions,used,users}, scope, edit) {
    const active = versions.filter(d => !d.next && d.valid);
    const label = d => `v${d.version} · ${d.title} · ${d.text}`;
    const status = createEl("div");
    status.setAttribute("role","status");
    const same = () => getActiveWorkspaceId() === scope.workspaceId && getActiveThreadId() === scope.active;
    function action(name, fn) {
      const btn = Object.assign(createEl("button","kn-btn",name),{type:"button"});
      btn.style.cssText = "min-height:2.75rem;margin:4px 4px 0 0";
      btn.addEventListener("click",fn);
      return btn;
    }
    const locate = d => action(d.sha256 ? "查看原话" : "查看引用处", () => {
      setPaneOpen(false);
      window.dispatchEvent(new CustomEvent("zmy-show-source",{detail:{threadId:d.threadId,turnId:d.turnId,query:d.sha256 && d.text}}));
    });
    if (edit) {
      const form = createEl("form"), original = createEl("textarea"), select = createEl("select");
      Object.assign(form,{method:"post",action:apiUrl("/api/knowledge/decisions")});
      form.setAttribute("aria-label","固定决定");
      Object.assign(original,{id:"kn-original",name:"original",readOnly:true,value:edit.content,rows:6});
      Object.assign(select,{id:"kn-replace",name:"replaces"});
      for (const el of [original,select]) el.style.cssText = "display:block;width:100%;min-height:2.75rem;font:inherit;font-size:1rem;color:inherit;background:var(--bg-hover);margin-block:6px 12px";
      select.add(new Option("新增独立决定",""));
      for (const d of versions.filter(d => !d.next)) select.add(new Option("取代 "+label(d),d.id));
      const submit = Object.assign(createEl("button","kn-btn","确认固定"),{type:"submit"});
      submit.style.minHeight = "2.75rem";
      const field = (el,text) => Object.assign(createEl("label","",text),{htmlFor:el.id});
      form.append(field(original,"选中原话，最多 700 字。未选时使用整条消息。"),original,
        field(select,"新增或取代已有决定"),select,submit,status);
      form.addEventListener("submit",async e => {
        e.preventDefault();
        if (!same()) { status.textContent="对话已切换，请重新选择"; return; }
        const {selectionStart:a,selectionEnd:b,value} = original;
        const start = a === b ? 0 : a, text = a === b ? value : value.slice(a,b);
        if (!text.trim() || text.length > 700) { status.textContent="请选中 1 到 700 字"; return; }
        submit.disabled = true;
        try {
          const payload = {threadId:scope.threadId,workspaceId:scope.workspaceId,turnId:edit.turnId,start,text,replaces:select.value};
          await api("/api/knowledge/decisions",{method:"POST",body:JSON.stringify(payload)});
          previewKey = null;
          schedulePreview();
          if (same() && form.isConnected && refPane.classList.contains("open")) openReferencePane(scope.threadId);
        } catch (err) { status.textContent=err.message; submit.disabled=false; }
      });
      body.append(form);
      original.focus();
      return;
    }
    const row = (text, ...buttons) => {
      const block = createEl("div");
      block.setAttribute("data-i18n-ignore","");
      block.style.overflowWrap = "anywhere";
      block.append(createEl("div","",text),...buttons);
      body.append(block);
    };
    for (const [list,title] of [[used,"本对话采用的原话"],[users,"引用过这些决定的任务"]]) {
      if (list.length) body.append(createEl("h4","kn-section-title",title));
      for (const d of list) row([d.status,label(d)].filter(Boolean).join(" · "),locate(d));
    }
    body.append(createEl("h4","kn-section-title","工作区决定"),status);
    if (!active.length) row("在消息操作中选择「固定决定」，就能在其他对话里引用原话。");
    for (const d of active) row(label(d),action("引用这段决定",() => {
      if (!same()) { status.textContent="对话已切换，请重新打开知识关联"; return; }
      input.setRangeText(`[[decision:${d.id}|决定 v${d.version}]] `,input.selectionEnd,input.selectionEnd,"end");
      input.dispatchEvent(new Event("input",{bubbles:true}));
      setPaneOpen(false);
      input.focus();
    }),locate(d));
  }

  async function openReferencePane(threadId, edit) {
    const id = threadId || getActiveThreadId();
    const scope = {threadId:id,workspaceId:getActiveWorkspaceId(),active:getActiveThreadId()};
    paneOwner = scope;
    currentRefThreadId = id;
    setPaneOpen(true);
    const body = document.getElementById("kn-ref-body");
    const titleEl = document.getElementById("kn-ref-title");
    body.innerHTML = `<div style="opacity:0.7;">加载中…</div>`;
    try {
      const [data, decisions] = await Promise.all([
        id && !edit && api(`/api/knowledge/threads/${encodeURIComponent(id)}/links`),
        api("/api/knowledge/decisions?" + new URLSearchParams(scope)),
      ]);
      if (scope !== paneOwner || scope.workspaceId !== getActiveWorkspaceId() || scope.active !== getActiveThreadId()) return;
      body.replaceChildren();
      titleEl.textContent = edit ? "固定决定" : "知识关联与决定";
      renderDecisions(body,decisions,scope,edit);
      if (edit || !id) return;
      const props = data.properties || { tags: [], status: "active", pinned: false };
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
      if (scope === paneOwner) body.textContent = "无法加载该对话的知识关联。";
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
