import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createJsonStore } from "./store.mjs";
import { createSqliteStore, dump } from "./sqlite-store.mjs";

export function openStore(options) {
  const file = path.join(options.dataDir, "store.sqlite");
  if (fs.existsSync(file + ".active")) {
    if (!/^[0-9a-f]{64}$/.test(fs.readFileSync(file + ".active","utf8").trim())) throw Error("Invalid activation marker");
    return createSqliteStore({ ...options, file });
  }
  if (process.env.WEBUI_STORE === "sqlite") throw Error("Missing SQLite activation marker");
  if (fs.existsSync(file)) throw Error("Incomplete SQLite migration");
  return createJsonStore(options);
}

export function readDatabase(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA user_version").get().user_version !== 1) throw Error("Unknown store schema");
    if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw Error("Database integrity check failed");
    return dump(db);
  } finally { db.close(); }
}
