import { api } from './api.js';
import { escHtml } from './markdown.js';

const number = value => Number.isFinite(value) ? value.toFixed(1) : '—';
const tone = pct => pct >= 90 ? 'danger' : pct >= 80 ? 'warning' : '';
const duration = seconds => `${Math.floor(seconds / 86400)}天 ${Math.floor(seconds % 86400 / 3600)}时 ${Math.floor(seconds % 3600 / 60)}分`;
function bar(label, used, total, unit, pct = total > 0 ? used / total * 100 : 0) {
  return `<div class="cluster-resource ${tone(pct)}"><div>${escHtml(label)} <span>${number(used)} / ${number(total)} ${unit} · ${number(pct)}%</span></div><progress max="100" value="${Math.max(0, Math.min(100, pct))}" aria-label="${escHtml(label)}"></progress></div>`;
}
function chart(history) {
  const points = key => history.map((p, i) => `${i * 240 / 29},${60 - Math.max(0, Math.min(100, p[key])) * .6}`).join(' ');
  return `<figure class="cluster-trend"><svg viewBox="0 0 240 60" role="img" aria-label="最近 ${history.length} 次采样，CPU 和内存趋势"><polyline class="cluster-cpu" points="${points('cpuPct')}"/><polyline class="cluster-memory" points="${points('memPct')}"/></svg><figcaption><span>CPU</span> · 内存（最近 ${history.length}/30 点）</figcaption></figure>`;
}
function card(node) {
  const heading = `<h3><i class="cluster-dot ${node.online ? 'online' : ''}" aria-hidden="true"></i>${escHtml(node.name)} <small>${escHtml(node.role)}</small></h3>`;
  if (!node.online) return `<article class="cluster-card">${heading}<p>离线 · ${escHtml(node.error || '采集失败')}</p>${chart(node.history)}</article>`;
  return `<article class="cluster-card">${heading}<p>在线 · ${number(node.rttMs)} ms · 运行 ${duration(node.uptimeSec)}</p><p>CPU ${number(node.cpuPct)}% · load1m ${number(node.load1m)}</p>
    ${bar('内存', node.mem.usedMb, node.mem.totalMb, 'MB', node.mem.pct)}
    ${bar('Swap', node.swap.usedMb, node.swap.totalMb, 'MB')}
    ${node.disks.map(d => bar(d.mount, d.usedGb, d.totalGb, 'GB', d.pct)).join('')}
    <p>累计 RX ${number(node.net.rxGb)} GB · TX ${number(node.net.txGb)} GB</p>${chart(node.history)}</article>`;
}

const button = document.getElementById('cluster-metrics-btn');
button?.addEventListener('click', () => {
  const dialog = document.createElement('dialog');
  dialog.className = 'cluster-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'cluster-title');
  dialog.innerHTML = `<header><h1 id="cluster-title">节点监控</h1><button type="button" class="mini-chip-btn" data-refresh>刷新</button><button type="button" class="mini-chip-btn" data-close autofocus aria-label="关闭节点监控">关闭</button></header><p class="cluster-status" role="status">正在采集…</p><div class="cluster-grid"></div><footer>按需采集 · 每 10 秒更新 · 延迟为采集往返耗时（含 CPU 采样）</footer>`;
  document.body.append(dialog);
  const status = dialog.querySelector('.cluster-status');
  const refresh = dialog.querySelector('[data-refresh]');
  const controller = new AbortController();
  let timer, pending = false, closed = false;
  async function update(force = false) {
    if (pending || closed) return;
    pending = true; refresh.disabled = true;
    try {
      const data = await api(`/api/cluster-metrics${force ? '?refresh=1' : ''}`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]), cache: 'no-store',
      });
      if (closed) return;
      dialog.querySelector('.cluster-grid').innerHTML = data.nodes.map(card).join('');
      status.textContent = `更新于 ${new Date(data.updatedAt).toLocaleTimeString()}`;
    } catch (error) {
      if (!closed) status.textContent = `采集失败：${error.message}`;
    } finally { pending = false; refresh.disabled = false; }
  }
  function cleanup() {
    if (closed) return;
    closed = true; clearInterval(timer); controller.abort();
    dialog.remove();
  }
  function close() { dialog.close(); cleanup(); }
  dialog.addEventListener('close', cleanup);
  dialog.querySelector('[data-close]').addEventListener('click', close);
  refresh.addEventListener('click', () => update(true));
  if (!('closedBy' in dialog)) {
  let backdropDown = false;
  const outside = event => {
    const box = dialog.getBoundingClientRect();
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  };
  dialog.addEventListener('pointerdown', event => { backdropDown = outside(event); });
  dialog.addEventListener('pointerup', event => { if (backdropDown && outside(event)) close(); backdropDown = false; });
  }
  dialog.showModal();
  update(); timer = setInterval(update, 10_000);
});
