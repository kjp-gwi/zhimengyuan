import { waiting } from "./silence.mjs";
import { replyDeadline } from "./queued-replies.mjs";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

function conflict() {
  throw Object.assign(new Error("数据已更新，请刷新后重试"), { statusCode: 409 });
}

function encode(data) {
  const { threads, ...settings } = data;
  if (!Array.isArray(threads) || !Array.isArray(settings.workspaces)) throw Error("Invalid store");
  const rows = new Map();
  for (const thread of threads) {
    if (typeof thread.id !== "string" || !thread.id || rows.has(thread.id)) throw Error("Invalid or duplicate thread id");
    rows.set(thread.id, thread);
  }
  const values = new Map([["order", JSON.stringify([...rows.keys()])]]);
  for (const [key, value] of Object.entries(settings)) {
    if (value !== undefined) values.set("s:" + key, JSON.stringify(value));
  }
  return { rows, values };
}

export function initialize(file, data) {
  const { rows, values } = encode(data);
  const db = new DatabaseSync(file);
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE records (key TEXT PRIMARY KEY, rev TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))) STRICT;
      PRAGMA user_version=1;`);
    const insert = db.prepare("INSERT INTO records VALUES(?,?,?)");
    for (const [key, value] of values) insert.run(key, randomUUID(), value);
    for (const [id, thread] of rows) insert.run("t:" + id, randomUUID(), JSON.stringify(thread));
    db.exec("COMMIT");
  } finally { db.close(); }
}

export function dump(db) {
  const records = new Map(db.prepare("SELECT key, body FROM records").all().map(r => [r.key, JSON.parse(r.body)]));
  const data = Object.fromEntries([...records].filter(([k]) => k.startsWith("s:")).map(([k,v]) => [k.slice(2), v]));
  data.threads = records.get("order").map(id => {
    const thread = records.get("t:" + id);
    if (thread?.id !== id) throw Error("Thread key mismatch");
    return thread;
  });
  const { rows, values } = encode(data);
  if (rows.size + values.size !== records.size) throw Error("Inconsistent store");
  return data;
}

// Keep only immutable strings across requests. Avoid parsing the history of unrelated threads.
function snapshotThread(row, origins) {
  const thread = {};
  const origin = { row, loaded: false };
  origins.set(thread, origin);
  for (const key of row.fields) {
    if (key === "id") thread.id = row.key.slice(2);
    else Object.defineProperty(thread, key, {
      enumerable: true, configurable: true,
      get() { materialize(thread, origin); return thread[key]; },
      set(value) { materialize(thread, origin); thread[key] = value; },
    });
  }
  return thread;
}

function materialize(thread, origin) {
  const parsed = JSON.parse(origin.row.body);
  for (const key of origin.row.fields) {
    if (key === "id" || !Object.hasOwn(thread, key)) continue;
    Object.defineProperty(thread, key, {
      value: parsed[key], writable: true, enumerable: true, configurable: true,
    });
  }
  origin.loaded = true;
}

function record(key, rev, body) {
  const thread = key.startsWith("t:") ? JSON.parse(body) : null;
  if (key.startsWith("t:") && thread?.id !== key.slice(2)) throw Error("Thread key mismatch");
  const fields = thread ? Object.keys(thread) : [];
  // Index only a scalar while the changed row is already parsed. No second copy of history.
  const followupAt = thread?.nativeSessions?.agy && !thread.archived &&
    !["starting", "running"].includes(thread.liveRun?.status)
    ? (thread.liveRun?.provider==='agy' && waiting(thread) ? Infinity : Date.parse(thread.updatedAt || thread.liveRun?.completedAt || "")) : NaN;
  return { key, rev, body, fields, followupAt, replyUntil: replyDeadline(thread) };
}

export function createSqliteStore({ file, broadcastEvent = () => {} }) {
  if (!existsSync(file)) throw Error("Missing migrated store");
  const db = new DatabaseSync(file);
  if (db.prepare("PRAGMA user_version").get().user_version !== 1) throw Error("Unknown store schema");
  db.exec("PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=1000");
  const snapshots = new WeakMap(), origins = new WeakMap();
  const list = db.prepare("SELECT key,rev FROM records");
  const fetch = db.prepare("SELECT body FROM records WHERE key=?");
  const update = db.prepare("UPDATE records SET body=?,rev=? WHERE key=? AND rev=?");
  const insert = db.prepare("INSERT OR IGNORE INTO records VALUES(?,?,?)");
  const remove = db.prepare("DELETE FROM records WHERE key=? AND rev=?");
  let cache = new Map();

  function transaction(begin, fn) {
    db.exec(begin);
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  const dataVersion = db.prepare("PRAGMA data_version");
  let emptyVersion, emptySince;
  function readBase() {
    const base = transaction("BEGIN", () => new Map(list.all().map(({key, rev}) => {
      const hit = cache.get(key);
      if (hit?.rev === rev) return [key, hit];
      const { body } = fetch.get(key);
      return [key, record(key, rev, body)];
    })));
    cache = base;
    return base;
  }

  // Fetch body and revision atomically. Retain the origin for async conflict checks.
  const byKey = db.prepare("SELECT rev,body FROM records WHERE key=?");
  function readThread(id) {
    const key = "t:" + id;
    const row = byKey.get(key);
    if (!row) return undefined;
    const hit = cache.get(key);
    return snapshotThread(hit?.rev === row.rev ? hit : record(key, row.rev, row.body), origins);
  }

  // Only pristine, revision-specific snapshots may share a derived response.
  function snapshotKey(thread) {
    const origin = origins.get(thread);
    return origin && !origin.loaded ? origin.row : undefined;
  }

  function readWorkday() {
    const row = fetch.get("s:workday");
    return row && JSON.parse(row.body);
  }

  function readFollowupThreads(now) {
    // SQLite changes data_version on commits by other connections. Invalidate local writes below.
    // Check before taking the snapshot: a concurrent commit can only cause an extra refresh.
    const version = dataVersion.get().data_version;
    if (version === emptyVersion && now >= emptySince) return [];
    const base = readBase();
    const threads = [];
    for (const id of JSON.parse(base.get("order").body)) {
      const row = base.get("t:" + id);
      if (now - row.followupAt <= 900000 || now <= row.replyUntil) threads.push(JSON.parse(row.body));
    }
    if (!threads.length) {
      emptyVersion = version;
      emptySince = now;
    }
    return threads;
  }

  function settings(base) {
    return Object.fromEntries([...base].filter(([k]) => k.startsWith("s:")).map(([k,r]) => [k.slice(2), JSON.parse(r.body)]));
  }

  // The immutable row is the cache key. Never hand a projected view to writeStore.
  // Keep uncached live rows for expansion after refresh, in this same snapshot.
  function readThreadView(summaries, project, offset = 0, limit = null) {
    const base = readBase();
    const ids = JSON.parse(base.get("order").body);
    const expanded = new Map();
    const threads = (limit === null ? ids : ids.slice(offset, offset + Number(limit))).map(id => {
      const row = base.get("t:" + id);
      const hit = summaries.get(row);
      if (hit) return hit;
      const thread = snapshotThread(row, origins);
      const summary = project(thread);
      if (!summaries.has(row)) expanded.set(id, thread);
      return summary;
    });
    return {
      ...settings(base), threads,
      detail(id) { return expanded.get(id) ?? snapshotThread(base.get("t:" + id), origins); },
    };
  }

  function readStore() {
    const base = readBase();
    const data = settings(base);
    data.threads = JSON.parse(base.get("order").body).map(id => snapshotThread(base.get("t:" + id), origins));
    snapshots.set(data, base);
    return data;
  }

  function writeStore(data, event) {
    const base = snapshots.get(data);
    if (!base) throw Error("Expected readStore snapshot");
    const { rows, values } = encode(data);
    for (const [id, thread] of rows) {
      const key = "t:" + id;
      const origin = origins.get(thread);
      const untouched = origin && !origin.loaded && origin.row === base.get(key)
        && Object.keys(thread).length === origin.row.fields.length
        && origin.row.fields.every(k => Object.hasOwn(thread, k));
      values.set(key, untouched ? origin.row.body : JSON.stringify(thread));
    }
    const next = new Map(base);
    transaction("BEGIN IMMEDIATE", () => {
      for (const [key, old] of base) {
        if (values.has(key)) continue;
        if (!remove.run(key, old.rev).changes) conflict();
        next.delete(key);
      }
      for (const [key, body] of values) {
        const old = base.get(key);
        if (body === old?.body) continue;
        const rev = randomUUID();
        const result = old ? update.run(body, rev, key, old.rev) : insert.run(key, rev, body);
        if (!result.changes) conflict();
        next.set(key, record(key, rev, body));
      }
    });
    for (const [id, thread] of rows) {
      const row = next.get("t:" + id);
      if (origins.get(thread)?.row !== row) {
        const origin = origins.get(thread);
        if (origin && !origin.loaded) materialize(thread, origin);
        origins.set(thread, { row, loaded: true });
      }
    }
    snapshots.set(data, next);
    emptyVersion = undefined;
    cache = next;
    if (event?.type) broadcastEvent(event.type, event.payload);
    else broadcastEvent("threads.changed", { updatedAt: new Date().toISOString() });
  }
  function mergeThread(thread, current) {
    const origin = origins.get(thread);
    if (!origin || origin.row.rev === origins.get(current)?.row.rev) return;
    // An async save may outlive a title change or consultation on the same thread.
    const before = JSON.parse(origin.row.body);
    const changes = [];
    for (const key of new Set([...Object.keys(before), ...Object.keys(current)])) {
      const old = JSON.stringify(before[key]);
      const latest = JSON.stringify(current[key]);
      const proposed = JSON.stringify(thread[key]);
      if (latest === old || latest === proposed) continue;
      if (old !== proposed) {
        if (key !== "updatedAt") conflict();
        if (thread.updatedAt > current.updatedAt) continue;
      }
      changes.push(key);
    }
    for (const key of changes) {
      if (Object.hasOwn(current, key)) thread[key] = current[key];
      else delete thread[key];
    }
  }
  return { readStore, readThread, readThreadView, snapshotKey, readWorkday, readFollowupThreads, writeStore, mergeThread, close: () => db.close() };
}
