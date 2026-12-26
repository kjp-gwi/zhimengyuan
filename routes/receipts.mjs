// Slice 2 & Slice 3 路由：外部 CLI Hook 收据接入、固定决定投影、14 天结局账本与个人考卷导出。
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { evaluateDelivery } from "../lib/delivery.mjs";
import { buildReceipt } from "../lib/proof.mjs";
import {
  buildPersonalExam,
  collectActiveDecisions,
  projectDecisionsToFile,
  recordOutcome,
} from "../lib/ledger.mjs";

const withinRoot = (root, target) => target === root || target.startsWith(root + path.sep);

async function resolveManagedWorkspace(store, { workspaceId, cwd }) {
  const list = store.workspaces || [];
  if (workspaceId) {
    const ws = list.find((w) => w.id === workspaceId);
    if (!ws) return null;
    if (!cwd) return { ws, targetCwd: ws.path };
    try {
      const realRoot = await fs.realpath(ws.path);
      const realCwd = await fs.realpath(cwd);
      return withinRoot(realRoot, realCwd) ? { ws, targetCwd: realCwd } : null;
    } catch {
      return null;
    }
  }
  if (!cwd) return null;
  let realCwd;
  try { realCwd = await fs.realpath(cwd); } catch { return null; }
  for (const ws of list) {
    try {
      const realRoot = await fs.realpath(ws.path);
      if (withinRoot(realRoot, realCwd)) return { ws, targetCwd: realCwd };
    } catch { /* ignore unreadable workspace */ }
  }
  return null;
}

export function createReceiptsRouter({ readStore, writeStore, sendJson, readJsonBody, enqueueProofCheck, hasConcurrentActiveRun }) {
  const reply = (res, status, body) => { sendJson(res, status, body); return true; };
  return async function handleReceiptsRoute(req, res, pathname, searchParams) {
    // 1. 外部 CLI/IDE 钩子推送代码改动收据（绝不信任请求体里的命令，仅用工作区已配置 checkCommand）
    if (pathname === "/api/receipts/hook" && req.method === "POST") {
      const body = await readJsonBody(req);
      const baseTree = String(body.baseTree || "").trim();
      if (!/^[0-9a-f]{40}$/i.test(baseTree)) {
        return reply(res, 400, { error: "baseTree 必须是 40 位 Git 树哈希" });
      }
      const store = readStore();
      const matched = await resolveManagedWorkspace(store, {
        workspaceId: typeof body.workspaceId === "string" ? body.workspaceId.trim() : "",
        cwd: typeof body.cwd === "string" ? body.cwd.trim() : "",
      });
      if (!matched) {
        return reply(res, 403, { error: "仅接受已托管工作区范围内的 Hook 收据" });
      }
      const { ws, targetCwd } = matched;
      const provider = ["claude", "codex", "agy", "hook"].includes(body.provider) ? body.provider : "hook";
      const title = String(body.title || `外部改动 · ${provider}`).trim().slice(0, 80);
      const summary = String(body.summary || "").trim().slice(0, 1200);
      const now = new Date().toISOString();
      const reqId = `hook-${crypto.randomBytes(5).toString("hex")}`;
      const threadId = `th-hook-${crypto.randomBytes(4).toString("hex")}`;
      const assistantTurnId = `turn-${crypto.randomBytes(4).toString("hex")}`;
      const thread = {
        id: threadId,
        workspaceId: ws.id,
        title,
        source: "hook",
        activeProvider: provider,
        activeModel: String(body.model || provider).slice(0, 64),
        createdAt: now,
        updatedAt: now,
        turns: [
          { id: `turn-${crypto.randomBytes(4).toString("hex")}`, role: "user", clientRequestId: reqId, provider, content: title, createdAt: now },
          { id: assistantTurnId, role: "assistant", clientRequestId: reqId, provider, content: summary || "已通过外部钩子回报改动，正在核验代码收据。", createdAt: now },
        ],
        liveRun: { status: "completed", provider, clientRequestId: reqId, turnId: assistantTurnId, acceptedAt: now, baseTree },
      };
      store.threads.unshift(thread);
      writeStore(store, { type: "thread.updated", payload: { thread } });

      const concurrent = Boolean(hasConcurrentActiveRun?.(thread, store));
      void enqueueProofCheck(targetCwd, async () => {
        const codeProof = await buildReceipt({
          cwd: targetCwd,
          baseTree,
          command: typeof ws.checkCommand === "string" ? ws.checkCommand : "",
          concurrent,
          verifyRedGreen: ws.verifyRedGreen !== false,
        });
        if (!codeProof) return;
        const latest = readStore();
        const cur = latest.threads.find((t) => t.id === threadId);
        if (!cur) return;
        const delivery = evaluateDelivery({
          requestText: title,
          replyText: summary,
          workspaceRoot: targetCwd,
          codeProof,
          turnId: assistantTurnId,
          requestId: reqId,
        });
        if (!delivery) return;
        cur.delivery = delivery;
        const turn = (cur.turns || []).find((t) => t.id === assistantTurnId);
        if (turn) turn.delivery = { ...delivery };
        cur.updatedAt = new Date().toISOString();
        writeStore(latest, { type: "thread.updated", payload: { thread: cur } });
      }).catch((err) => console.error("[hook receipt]", threadId, err.message));

      return reply(res, 202, { ok: true, threadId, requestId: reqId, status: "queued" });
    }

    // 2. 固定决定投影到工作区 AGENTS.md / CLAUDE.md 受管区块
    if (pathname === "/api/decisions/project" && req.method === "POST") {
      const body = await readJsonBody(req);
      const store = readStore();
      const ws = (store.workspaces || []).find((w) => w.id === body.workspaceId) || store.workspaces?.[0];
      if (!ws) return reply(res, 404, { error: "工作区不存在" });
      const targets = Array.isArray(body.targets) && body.targets.length ? body.targets : ["AGENTS.md"];
      const items = collectActiveDecisions(store.threads, ws.id);
      const results = [];
      try {
        for (const name of targets) {
          results.push(await projectDecisionsToFile(ws.path, String(name), items));
        }
      } catch (err) {
        return reply(res, err.statusCode || 400, { error: err.message });
      }
      return reply(res, 200, { ok: true, workspaceId: ws.id, count: items.length, files: results });
    }

    // 3. 登记 14 天交付结局（held / reverted / reworked）
    const outcomeMatch = pathname.match(/^\/api\/threads\/([^/]+)\/outcome$/);
    if (outcomeMatch && req.method === "POST") {
      const threadId = decodeURIComponent(outcomeMatch[1]);
      const body = await readJsonBody(req);
      const store = readStore();
      const thread = (store.threads || []).find((t) => t.id === threadId);
      if (!thread) return reply(res, 404, { error: "对话不存在" });
      const resOutcome = recordOutcome(thread, {
        deliveryId: body.deliveryId,
        status: body.status,
        note: body.note,
        addToExam: body.addToExam,
      });
      if (!resOutcome.ok) return reply(res, resOutcome.statusCode || 400, { error: resOutcome.error });
      thread.updatedAt = new Date().toISOString();
      writeStore(store, { type: "thread.updated", payload: { thread } });
      return reply(res, 200, { ok: true, ...resOutcome });
    }

    // 4. 导出结局账本统计与脱敏个人考卷
    if (pathname === "/api/exam/export" && req.method === "GET") {
      const store = readStore();
      const workspaceId = searchParams.get("workspaceId") || "";
      const exam = buildPersonalExam(store.threads, store.workspaces, { workspaceId });
      return reply(res, 200, exam);
    }

    return false;
  };
}
