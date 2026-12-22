import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, linkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initialize } from "../lib/sqlite-store.mjs";
import { localAccess } from "../backend/local-access.mjs";

test("only saved assistant results open as authenticated previews or downloads", async t => {
  const dir = mkdtempSync(join(tmpdir(), "chat-files-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const root = join(dir, "artifacts"), exports = join(dir, "exports");
  mkdirSync(root);
  mkdirSync(exports);
  Object.assign(process.env, { DATA_DIR:dir, DEFAULT_WORKSPACE_PATH:dir, CHAT_EXPORT_DIR:exports });
  const file = join(root, "方案 1.pdf");
  writeFileSync(file, "sample bytes");
  writeFileSync(join(root, "page.html"), "<h1>file</h1>");
  writeFileSync(join(exports, "photo.png"), "original");
  writeFileSync(join(root, "secrets.json"), "{}");
  writeFileSync(join(dir, "outside.txt"), "private");
  symlinkSync(dir, join(root,"redirect"));
  linkSync(join(dir, "outside.txt"), join(root, "copy.txt"));
  const content = [
    "[报告](artifacts/方案%201.pdf) [重复](<artifacts/方案 1.pdf>)",
    "![原图](sandbox:/mnt/data/photo.png) [网页](artifacts/page.html)",
    "[外部](https://example.org/no.pdf) [越界](artifacts/../outside.txt)",
    "artifacts/redirect/outside.txt artifacts/copy.txt artifacts/secrets.json",
  ].join("\n");
  const turns = [{id:"u",role:"user",content},{id:"a",role:"assistant",content},
    {id:"other",role:"assistant",content},{id:"import",role:"assistant",content,imported:true},
    {id:"expired",role:"assistant",content,createdAt:"2000-01-01T00:00:00Z"}];
  initialize(join(dir,"store.sqlite"),{workspaces:[{id:"w",path:dir}],threads:[{id:"q",workspaceId:"w",turns}]});
  writeFileSync(join(dir,"store.sqlite.active"),"0".repeat(64));
  const {createServer} = await import("../server.mjs");
  const server = createServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const base = "http://127.0.0.1:"+server.address().port+"/api/chat-files/q/";
  assert.equal((await fetch(base+"a")).status,403);
  const password = randomUUID(), app = createServer({guard:localAccess(password)});
  app.listen(0,"127.0.0.1");
  await once(app,"listening");
  t.after(()=>app.close());
  const get = (suffix,headers={}) => fetch(base.replace(String(server.address().port),String(app.address().port))+suffix,
    {headers:{Authorization:"Basic "+Buffer.from("garden:"+password).toString("base64"),...headers}});
  assert.equal((await get("u")).status,404);
  assert.equal((await get("import")).status,404);
  assert.deepEqual((await (await get("expired")).json()).files,[]);
  delete process.env.CHAT_EXPORT_DIR;
  assert.deepEqual((await (await get("a")).json()).files.map(f=>f.name),["方案 1.pdf","page.html"]);
  process.env.CHAT_EXPORT_DIR = exports;
  const {files} = await (await get("a")).json();
  assert.deepEqual(files.map(f => f.name),["方案 1.pdf","photo.png","page.html"]);
  assert.equal(files[0].refs.length,2);
  const resource = i => "a/"+files[i].key;
  assert.equal((await get("other/"+files[0].key)).status,404);
  const download = await get(resource(0));
  assert.match(download.headers.get("content-disposition"),/^attachment;.*%20/);
  assert.equal(await download.text(),"sample bytes");
  assert.equal((await get(resource(0)+"/preview")).headers.get("content-type"),"application/pdf");
  const preview = await get(resource(1)+"/preview",{Range:"bytes=1-3"});
  assert.equal(preview.status,206);
  assert.equal(await preview.text(),"rig");
  assert.equal((await get(resource(1),{Range:"bytes=100-"})).status,416);
  assert.equal((await get(resource(2)+"/preview")).status,404);
  writeFileSync(file,"replaced");
  assert.equal((await get(resource(0))).status,404);
});
