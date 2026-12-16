import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {localAccess,localOwner} from '../backend/local-access.mjs';
import {getGitStatus} from '../backend/git-service.mjs';

test('fresh workspace has a branch before its first commit', async t => {
  const dir = mkdtempSync(path.join(tmpdir(),'garden-empty-'));
  t.after(()=>rmSync(dir,{recursive:true, force:true}));
  execFileSync('git',['init','-q','-b','main',dir]);
  const status = await getGitStatus(dir);
  assert.equal(status.branch,'main');
  assert.deepEqual(status.recentCommits,[]);
});

test('local login requires a password and a local same-origin request', async t => {
  const password = randomBytes(24).toString('hex');
  const guard = localAccess(password);
  const server = http.createServer((req,res)=>{
    if(guard(req,res)) res.writeHead(localOwner(req) ? 204 : 403).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const authorization = 'Basic '+Buffer.from('garden:'+password).toString('base64');
  const status = async headers => (await fetch(origin,{headers})).status;
  assert.equal(await status({}),401);
  assert.equal(await status({authorization:'Basic bad'}),401);
  assert.equal(await status({authorization,origin:'https://example.org'}),403);
  assert.equal(await status({authorization,origin}),204);
});
