import {executionDetails} from "./task-controls.js";
// History has its own lifetime. Never merge these pages into the live transcript.
export function readWindowResult(result, id, around, workspaceId) {
  const {thread, total, offset} = result || {};
  const rows = thread?.turns;
  if (thread?.id !== id || (workspaceId && thread.workspaceId !== workspaceId)) throw new Error("原文不属于当前工作区");
  if (result.around !== around || !Array.isArray(rows) || rows.length > 30 ||
      !Number.isInteger(offset) || offset < 0 || !Number.isInteger(total) || offset + rows.length > total)
    throw new Error("原文范围已变化，请重新定位");
  const ids = rows.map(turn => turn?.id);
  if (ids.some(id => !id) || new Set(ids).size !== rows.length) throw new Error("原文范围已变化，请重新定位");
  const selected = rows.find(turn => turn.id === around);
  if (!selected) throw new Error("原文已不存在");
  return {rows, selected, offset, total};
}

export async function getSource(api, id, around, workspaceId) {
  try {
    const data = await api(`/api/threads/${encodeURIComponent(id)}/window?${new URLSearchParams({around,limit:"30"})}`);
    return readWindowResult(data, id, around, workspaceId);
  } catch (error) {
    if (error.status === 404) throw new Error("原文已不存在");
    if ([401,403].includes(error.status)) throw new Error("无权查看原文");
    throw error;
  }
}

export function quoteChanged(quoted, turn) {
  return !!quoted && (quoted.id !== turn.id ||
    (quoted.sha256 && turn.sourceHash ? quoted.sha256 !== turn.sourceHash :
      typeof quoted.content === "string" ? quoted.content !== turn.content :
      !!quoted.preview && !String(turn.content ?? "").replace(/\s+/g," ").trim().startsWith(quoted.preview)));
}

export function changeExcerpt(quoted, current) {
  if (!quoted?.content) return quoted?.preview || "已变更";
  const old = quoted.content;
  let index = 0;
  while (index < old.length && old[index] === current[index]) index++;
  const start = Math.max(0, index - 40), end = index + 100;
  const excerpt = text => (start ? "…" : "") + text.slice(start,end) + (end < text.length ? "…" : "");
  return excerpt(old) + " → " + excerpt(current);
}

function node(tag, cls, text) {
  const n = document.createElement(tag);
  n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function button(text, fn) {
  const b = node("button", "garden-btn", text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}
function panel(title) {
  const dialog = node("dialog", "garden-dialog source-reader");
  const head = node("header", "garden-dialog-head");
  const captions = node("div","garden-dialog-titles");
  const h = node("h2","garden-dialog-title",title);
  h.id = "source-" + crypto.randomUUID();
  const sub = node("p","garden-dialog-sub");
  captions.append(h,sub);
  const close = button("返回", () => dialog.close());
  close.autofocus = true;
  head.append(captions, close);
  dialog.setAttribute("aria-labelledby", h.id);
  const message = node("p", "garden-status");
  message.setAttribute("role","status");
  const body = node("div", "garden-dialog-body source-scroll");
  const footer = node("footer","source-controls");
  dialog.append(head,message,body,footer);
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove(), {once:true});
  dialog.showModal();
  return {dialog,sub,message,body,footer};
}

export function createSourceReader({api, getThread, active, workspace, label, timestamp, highlight, quote, select}) {
  return function showSource(id, around, {query="", ids=[], previous=null} = {}) {
    const view = panel("查看原文");
    const {dialog, sub, message, body, footer} = view;
    const owner = getThread(id);
    const scope = workspace() || owner?.workspaceId;
    if (!around || !owner || (scope && owner.workspaceId !== scope)) {
      message.textContent = owner ? "原文不属于当前工作区" : "原文已不存在";
      return;
    }
    let seq = 0;
    const valid = () => dialog.open && (!scope || getThread(id)?.workspaceId === scope) && (!workspace() || workspace() === scope);
    async function load(target) {
      const current = ++seq;
      body.setAttribute("aria-busy","true");
      footer.replaceChildren();
      message.textContent = "";
      try {
        const {rows, selected, total, offset} = await getSource(api,id,target,scope);
        if (!dialog.open || current !== seq) return;
        if (!valid()) throw new Error("原文不属于当前工作区");
        const end = offset + rows.length;
        const hit = ids.indexOf(target);
        const name = node("span","",owner.title);
        name.dataset.i18nIgnore = "";
        sub.replaceChildren(name, ` · ${offset + 1}–${end} / ${total}`, hit < 0 ? "" : ` · 命中 ${hit + 1} / ${ids.length}`);
        const changed = target === around && quoteChanged(previous, selected);
        if (changed) message.textContent = "原文已修改，请核对后重新选择";
        else if (hit >= 0 && query && !String(selected.content).toLowerCase().includes(query.toLowerCase()))
          message.textContent = "原文已修改，当前内容不再匹配";
        const fragment = document.createDocumentFragment();
        let focus;
        rows.forEach((turn, i) => {
          const card = node("article","source-message");
          card.dataset.turnId = turn.id;
          const title = node("div","source-message-head");
          title.append(node("strong","",label(turn)),node("time","",turn.createdAt ? timestamp(turn.createdAt) : ""));
          const content = node("div","source-text",turn.content || "（无文本内容）");
          content.dataset.i18nIgnore = "";
          card.append(title);
          if (turn === selected) {
            card.classList.add("quote-highlight","search-jump-active");
            if (changed) {
              const old = node("div","source-previous","原引用 · ");
              const excerpt = node("span","",changeExcerpt(previous,String(turn.content ?? "")));
              excerpt.dataset.i18nIgnore = "";
              old.append(excerpt);
              card.append(old);
            }
            focus = card;
            if (query) highlight(content, query);
          }
          card.append(content);
          if (turn.role === "user" && turn.execution) card.append(executionDetails(turn));
          if (id === active() && document.querySelectorAll("dialog[open]").length === 1 &&
              ["user","assistant","system"].includes(turn.role) && String(turn.content ?? "").trim()) {
            const cite = button(changed && turn === selected ? "重新引用" : "引用", () => {
              if (!valid() || id !== active() || seq !== current) {
                message.textContent = "对话已变化，请重新定位";
                return;
              }
              if (turn.content.length > 60000) { message.textContent = "原文超过 60,000 字，请复制需要的片段"; return; }
              dialog.close();
              quote(turn, label(turn));
            });
            cite.setAttribute("aria-label", `${cite.textContent}第 ${offset+i+1} 条消息`);
            title.append(cite);
          }
          fragment.append(card);
        });
        body.replaceChildren(fragment);
        if (offset > 0) footer.append(button("更早", () => load(rows[0].id)));
        if (hit >= 0 && ids.length > 1) {
          footer.append(button("上一处",()=>load(ids[(hit+ids.length-1)%ids.length])),
            button("下一处",()=>load(ids[(hit+1)%ids.length])));
        }
        if (end < total) footer.append(button("更晚", () => load(rows.at(-1).id)));
        if (id !== active() && document.querySelectorAll("dialog[open]").length === 1) {
          footer.append(button("打开对话", () => {
            if (!valid()) return;
            dialog.close();
            select(id);
            if (id === active()) showSource(id,target,{query,ids,previous:target === around ? previous : null});
          }));
        }
        const marker = focus.querySelector("mark") || focus;
        const b = body.getBoundingClientRect(), r = marker.getBoundingClientRect();
        body.scrollTop += r.top - b.top - Math.max(0, (b.height - r.height)/2);
      } catch(error) {
        if (seq !== current || !dialog.open) return;
        body.replaceChildren();
        message.textContent = error.message;
        footer.append(button("重新核对", () => load(target)));
      } finally {
        if (seq === current) body.removeAttribute("aria-busy");
      }
    }
    void load(around);
  };
}

export async function showHandoff(api, id, provider, model, selected) {
  const {dialog,sub,message,body} = panel("交接预览");
  sub.textContent = [provider,model].filter(Boolean).join(" · ");
  try {
    const params = new URLSearchParams({provider,model});
    const data = await api(`/api/threads/${encodeURIComponent(id)}/handoff-preview?${params}`);
    if (!dialog.open) return;
    const summary = String(data.text ?? "");
    const manual = String(selected?.content ?? "");
    body.append(node("h3","",`自动交接 · ${summary.length} / ${data.limit} 字`));
    const text = node("div","source-text",summary || "本次不需要自动交接摘要");
    text.dataset.i18nIgnore = "";
    body.append(text,node("h3","",`手动引用 · ${manual.length} / ${data.quoteLimit} 字`));
    const source = node("div","source-text",manual || "未选择引用");
    source.dataset.i18nIgnore = "";
    body.append(source);
    message.textContent = "预览未发送。模型剩余上下文以执行端为准。";
  } catch (error) { message.textContent = error.message; }
}

// The most recent delivery can belong to a later prompt in this worktree.
export function compareEvidence(thread) {
  const requestId = thread.compareTargetId && "fanout-" + thread.compareTargetId;
  const turn = requestId && thread.turns?.find(t => t.role === "user" && t.clientRequestId === requestId);
  const delivery = requestId && [thread.delivery, ...(thread.turns || []).map(t => t.delivery)]
    .find(d => d?.requestId === requestId && d.id);
  const run = requestId && thread.liveRun?.clientRequestId === requestId ? thread.liveRun : turn?.execution || null;
  return {turn, delivery, run};
}

export function showComparison(threads, status, select, source) {
  const {dialog,body,sub} = panel("对比结果");
  sub.textContent = "打开时的记录。目标是否达成请对照原文和改动核验。";
  for (const thread of threads) {
    const {turn, delivery, run} = compareEvidence(thread);
    const card = node("article","source-message");
    const add = (label, value) => {
      const row = node("div","source-text");
      const detail = node("span","",value);
      detail.dataset.i18nIgnore = "";
      row.append(node("b","",label + " · "),detail);
      card.append(row);
    };
    card.append(node("strong","", [thread.activeProvider, thread.activeModel].filter(Boolean).join(" · ")));
    if (turn) add("原始目标",turn.content);
    else card.append(node("p","","请在原对话核对目标"));
    if (thread.compareCwdVerifiedAt) add("目录预检通过",thread.compareCwdVerifiedAt);
    else card.append(node("p","","目录未核实"));
    add("修改范围待核对", [thread.worktreeBranch,thread.worktreePath,thread.compareBase].filter(Boolean).join("\n") || "—");
    const outcome = {verified:"产物核验通过",confirmed:"仅人工收件",rejected:"已退回",pending:"交付待核验"};
    if (turn?.execution && run === turn.execution) card.append(executionDetails(turn));
    else card.append(node("p","",run ? status({liveRun:run}) : "原执行状态待核对"));
    card.append(node("p","",outcome[delivery?.status] || "缺少本次交付记录"));
    if (delivery?.summary) add("交付说明",delivery.summary);
    for (const entry of delivery?.evidence || []) add("核验依据",entry);
    for (const entry of delivery?.missing || []) add("未覆盖",entry);
    if (delivery?.turnId) card.append(button("交付原文",()=>source(thread.id,delivery.turnId)));
    card.append(button("打开对话",()=>{dialog.close();select(thread.id);}));
    body.append(card);
  }
}
