import { remoteMount } from "../backend/deployment.mjs";
import crypto from "node:crypto";
import fs from "node:fs";

export function buildHandoffSummary(thread, prevProvider, nextProvider) {
  const recentTurns = thread.turns.slice(-4);
  const bulletLines = recentTurns.map((t) => {
    const snippet = String(t.content || "").replace(/\s+/g, " ").slice(0, 90);
    return `- [${t.role}/${t.provider || "user"}] ${snippet}${String(t.content || "").length > 90 ? "…" : ""}`;
  });
  const label = (p) => ({ claude: "Claude", agy: "Antigravity", codex: "Codex" }[p] || String(p || "").toUpperCase());
  return (
    `已从 **${label(prevProvider)}** 切换至 **${label(nextProvider)}**（自动附带最近 ${recentTurns.length} 条上下文交接摘要）：\n` +
    bulletLines.join("\n")
  );
}

export function createJsonStore({ dataDir, storePath, defaultWorkspacePath, broadcastEvent }) {
  let storeCache = null;
  let storeCacheSig = "";
  let lastSerializedHash = "";
  let writeSeq = 0;

  function statSignature() {
    const st = fs.statSync(storePath, { bigint: true });
    return `${st.ino}:${st.mtimeNs}:${st.size}`;
  }

  function ensureStore() {
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(storePath)) {
      writeStore({
        workspaces: [{
          id: "ws-default",
          name: "zhimengyuan 工作区",
          path: defaultWorkspacePath,
          remoteMount,
          createdAt: new Date().toISOString(),
        }],
        threads: [],
        quotas: null,
      });
    }
  }

  function readStore() {
    ensureStore();
    const sig = `${writeSeq}:${statSignature()}`;
    if (storeCache && storeCacheSig === sig) {
      return storeCache;
    }
    const raw = fs.readFileSync(storePath, "utf8");
    const parsed = JSON.parse(raw);
    storeCache = parsed;
    storeCacheSig = sig;
    lastSerializedHash = crypto.createHash("sha1").update(raw).digest("hex");
    return parsed;
  }

  function writeStore(data, eventInfo = null) {
    fs.mkdirSync(dataDir, { recursive: true });
    const serialized = JSON.stringify(data);
    const nextHash = crypto.createHash("sha1").update(serialized).digest("hex");
    if (fs.existsSync(storePath) && nextHash === lastSerializedHash && storeCacheSig === `${writeSeq}:${statSignature()}`) {
      storeCache = data;
      if (eventInfo?.type) broadcastEvent(eventInfo.type, eventInfo.payload);
      return;
    }
    const tmp = `${storePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, serialized, "utf8");
      fs.renameSync(tmp, storePath);
      writeSeq += 1;
      storeCache = data;
      lastSerializedHash = nextHash;
      storeCacheSig = `${writeSeq}:${statSignature()}`;
      if (eventInfo?.type) {
        broadcastEvent(eventInfo.type, eventInfo.payload);
      } else {
        broadcastEvent("threads.changed", { updatedAt: new Date().toISOString() });
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {}
      throw err;
    }
  }

  return { ensureStore, readStore, writeStore };
}
