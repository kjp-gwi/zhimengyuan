import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { JSDOM } from 'jsdom';
import { RingBuffer, loadNodes, collectNode, createClusterMetrics, createClusterMetricsRouter } from '../routes/cluster-metrics.mjs';

const local = { id: 'local', name: '本机', role: '', type: 'local', disks: ['/'] };
const data = { rttMs: 1, uptimeSec: 1, cpuPct: 20, load1m: .1, mem: { usedMb: 1, totalMb: 2, pct: 50 }, swap: { usedMb: 0, totalMb: 0 }, disks: [], net: { rxGb: 0, txGb: 0 } };

test('local collection returns complete finite metrics from real proc and df', async () => {
  const result = await collectNode(local);
  for (const key of ['rttMs', 'uptimeSec', 'cpuPct', 'load1m']) assert.ok(Number.isFinite(result[key]), key);
  for (const key of ['mem', 'swap', 'net']) for (const value of Object.values(result[key])) assert.ok(Number.isFinite(value));
  assert.ok(result.cpuPct >= 0 && result.cpuPct <= 100);
  assert.ok(result.mem.pct >= 0 && result.mem.pct <= 100);
  assert.equal(result.disks[0].mount, '/');
  assert.ok(result.disks[0].totalGb > 0);
});

test('RingBuffer truncates to latest 30 samples and returns a copy', () => {
  const ring = new RingBuffer();
  for (let ts = 0; ts < 35; ts++) ring.push({ ts, cpuPct: ts, memPct: ts });
  assert.equal(ring.values().length, 30);
  assert.equal(ring.values()[0].ts, 5);
  ring.values().pop();
  assert.equal(ring.values().length, 30);
});

test('unconfigured defaults to local; file config and JSON precedence work', async () => {
  assert.equal((await loadNodes({}))[0].type, 'local');
  assert.equal((await loadNodes({})).length, 1);
  const dir = await mkdtemp(join(tmpdir(), 'cluster-metrics-'));
  try {
    const file = join(dir, 'nodes.json');
    await writeFile(file, JSON.stringify([local]));
    assert.deepEqual((await loadNodes({ CLUSTER_NODES_FILE: file }))[0], local);
    assert.deepEqual(await loadNodes({ CLUSTER_NODES_JSON: '[]', CLUSTER_NODES_FILE: file }), []);
    await assert.rejects(loadNodes({ CLUSTER_NODES_JSON: '[{"id":"bad","type":"shell"}]' }));
    await assert.rejects(loadNodes({ CLUSTER_NODES_JSON: JSON.stringify([local, local]) }));
  } finally { await rm(dir, { recursive: true }); }
});

test('10 second cache, refresh, in-flight merging and history retention', async () => {
  let clock = 1000, count = 0, release;
  const get = createClusterMetrics({ env: {}, now: () => clock, collect: async () => {
    count++;
    await new Promise(resolve => { release = resolve; });
    return data;
  } });
  const first = get();
  assert.equal(first, get(true));
  await new Promise(resolve => setImmediate(resolve)); release();
  const snapshot = await first;
  assert.equal(count, 1);
  clock += 9999;
  assert.equal(await get(), snapshot);
  clock++;
  const next = get();
  assert.equal(next, get());
  await new Promise(resolve => setImmediate(resolve)); release(); await next;
  assert.equal(count, 2);
  for (let i = 0; i < 32; i++) {
    const forced = get(true);
    assert.equal(forced, get(true));
    await new Promise(resolve => setImmediate(resolve)); release(); await forced;
  }
  const latest = await get();
  assert.equal(latest.nodes[0].history.length, 30);
  assert.equal(snapshot.nodes[0].history.length, 1);
});

test('SSH failure degrades one node, masks connection details and preserves local result', async () => {
  const remote = { ...local, id: 'remote', type: 'ssh', sshTarget: `test-${process.pid}` };
  let sshCalls = 0;
  const get = createClusterMetrics({ env: { CLUSTER_NODES_JSON: JSON.stringify([remote, local]) }, collect: node => node.type === 'local' ? Promise.resolve(data) : collectNode(node, async (cmd, args, options) => {
    sshCalls++;
    assert.equal(cmd, 'ssh');
    assert.deepEqual(args.slice(0, 4), ['-o', 'ConnectTimeout=3', '-o', 'BatchMode=yes']);
    assert.equal(options.timeout, 6000);
    throw new Error(`secret ${node.sshTarget}`);
  }) });
  const result = await get();
  assert.equal(sshCalls, 1);
  assert.equal(result.nodes[0].online, false);
  assert.equal(result.nodes[1].online, true);
  assert.doesNotMatch(result.nodes[0].error, /secret|test-/);
});

test('SSH single-line command protocol parses real shell output and safely quotes disks', async () => {
  const dir = await mkdtemp(join(tmpdir(), "cluster-'quote-"));
  try {
    const remote = { ...local, type: 'ssh', sshTarget: `test-${process.pid}`, sshConfig: '/dev/null', disks: ['/', dir] };
    const result = await collectNode(remote, async (cmd, args) => {
      assert.deepEqual(args.slice(4, 6), ['-F', '/dev/null']);
      const script = args.at(-1);
      assert.ok(!script.includes('\n'));
      return promisify(execFile)('sh', ['-c', script], { timeout: 4000 });
    });
    assert.ok(Number.isFinite(result.mem.pct));
    assert.deepEqual(result.disks.map(d => d.mount), ['/', dir]);
  } finally { await rm(dir, { recursive: true }); }
});

test('route rejects unauthorized requests without collection and supports forced refresh', async () => {
  let authorized = false, calls = 0, response;
  const route = createClusterMetricsRouter({ authorized: () => authorized, sendJson: (_res, status, body) => { response = { status, body }; }, getMetrics: async refresh => { calls++; assert.equal(refresh, true); return { nodes: [] }; } });
  const res = { setHeader() {} };
  assert.equal(await route({ method: 'GET' }, res, '/other', new URLSearchParams()), false);
  await route({ method: 'GET' }, res, '/api/cluster-metrics', new URLSearchParams());
  assert.equal(response.status, 403); assert.equal(calls, 0);
  authorized = true;
  await route({ method: 'GET' }, res, '/api/cluster-metrics', new URLSearchParams('refresh=1'));
  assert.equal(response.status, 200); assert.equal(calls, 1);
});

test('panel polls only while open, refreshes, escapes node text and cleans up on Esc/backdrop', async () => {
  const dom = new JSDOM('<button id="cluster-metrics-btn">节点监控</button>', { url: 'http://localhost/' });
  const keys = ['window', 'document', 'fetch', 'setInterval', 'clearInterval'];
  const originals = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  let tick, cleared = 0, calls = [], requestSignal;
  Object.assign(globalThis, { window: dom.window, document: dom.window.document,
    setInterval(fn, ms) { assert.equal(ms, 10_000); tick = fn; return 1; }, clearInterval() { cleared++; },
    fetch: async (url, options) => { calls.push(url); requestSignal = options.signal; return { ok: true, json: async () => ({ updatedAt: 1000, nodes: [{ ...data, id: 'local', name: '<img src=x>', role: 'test', online: true, history: [{ ts: 1, cpuPct: 20, memPct: 50 }], mem: { usedMb: 90, totalMb: 100, pct: 90 } }] }) }; },
  });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new dom.window.Event('close')); };
  try {
    await import('../public/js/cluster-metrics.js');
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const button = document.getElementById('cluster-metrics-btn');
    assert.equal(calls.length, 0);
    button.click(); await flush();
    let dialog = document.querySelector('dialog');
    assert.equal(dialog.querySelectorAll('article').length, 1);
    assert.equal(dialog.querySelectorAll('img').length, 0);
    assert.ok(dialog.querySelector('.danger progress'));
    assert.equal(dialog.querySelectorAll('polyline').length, 2);
    dialog.querySelector('[data-refresh]').click(); await flush();
    assert.match(calls.at(-1), /refresh=1$/);
    await tick();
    assert.equal(calls.length, 3);
    const canceled = !dialog.dispatchEvent(new dom.window.Event('cancel', { cancelable: true }));
    if (!canceled) dialog.close();
    assert.equal(cleared, 1); assert.equal(document.querySelector('dialog'), null);
    assert.equal(requestSignal.aborted, true);
    await tick(); assert.equal(calls.length, 3);
    button.click(); await flush();
    dialog = document.querySelector('dialog');
    dialog.dispatchEvent(new dom.window.MouseEvent('pointerdown', { clientX: -1, clientY: -1 }));
    dialog.dispatchEvent(new dom.window.MouseEvent('pointerup', { clientX: -1, clientY: -1 }));
    assert.equal(cleared, 2); assert.equal(document.querySelector('dialog'), null);
  } finally { Object.assign(globalThis, originals); dom.window.close(); }
});
