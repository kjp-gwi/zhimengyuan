#!/usr/bin/env node
/**
 * Headless-first CLI for zhimengyuan WebUI (inspired by Orca CLI).
 * Allows external agents (e.g. Hermes), scripts, or MCP wrappers to inspect
 * threads, dispatch turns, check busy count, and manage worktrees via JSON.
 *
 * Usage:
 *   node scripts/zhimengyuan-cli.mjs threads
 *   node scripts/zhimengyuan-cli.mjs busy
 *   node scripts/zhimengyuan-cli.mjs create "任务标题" [provider]
 *   node scripts/zhimengyuan-cli.mjs send <threadId> "消息内容"
 *   node scripts/zhimengyuan-cli.mjs status <threadId>
 *   node scripts/zhimengyuan-cli.mjs worktrees
 */

const BASE = (process.env.ZHIMENGYUAN_URL || "http://127.0.0.1:3210").replace(/\/+$/, "");
const TOKEN = process.env.ZHIMENGYUAN_PASSWORD || "";

async function req(path, { method = "GET", body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (!["127.0.0.1", "localhost"].includes(new URL(BASE).hostname)) throw Error("Local endpoint required");
  if (TOKEN) headers["Authorization"] = "Basic " + Buffer.from("garden:" + TOKEN).toString("base64");
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) {
    console.error(JSON.stringify({ ok: false, status: res.status, error: json.error || json }, null, 2));
    process.exit(1);
  }
  return json;
}

const [, , cmd, ...args] = process.argv;

(async () => {
  switch (cmd) {
    case "threads": {
      const data = await req("/api/bootstrap?view=summary");
      const list = (data.threads || []).slice(0, 20).map((t) => ({
        id: t.id,
        title: t.title,
        provider: t.activeProvider,
        model: t.activeModel,
        status: t.liveRun?.status || "idle",
        updatedAt: t.updatedAt,
      }));
      console.log(JSON.stringify({ ok: true, count: list.length, threads: list }, null, 2));
      break;
    }
    case "busy": {
      const data = await req("/api/busy-count");
      console.log(JSON.stringify({ ok: true, ...data }, null, 2));
      break;
    }
    case "create": {
      const [title = "CLI 任务", provider] = args;
      const data = await req("/api/threads", {
        method: "POST",
        body: { title, ...(provider ? { provider } : {}) },
      });
      console.log(JSON.stringify({ ok: true, thread: data }, null, 2));
      break;
    }
    case "send": {
      const [threadId, ...rest] = args;
      const content = rest.join(" ").trim();
      if (!threadId || !content) {
        console.error("Usage: zhimengyuan-cli.mjs send <threadId> <message>");
        process.exit(2);
      }
      const data = await req(`/api/threads/${encodeURIComponent(threadId)}/turns`, {
        method: "POST",
        body: { content },
      });
      console.log(JSON.stringify({ ok: true, ...data }, null, 2));
      break;
    }
    case "status": {
      const [threadId] = args;
      if (!threadId) {
        console.error("Usage: zhimengyuan-cli.mjs status <threadId>");
        process.exit(2);
      }
      const data = await req(`/api/threads/${encodeURIComponent(threadId)}`);
      const t = data.thread || data;
      console.log(JSON.stringify({
        ok: true,
        id: t.id,
        title: t.title,
        status: t.liveRun?.status || "idle",
        turns: (t.turns || []).length,
        lastReply: [...(t.turns || [])].reverse().find((x) => x.role === "assistant")?.content?.slice(0, 400) || null,
      }, null, 2));
      break;
    }
    case "worktrees": {
      const data = await req("/api/worktrees");
      console.log(JSON.stringify({ ok: true, ...data }, null, 2));
      break;
    }
    case "export": {
      const [threadId, fmt = "json"] = args;
      if (!threadId) {
        console.error("Usage: zhimengyuan-cli.mjs export <threadId> [json|md]");
        process.exit(2);
      }
      const data = await req(`/api/threads/${encodeURIComponent(threadId)}/export?format=${encodeURIComponent(fmt)}`);
      console.log(typeof data.raw === "string" ? data.raw : JSON.stringify(data, null, 2));
      break;
    }
    case "import": {
      const [filePath] = args;
      if (!filePath) {
        console.error("Usage: zhimengyuan-cli.mjs import <thread.json>");
        process.exit(2);
      }
      const fs = await import("node:fs");
      const payload = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const data = await req("/api/threads/import", { method: "POST", body: payload });
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    default: {
      console.log("Usage: node scripts/zhimengyuan-cli.mjs <threads|busy|create|send|status|worktrees|export|import> [args]");
      process.exit(cmd ? 2 : 0);
    }
  }
})();
