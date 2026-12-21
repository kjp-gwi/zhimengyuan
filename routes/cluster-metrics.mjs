import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const execFile = promisify(execFileCallback);
const clamp = value => Math.max(0, Math.min(100, value));
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const files = ['/proc/stat', '/proc/meminfo', '/proc/loadavg', '/proc/net/dev', '/proc/uptime'];

export class RingBuffer {
  constructor() { this.points = []; }
  push(point) { this.points.push(point); if (this.points.length > 30) this.points.shift(); }
  values() { return this.points.slice(); }
}

export async function loadNodes(env = process.env) {
  const defaultFile = env.DATA_DIR ? join(env.DATA_DIR, 'cluster-nodes.json') : null;
  const filePath = env.CLUSTER_NODES_FILE || (defaultFile && existsSync(defaultFile) ? defaultFile : null);
  const raw = env.CLUSTER_NODES_JSON || (filePath ? await readFile(filePath, 'utf8') : null);
  const nodes = raw ? JSON.parse(raw) : [{ id: 'local', name: '本机', role: '', type: 'local' }];
  if (!Array.isArray(nodes)) throw new Error('节点配置必须是 JSON 数组');
  const ids = new Set();
  return nodes.map(node => {
    if (!node || typeof node.id !== 'string' || !node.id || ids.has(node.id)
      || !['local', 'ssh'].includes(node.type)
      || (node.name != null && typeof node.name !== 'string')
      || (node.role != null && typeof node.role !== 'string')
      || (node.type === 'ssh' && (typeof node.sshTarget !== 'string'
        || !node.sshTarget || /^[\s-]|[\r\n\0]/.test(node.sshTarget)))
      || (node.sshConfig != null && (typeof node.sshConfig !== 'string' || /[\r\n\0]/.test(node.sshConfig)))
      || (node.disks != null && (!Array.isArray(node.disks)
        || node.disks.some(p => typeof p !== 'string' || !p.startsWith('/') || /[\r\n\0]/.test(p))))) {
      throw new Error('节点配置无效：检查唯一 id、type、SSH 参数和磁盘路径');
    }
    ids.add(node.id);
    return { ...node, name: node.name || node.id, role: node.role || '', disks: node.disks ?? ['/', '/data'] };
  });
}

function cpuSnapshot(text) {
  // guest/guest_nice are already included in user/nice.
  const ticks = text.split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
  if (ticks.length < 4 || ticks.some(n => !Number.isFinite(n))) throw new Error('CPU 数据无效');
  return { total: ticks.reduce((a, b) => a + b, 0), idle: ticks[3] + (ticks[4] || 0) };
}

function metrics(first, snapshots, diskOutput, mounts) {
  const [stat, meminfo, load, net, uptime] = snapshots;
  const before = cpuSnapshot(first), after = cpuSnapshot(stat);
  const mem = Object.fromEntries([...meminfo.matchAll(/^(\w+):\s+(\d+)/gm)].map(m => [m[1], Number(m[2])]));
  if (!mem.MemTotal || !Number.isFinite(Number(load.split(/\s+/)[0]))) throw new Error('采集数据无效');
  const totalMb = mem.MemTotal / 1024;
  const available = mem.MemAvailable ?? ((mem.MemFree || 0) + (mem.Buffers || 0) + (mem.Cached || 0));
  const usedMb = Math.max(0, mem.MemTotal - available) / 1024;
  let rx = 0, tx = 0;
  for (const line of net.split('\n')) {
    const parts = line.trim().split(/[:\s]+/);
    if (parts.length >= 17 && parts[0] !== 'lo') { rx += Number(parts[1]); tx += Number(parts[9]); }
  }
  const disks = diskOutput.flatMap((text, i) => {
    const cols = text.trim().split('\n').at(-1).trim().split(/\s+/);
    return cols.length >= 6 && Number.isFinite(Number(cols[1]))
      ? [{ mount: mounts[i], totalGb: Number(cols[1]) / 1048576, usedGb: Number(cols[2]) / 1048576, pct: Number(cols[4].replace('%', '')) }] : [];
  });
  const elapsed = after.total - before.total;
  return {
    uptimeSec: Number(uptime.split(/\s+/)[0]),
    cpuPct: elapsed > 0 ? clamp(100 * (1 - (after.idle - before.idle) / elapsed)) : 0,
    load1m: Number(load.split(/\s+/)[0]),
    mem: { usedMb, totalMb, pct: clamp(100 * usedMb / totalMb) },
    swap: { usedMb: Math.max(0, (mem.SwapTotal || 0) - (mem.SwapFree || 0)) / 1024, totalMb: (mem.SwapTotal || 0) / 1024 },
    disks, net: { rxGb: rx / 1073741824, txGb: tx / 1073741824 },
  };
}

export async function collectNode(node, run = execFile) {
  const start = performance.now();
  let first, snapshots, disks;
  if (node.type === 'local') {
    first = await readFile(files[0], 'utf8');
    await delay(150);
    [snapshots, disks] = await Promise.all([
      Promise.all(files.map(file => readFile(file, 'utf8'))),
      Promise.all(node.disks.map(mount => run('df', ['-Pk', '--', mount], { timeout: 1000 })
        .then(result => result.stdout).catch(() => ''))),
    ]);
  } else {
    const separator = '\n__CLUSTER_SECTION__\n';
    const commands = ["cat /proc/stat", 'sleep 0.15', ...files.map(file => `cat ${file}`),
      ...node.disks.map(mount => `df -Pk -- ${quote(mount)} 2>/dev/null || true`)];
    // Sleep belongs between samples, not in its own output section.
    const remoteCmd = `${commands[0]}; ${commands[1]}; printf '${separator}'; ${commands.slice(2).join(`; printf '${separator}'; `)}`.replaceAll('\n', '\\n');
    const result = await run('ssh', ['-o', 'ConnectTimeout=3', '-o', 'BatchMode=yes',
      ...(node.sshConfig ? ['-F', node.sshConfig] : []), node.sshTarget, remoteCmd], { timeout: 6000 });
    const parts = result.stdout.split(separator);
    if (parts.length !== 6 + node.disks.length) throw new Error('远端采集数据不完整');
    first = parts[0]; snapshots = parts.slice(1, 6); disks = parts.slice(6);
  }
  return { ...metrics(first, snapshots, disks, node.disks), rttMs: Math.round(performance.now() - start) };
}

export function createClusterMetrics({ env = process.env, collect = collectNode, now = Date.now } = {}) {
  let cached, inFlight;
  const histories = new Map();
  return function getMetrics(refresh = false) {
    if (inFlight) return inFlight;
    if (!refresh && cached && now() - cached.updatedAt < 10_000) return Promise.resolve(cached);
    inFlight = (async () => {
      const config = await loadNodes(env);
      const active = new Set(config.map(node => node.id));
      for (const id of histories.keys()) if (!active.has(id)) histories.delete(id);
      const nodes = await Promise.all(config.map(async node => {
        const history = histories.get(node.id) || new RingBuffer();
        histories.set(node.id, history);
        const base = { id: node.id, name: node.name, role: node.role };
        try {
          const data = await collect(node);
          history.push({ ts: now(), cpuPct: data.cpuPct, memPct: data.mem.pct });
          return { ...base, online: true, ...data, history: history.values() };
        } catch {
          // Never echo exec errors: they contain SSH targets/config paths and stderr.
          return { ...base, online: false, rttMs: null, uptimeSec: null, cpuPct: null, load1m: null,
            mem: { usedMb: null, totalMb: null, pct: null }, swap: { usedMb: null, totalMb: null },
            disks: [], net: { rxGb: null, txGb: null }, history: history.values(), error: '节点采集失败或超时' };
        }
      }));
      cached = { updatedAt: now(), nodes };
      return cached;
    })().finally(() => { inFlight = null; });
    return inFlight;
  };
}

export function createClusterMetricsRouter({ authorized, sendJson, getMetrics = createClusterMetrics(), env = process.env }) {
  return async (req, res, pathname, searchParams) => {
    if (pathname !== '/api/cluster-metrics' || req.method !== 'GET') return false;
    res.setHeader('Cache-Control', 'no-store');
    if (!authorized(req)) { sendJson(res, 403, { error: 'Forbidden' }); return true; }
    const refresh = searchParams.get('refresh') === '1';
    if (env.CLUSTER_METRICS_UPSTREAM_URL) {
      try {
        const url = new URL(env.CLUSTER_METRICS_UPSTREAM_URL);
        if (refresh) url.searchParams.set('refresh', '1');
        const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
        sendJson(res, r.status, await r.json());
      } catch { sendJson(res, 502, { error: '节点采集代理不可用' }); }
      return true;
    }
    try { sendJson(res, 200, await getMetrics(refresh)); }
    catch { sendJson(res, 500, { error: '节点配置读取失败，请检查 CLUSTER_NODES_JSON / CLUSTER_NODES_FILE' }); }
    return true;
  };
}

if (process.argv.includes('--serve')) {
  const { createServer } = await import('node:http');
  const port = Number(process.env.CLUSTER_METRICS_PORT || 8915);
  const getMetrics = createClusterMetrics();
  createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname !== '/api/cluster-metrics' || req.method !== 'GET') { res.writeHead(404).end(); return; }
    try {
      const data = await getMetrics(url.searchParams.get('refresh') === '1');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
    } catch { res.writeHead(500, { 'Content-Type': 'application/json' }).end('{"error":"config"}'); }
  }).listen(port, '127.0.0.1', () => console.log(`cluster-metrics listening on 127.0.0.1:${port}`));
}
