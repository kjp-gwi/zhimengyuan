#!/usr/bin/env node
/**
 * Legacy conversation migration utility for zhimengyuan.
 * Usage: [DATA_DIR=/path/to/data] node archive/migrate.mjs <path-to-legacy-export.json>
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, "..", "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");

if (["store.sqlite", "store.sqlite.active"].some(name => fs.existsSync(path.join(DATA_DIR, name)))) {
  throw Error("Legacy import requires an isolated JSON directory");
}
const inputPath = process.argv[2];
if (!inputPath) {
  console.error("Usage: [DATA_DIR=/path/to/data] node archive/migrate.mjs <path-to-legacy-export.json>");
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(inputPath, "utf8"));
const legacySessions = Array.isArray(raw) ? raw : raw?.sessions ?? raw?.threads;
if (!Array.isArray(legacySessions) || legacySessions.some((session) => !session || typeof session !== "object" || Array.isArray(session))) {
  console.error("Invalid legacy export format: expected a session array or an object containing a sessions/threads array.");
  process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
let store;
if (fs.existsSync(STORE_PATH)) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
  } catch (err) {
    console.error(`Cannot parse destination store (${STORE_PATH}): ${err.message}`);
    process.exit(1);
  }
  if (!Array.isArray(raw?.workspaces) || !Array.isArray(raw?.threads)) {
    console.error("Invalid destination store: expected workspaces and threads arrays.");
    process.exit(1);
  }
  store = raw;
} else {
  store = { workspaces: [], threads: [], quotas: null };
}

const defaultWsId = store.workspaces[0]?.id || "ws-default";
const existingIds = new Set(store.threads.map((thread) => thread.id));
let imported = 0;
let skipped = 0;

for (const s of legacySessions) {
  const id = s.id || `th-mig-${crypto.createHash("sha256").update(JSON.stringify(s)).digest("hex")}`;
  if (existingIds.has(id)) { skipped++; continue; }
  const messages = Array.isArray(s.messages) ? s.messages : Array.isArray(s.turns) ? s.turns : [];
  store.threads.push({
    id,
    workspaceId: s.workspaceId || defaultWsId,
    title: s.title || s.name || "迁移会话",
    activeProvider: s.provider || s.activeProvider || "agy",
    activeModel: s.model || s.activeModel || "gemini-3.1-pro",
    createdAt: s.createdAt || s.created_at || new Date().toISOString(),
    updatedAt: s.updatedAt || s.updated_at || new Date().toISOString(),
    turns: messages
      .filter((m) => m && typeof m === "object")
      .map((m, idx) => ({
        id: m.id || `turn-${idx}-${crypto.randomBytes(2).toString("hex")}`,
        role: m.role || "user",
        provider: m.provider || s.provider || "agy",
        model: m.model || s.model || "",
        content: typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""),
        createdAt: m.createdAt || m.timestamp || new Date().toISOString(),
      })),
  });
  existingIds.add(id);
  imported++;
}

if (imported > 0) {
  const tmpDir = fs.mkdtempSync(path.join(DATA_DIR, ".legacy-migration-"));
  const tmpPath = path.join(tmpDir, "store.json");
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, STORE_PATH);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
console.log(`Migrated ${imported} thread(s) into ${STORE_PATH} (${skipped} skipped as duplicates)`);
