import {
  DEFAULT_KNOWLEDGE_VIEWS,
  buildContextInjectionPayload,
  buildKnowledgeIndex,
  exportThreadToObsidianMarkdown,
  exportWorkspaceToObsidianBundle,
  filterThreadsByView,
  getThreadProperties,
  normalizePropertiesPatch,
  resolveWikiLinksInText,
  searchKnowledgeEntities,
} from "./knowledge.mjs";
import { readJsonBody, sendJson } from "./http-utils.mjs";

export function createKnowledgeRoutes({ readStore, writeStore }) {
  async function handle(req, res, pathname, searchParams) {
    if (!pathname.startsWith("/api/knowledge/") && pathname !== "/api/export/obsidian") {
      return false;
    }

    // GET /api/knowledge/search?q=&workspaceId=&excludeThreadId=&limit=
    if (pathname === "/api/knowledge/search" && req.method === "GET") {
      const store = readStore();
      const workspaceId = searchParams.get("workspaceId") || "";
      const q = searchParams.get("q") || "";
      const excludeThreadId = searchParams.get("excludeThreadId") || "";
      const limit = Number(searchParams.get("limit") || 15);
      const items = searchKnowledgeEntities(store.threads, { workspaceId, q, excludeThreadId, limit });
      sendJson(res, 200, { items });
      return true;
    }

    // GET /api/knowledge/views?workspaceId=&view=&tag=&q=
    if (pathname === "/api/knowledge/views" && req.method === "GET") {
      const store = readStore();
      const workspaceId = searchParams.get("workspaceId") || "";
      const view = searchParams.get("view") || "all";
      const tag = searchParams.get("tag") || "";
      const q = searchParams.get("q") || "";
      const matched = filterThreadsByView(store.threads, view, { workspaceId, tag, q });
      const index = buildKnowledgeIndex(store.threads, workspaceId);

      // 收集工作区标签统计
      const tagCounts = new Map();
      for (const t of store.threads || []) {
        if (workspaceId && t.workspaceId !== workspaceId) continue;
        for (const tg of getThreadProperties(t).tags) {
          tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);
        }
      }
      const tags = [...tagCounts.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

      sendJson(res, 200, {
        views: DEFAULT_KNOWLEDGE_VIEWS,
        activeView: view,
        tags,
        threadIds: matched.map((t) => t.id),
        counts: {
          matched: matched.length,
          linked: matched.filter((t) => index.getLinkCount(t.id) > 0).length,
        },
      });
      return true;
    }

    // POST /api/knowledge/context-preview
    if (pathname === "/api/knowledge/context-preview" && req.method === "POST") {
      const body = await readJsonBody(req);
      const store = readStore();
      const workspaceId = String(body.workspaceId || "");
      const currentThreadId = String(body.currentThreadId || "");
      const text = String(body.text || "");
      const explicitIds = Array.isArray(body.explicitIds) ? body.explicitIds.map(String) : [];
      const modeById = body.modeById && typeof body.modeById === "object" ? body.modeById : {};
      const result = buildContextInjectionPayload({
        text,
        explicitIds,
        modeById,
        threads: store.threads,
        workspaceId,
        currentThreadId,
      });
      sendJson(res, 200, {
        items: result.items,
        estimatedTokens: result.estimatedTokens,
        truncated: result.truncated,
        warnings: result.warnings,
      });
      return true;
    }

    // POST /api/knowledge/resolve-links
    if (pathname === "/api/knowledge/resolve-links" && req.method === "POST") {
      const body = await readJsonBody(req);
      const store = readStore();
      const workspaceId = String(body.workspaceId || "");
      const text = String(body.text || "");
      const result = resolveWikiLinksInText(text, store.threads, workspaceId);
      sendJson(res, 200, result);
      return true;
    }

    // GET /api/knowledge/threads/:id/links
    const linksMatch = pathname.match(/^\/api\/knowledge\/threads\/([^/]+)\/links$/);
    if (linksMatch && req.method === "GET") {
      const threadId = decodeURIComponent(linksMatch[1]);
      const store = readStore();
      const thread = store.threads.find((t) => t.id === threadId);
      if (!thread) {
        sendJson(res, 404, { error: "对话不存在" });
        return true;
      }
      const index = buildKnowledgeIndex(store.threads, thread.workspaceId);
      const { outlinks, backlinks } = index.getLinks(thread.id);
      sendJson(res, 200, {
        threadId: thread.id,
        properties: getThreadProperties(thread),
        outlinks,
        backlinks,
      });
      return true;
    }

    // PATCH /api/knowledge/threads/:id/properties
    const propsMatch = pathname.match(/^\/api\/knowledge\/threads\/([^/]+)\/properties$/);
    if (propsMatch && req.method === "PATCH") {
      const threadId = decodeURIComponent(propsMatch[1]);
      const body = await readJsonBody(req);
      const patch = normalizePropertiesPatch(body);
      const store = readStore();
      const thread = store.threads.find((t) => t.id === threadId);
      if (!thread) {
        sendJson(res, 404, { error: "对话不存在" });
        return true;
      }
      if ("tags" in patch) thread.tags = patch.tags;
      if ("summary" in patch) thread.summary = patch.summary;
      const nextProps = { ...(thread.properties || {}) };
      if ("category" in patch) nextProps.category = patch.category;
      if ("status" in patch) nextProps.status = patch.status;
      if ("pinned" in patch) {
        nextProps.pinned = patch.pinned;
        thread.pinned = patch.pinned;
      }
      thread.properties = nextProps;
      thread.updatedAt = new Date().toISOString();
      writeStore(store, { type: "thread.updated", payload: { thread } });
      sendJson(res, 200, { threadId: thread.id, properties: getThreadProperties(thread) });
      return true;
    }

    // GET /api/export/obsidian?threadId=&workspaceId=&format=md|json
    if (pathname === "/api/export/obsidian" && req.method === "GET") {
      const store = readStore();
      const threadId = searchParams.get("threadId") || "";
      const workspaceId = searchParams.get("workspaceId") || "";
      const format = searchParams.get("format") || (threadId ? "md" : "json");

      if (threadId) {
        const thread = store.threads.find((t) => t.id === threadId);
        if (!thread) {
          sendJson(res, 404, { error: "对话不存在" });
          return true;
        }
        const ws = (store.workspaces || []).find((w) => w.id === thread.workspaceId);
        const index = buildKnowledgeIndex(store.threads, thread.workspaceId);
        const { outlinks, backlinks } = index.getLinks(thread.id);
        const md = exportThreadToObsidianMarkdown(thread, {
          workspaceName: ws?.name || "执梦园",
          outlinks,
          backlinks,
        });
        if (format === "json") {
          sendJson(res, 200, { threadId: thread.id, title: thread.title, markdown: md });
        } else {
          const safeName = encodeURIComponent(`${(thread.title || thread.id).replace(/[\\/:*?"<>|]+/g, "-")}.md`);
          res.writeHead(200, {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": `attachment; filename*=UTF-8''${safeName}`,
          });
          res.end(md);
        }
        return true;
      }

      const ws = (store.workspaces || []).find((w) => w.id === workspaceId);
      const bundle = exportWorkspaceToObsidianBundle(store.threads, {
        workspaceId,
        workspaceName: ws?.name || "执梦园",
      });
      sendJson(res, 200, bundle);
      return true;
    }

    return false;
  }

  return { handle };
}
