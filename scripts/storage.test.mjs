import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { openStore, readDatabase } from "../lib/open-store.mjs";
import { createSqliteStore } from "../lib/sqlite-store.mjs";

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "webui-store-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true }));
  const storePath = path.join(dataDir, "store.json");
  const file = path.join(dataDir, "store.sqlite");
  const data = { workspaces: [{id:"w"}], threads: ["a","b"].map(id => ({
    title: id, id, workspaceId: "w", turns: [{id:"one",content:"你好"}], pinned: true,
  })), quotas: { n: 1 }, custom: [1] };
  fs.writeFileSync(storePath, JSON.stringify(data));
  const cli = (action, ...args) => execFileSync(process.execPath, [path.join(import.meta.dirname,"storage.mjs"), action, dataDir, ...args]);
  cli("migrate");
  return { dataDir, storePath, file, data, cli };
}

test("SQLite isolates readers, merges independent edits, rolls back an entire stale transaction", t => {
  const options = fixture(t);
  const a = openStore(options), b = openStore(options);
  t.after(() => { a.close(); b.close(); });
  const x = a.readStore(), y = b.readStore();
  delete x.threads[0].pinned;
  x.threads[0].turns.push({id:"two"});
  assert.equal(a.readStore().threads[0].turns.length, 1);
  a.writeStore(x);
  y.threads[1].title = "other";
  b.writeStore(y);
  y.quotas.n = 2;
  y.threads[0].title = "stale";
  assert.throws(() => b.writeStore(y), { statusCode:409 });
  const fresh = b.readStore();
  assert.equal(fresh.quotas.n, 1);
  assert.equal(fresh.threads[1].title, "other");
  assert.equal(fresh.threads[0].turns.length, 2);
  assert.equal("pinned" in fresh.threads[0], false);
  fresh.threads.shift();
  b.writeStore(fresh);
  x.threads[0].title = "deleted";
  assert.throws(() => a.writeStore(x), { statusCode:409 });
  assert.deepEqual(a.readStore().threads.map(t => t.id), ["b"]);
});

test("live backup, export, legacy rollback and reimport preserve committed content", t => {
  const f = fixture(t);
  const a = createSqliteStore(f);
  const x = a.readStore();
  x.threads.reverse();
  x.threads[0].title = "after";
  a.writeStore(x);
  const backup = path.join(f.dataDir,"backup.db");
  f.cli("backup", backup);
  a.close();
  assert.deepEqual(readDatabase(backup), x);
  const dataDir = path.join(f.dataDir,"rollback");
  fs.mkdirSync(dataDir);
  const storePath = path.join(dataDir,"store.json");
  f.cli("export",storePath);
  assert.deepEqual(openStore({dataDir,storePath}).readStore(), x);
  execFileSync(process.execPath,[path.join(import.meta.dirname,"storage.mjs"),"migrate",dataDir]);
  assert.deepEqual(readDatabase(path.join(dataDir,"store.sqlite")),x);
  fs.renameSync(f.file, f.file+".away");
  assert.throws(() => openStore(f), /Missing migrated/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.storePath)), f.data);
});

test("WebUI HTTP writes survive a fresh database connection", async t => {
  const f = fixture(t);
  process.env.DATA_DIR = f.dataDir;
  const { createServer } = await import("../server.mjs");
  const server = createServer();
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port + "/api/threads/a";
  const response = await fetch(url,{method:"PATCH",body:JSON.stringify({title:"新标题"})});
  assert.equal(response.status,200);
  assert.equal(readDatabase(f.file).threads[0].title,"新标题");
  assert.equal((await fetch(url+"?force=1",{method:"DELETE"})).status,200);
  assert.deepEqual(readDatabase(f.file).threads.map(t=>t.id),["b"]);
});

test("async save preserves concurrent consultation and title, rejects conflicting fields", t => {
  const a = openStore(fixture(t));
  t.after(() => a.close());
  const held = a.readStore().threads[0];
  const other = a.readStore();
  other.threads[0].consultation = {status:"complete"};
  other.threads[0].title = "renamed";
  a.writeStore(other);
  held.turns.push({id:"result"});
  const latest = a.readStore();
  a.mergeThread(held, latest.threads[0]);
  latest.threads[0] = held;
  a.writeStore(latest);
  const saved = a.readStore().threads[0];
  assert.equal(saved.title,"renamed");
  assert.equal(saved.consultation.status,"complete");
  assert.equal(saved.turns.at(-1).id,"result");
  held.title = "ours";
  const rival = a.readStore();
  rival.threads[0].title = "theirs";
  a.writeStore(rival);
  assert.throws(() => a.mergeThread(held,a.readStore().threads[0]), {statusCode:409});
});

test("rollback to a JSON-only release is blocked after migration", async t => {
  const { requestRollback } = await import("../lib/releases.mjs");
  const {dataDir} = fixture(t);
  const releaseId = "release-old";
  const target = path.join(dataDir,releaseId);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target,"server.mjs"),"");
  fs.writeFileSync(path.join(target,"package.json"),"{}");
  const result = requestRollback({dataDir,releaseId,releaseRoot:dataDir,currentLink:path.join(dataDir,"current")});
  assert.equal(result.status,409);
  assert.equal(fs.existsSync(path.join(dataDir,".rollback-request.json")),false);
});

test("activated service refuses missing SQLite files and a damaged marker", t => {
  const f = fixture(t);
  const old = process.env.WEBUI_STORE;
  t.after(() => {
    if (old === undefined) delete process.env.WEBUI_STORE;
    else process.env.WEBUI_STORE = old;
  });
  process.env.WEBUI_STORE = "sqlite";
  fs.writeFileSync(f.file+".active","bad");
  assert.throws(() => openStore(f),/Invalid activation/);
  fs.unlinkSync(f.file+".active");
  fs.unlinkSync(f.file);
  assert.throws(() => openStore(f),/Missing SQLite/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.storePath)),f.data);
});

test("verify rejects records whose body refers to a different thread", async t => {
  const f = fixture(t);
  const {DatabaseSync} = await import("node:sqlite");
  const db = new DatabaseSync(f.file);
  db.prepare("UPDATE records SET body=? WHERE key=?").run(JSON.stringify({id:"other"}),"t:a");
  db.close();
  assert.throws(() => readDatabase(f.file),/Thread key mismatch/);
});

test("weekly audit fails on missing data instead of reporting an empty week", t => {
  const { dataDir, file } = fixture(t);
  const audit = path.join(import.meta.dirname, "weekly-audit.mjs");
  const run = (dir) => JSON.parse(execFileSync(process.execPath, [audit, "--json", "--store", path.join(dir,"store.json"), "--quota-dir", dir], { encoding:"utf8" }));
  assert.equal(run(dataDir).storePath, file);
  assert.throws(() => run(path.join(dataDir,"missing")), err => err.status === 1 && JSON.parse(err.stdout).error.includes("store not found"));
});

test("rescue lists intact releases only and fails on missing pointers", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rescue-list-"));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const current = path.join(dir,"current");
  const env = { ...process.env, CURRENT_LINK:current, RELEASE_ROOT:dir };
  const list = () => execFileSync("bash", [path.join(import.meta.dirname,"rescue/zhimengyuan-rescue.sh"),"releases"], {env, encoding:"utf8",stdio:"pipe"});
  assert.throws(list, err => err.status === 1);
  const valid = path.join(dir,"release-001");
  fs.mkdirSync(valid);
  fs.writeFileSync(path.join(valid,"package.json"),"{}");
  fs.writeFileSync(path.join(valid,"server.mjs"),"");
  fs.symlinkSync(valid,current);
  fs.mkdirSync(path.join(dir,"release-002"));
  const resolved = fs.realpathSync(valid);
  assert.equal(list(), "current=" + resolved + "\n" + resolved + "\n");
});

test("idle lookups see writes by both connections, preserve ties, and never share mutable thread data", t=>{
  const options=fixture(t);
  const a=openStore(options), b=openStore(options);
  t.after(()=>{a.close();b.close()});
  const now=Date.now();
  assert.deepEqual(a.readFollowupThreads(now),[]);
  assert.equal(a.readWorkday(),undefined);
  const x=b.readStore();
  x.workday={jobs:[{checkAt:now}]};
  for(const th of x.threads){
    th.nativeSessions={agy:"a"};
    th.updatedAt=new Date(now-900000).toISOString();
  }
  b.writeStore(x);
  assert.equal(a.readWorkday().jobs[0].checkAt,now);
  const found=a.readFollowupThreads(now);
  assert.deepEqual(found.map(t=>t.id),["a","b"]);
  found[0].nativeSessions.agy="other";
  assert.equal(a.readFollowupThreads(now)[0].nativeSessions.agy,"a");
  assert.deepEqual(a.readFollowupThreads(now+1),[]);
  assert.equal(a.readFollowupThreads(now).length,2);
  const y=a.readStore();
  y.threads[0].updatedAt=new Date(now+3000).toISOString();
  y.threads[1].archived=true;
  a.writeStore(y);
  assert.deepEqual(a.readFollowupThreads(now+1).map(t=>t.id),["a"]);
  const z=b.readStore();
  z.threads[0].liveRun={status:"running"};
  b.writeStore(z);
  assert.deepEqual(a.readFollowupThreads(now+1),[]);
});

test("keyed detail sees external changes, conflicts and deletion without contaminating snapshots", t => {
  const options = fixture(t);
  const a = openStore(options), b = openStore(options);
  t.after(() => { a.close(); b.close(); });
  const first = a.readStore().threads[0];
  const key = a.snapshotKey(first);
  const detail = a.readThread("a");
  assert.equal(a.snapshotKey(detail), key);
  assert.deepEqual(detail, first);
  assert.equal(a.snapshotKey(detail), undefined);
  detail.title = "local";
  const other = b.readStore();
  other.threads[0].title = "external";
  b.writeStore(other);
  assert.equal(a.readThread("a").title, "external");
  const current = a.readStore().threads[0];
  assert.notEqual(a.snapshotKey(current), key);
  assert.throws(() => a.mergeThread(detail, current), { statusCode: 409 });
  const latest = b.readStore();
  latest.threads.shift();
  b.writeStore(latest);
  assert.equal(a.readThread("a"), undefined);
});

test("SQLite projected pages share a revision, refresh uncertain rows and invalidate on commits from either connection", t => {
  const f = fixture(t);
  const a = openStore(f), b = openStore(f);
  t.after(() => { a.close(); b.close(); });
  const memo = new WeakMap();
  const calls = { a: 0, b: 0 };
  const project = row => {
    const key = a.snapshotKey(row);
    calls[row.id]++;
    const summary = { id: row.id, title: row.title };
    if (row.id === "a") memo.set(key, summary);
    return summary;
  };
  const read = (...args) => a.readThreadView(memo, project, ...args);
  const first = read();
  assert.deepEqual(read(0, 1).threads, [{ id:"a", title:"a" }]);
  assert.deepEqual(calls, { a:1, b:1 });
  assert.throws(() => a.writeStore(first), /snapshot/);
  const other = b.readStore();
  other.threads[0].title = "external";
  b.writeStore(other);
  assert.equal(first.detail("a").title, "a");
  assert.equal(read().threads[0].title, "external");
  const stale = b.readStore();
  const here = a.readStore();
  here.threads[0].title = "local";
  a.writeStore(here);
  stale.threads[0].title = "conflict";
  assert.throws(() => b.writeStore(stale), {statusCode:409});
  assert.equal(read().threads[0].title, "local");
  assert.deepEqual(calls, { a:3, b:3 });
  const remove = b.readStore();
  remove.threads.shift();
  b.writeStore(remove);
  assert.deepEqual(read().threads, [{ id:"b", title:"b" }]);
});
