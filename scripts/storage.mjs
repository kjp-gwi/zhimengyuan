import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync, backup } from "node:sqlite";
import assert from "node:assert/strict";
import { initialize } from "../lib/sqlite-store.mjs";
import { readDatabase } from "../lib/open-store.mjs";

process.umask(0o077);
const [action, dir, output] = process.argv.slice(2);
if (!dir) throw Error("Usage: node scripts/storage.mjs migrate|verify|backup|export DATA_DIR [NEW_OUTPUT]");
const json = path.join(dir, "store.json");
const file = path.join(dir, "store.sqlite");
const marker = file + ".active";
const sha = raw => createHash("sha256").update(raw).digest("hex");
const exclusive = { flag: "wx", mode: 0o600, flush: true };
function syncPath(target) {
  const fd = fs.openSync(target, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function summary(data) {
  console.log(JSON.stringify({ threads: data.threads.length, turns: data.threads.reduce((n,t) => n + (t.turns?.length || 0), 0) }));
}
if (action === "migrate") {
  if ([file, marker, file+"-wal", file+"-shm"].some(f => fs.existsSync(f))) throw Error("Destination already exists");
  const raw = fs.readFileSync(json);
  const data = JSON.parse(raw);
  const digest = sha(raw);
  const copy = json + "." + digest + ".bak";
  if (!fs.existsSync(copy)) fs.writeFileSync(copy, raw, exclusive);
  assert.equal(sha(fs.readFileSync(copy)), digest);
  syncPath(dir);
  const tmp = fs.mkdtempSync(path.join(dir, ".migrate-"));
  const candidate = path.join(tmp, "db");
  try {
    initialize(candidate, data);
    assert.deepStrictEqual(readDatabase(candidate), data);
    assert.equal(sha(fs.readFileSync(json)), digest);
    syncPath(candidate);
    fs.linkSync(candidate, file);
    syncPath(dir);
    fs.writeFileSync(marker, digest + "\n", exclusive);
    syncPath(dir);
    console.log("source sha256", digest);
    summary(data);
  } finally { fs.rmSync(tmp, { recursive: true }); }
} else if (action === "backup") {
  if (!output || fs.existsSync(output)) throw Error("Provide a new backup filename");
  const db = new DatabaseSync(file, { readOnly: true });
  const tmp = fs.mkdtempSync(path.join(path.dirname(output), ".backup-"));
  try {
    const target = path.join(tmp, "db");
    await backup(db, target);
    summary(readDatabase(target));
    syncPath(target);
    fs.linkSync(target, output);
    syncPath(path.dirname(output));
  } finally { db.close(); fs.rmSync(tmp, { recursive: true }); }
} else if (action === "export" || action === "verify") {
  const data = readDatabase(file);
  if (action === "export") {
    fs.writeFileSync(output, JSON.stringify(data), exclusive);
    syncPath(path.dirname(output));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(output)), data);
  }
  summary(data);
} else throw Error("Unknown storage action");
