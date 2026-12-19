import { uncertain, settled } from "../lib/execution-state.mjs";
// Bridge from the zhimengyuan WebUI to the Hermes orchestrator service (127.0.0.1:8910).
// The WebUI keeps its local regex rules only as a degraded fallback when Hermes is unreachable.
const base = process.env.HERMES_API_URL || '';
async function call(p, body, timeout = 60000) {
  if (!base) throw new Error("HERMES_API_URL is not configured");
  const res = await fetch(base + p, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(timeout),
    headers: { authorization: `Bearer ${process.env.HERMES_API_TOKEN || ''}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Hermes HTTP ${res.status}`);
  return data;
}
const toUiStep = (s) => ({ id: s.id, order: s.order, role: s.role, label: s.label, instruction: s.instruction,
  providerId: s.provider, providerName: s.providerName || s.provider, modelId: s.model || '默认模型', status: s.status || 'pending',
  candidates: (s.candidates || []).map((c) => ({ provider: c.provider, providerName: c.providerName, model: c.model, score: c.score })),
  score: s.score ?? null, error: s.error || null });

export async function hermesPlan(task) {
  const plan = await call('/v1/plan', { task });
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  return { planner: plan?.planner || 'hermes', intent: plan?.intent || null, steps: steps.map(toUiStep) };
}
export async function hermesStart(task, steps, meta) {
  return call('/v1/runs', { task, steps, source: 'webui', meta });
}
export async function hermesRun(id) { return call(`/v1/runs/${id}`, null, 15000); }
export async function hermesRuns(limit = 20) { return call(`/v1/runs?limit=${limit}`, null, 10000); }
export async function hermesDoctor() { return call('/v1/admin/doctor', null, 3000); }
export async function hermesCancel(id, reason = '用户手动停止') {
  return call(`/v1/runs/${encodeURIComponent(id)}/cancel`, { reason }, 15000);
}
export function subscribeHermesEvents(onEvent, { signal, onStatusChange } = {}) {
  if (!base) return;
  let lastSeq = 0;
  let lastEpoch = '';
  let stopped = false;
  signal?.addEventListener('abort', () => { stopped = true; }, { once: true });
  (async () => {
    let backoff = 1000;
    while (!stopped) {
      try {
        const epochQ = lastEpoch ? `&epoch=${encodeURIComponent(lastEpoch)}` : '';
        const res = await fetch(`${base}/v1/events?since=${lastSeq}${epochQ}`, {
          headers: { authorization: `Bearer ${process.env.HERMES_API_TOKEN || ''}`, accept: 'text/event-stream' },
          signal,
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        onStatusChange?.(true);
        backoff = 1000;
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const lines = frame.split('\n');
            const evType = (lines.find((l) => l.startsWith('event:')) || '').slice(6).trim();
            const dl = lines.find((l) => l.startsWith('data:'));
            if (!dl) continue;
            let ev;
            try { ev = JSON.parse(dl.slice(5).trim()); } catch { continue; }
            if (ev.epoch && ev.epoch !== lastEpoch) {
              lastEpoch = ev.epoch;
              lastSeq = 0;
            }
            if (evType === 'hello') continue;
            if (typeof ev.seq === 'number' && ev.seq > lastSeq) lastSeq = ev.seq;
            try { onEvent?.(ev); } catch {}
          }
        }
      } catch {
        onStatusChange?.(false);
        if (stopped) break;
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 15000);
      }
    }
  })();
}

/** Applies orchestrator run state onto a WebUI thread. Returns true when the run is terminal. */
export function applyRun(thread, run) {
  const now = new Date().toISOString();
  const safeRun = run && typeof run === 'object' ? run : {};
  if (thread.liveRun?.attemptId || thread.liveRun?.status === "paused") return false;
  if (safeRun.id && thread.workflow?.runId && safeRun.id !== thread.workflow.runId) return false;
  if (safeRun.id && safeRun.id === thread.liveRun?.hermesRunId && settled(thread.liveRun)) {
    if (["running","planning"].includes(safeRun.status) || uncertain(safeRun)) return true;
    if (thread.workflow?.status && thread.workflow.status !== safeRun.status) {
      thread.workflow.conflictingReceipt = {status:safeRun.status,checkedAt:now};
      thread.liveRun.status = "unknown";
      thread.liveRun.outcomeUnknown = true;
      return false;
    }
  }
  if (thread.workflow?.conflictingReceipt) return false;
  if (uncertain(safeRun) || !["planning","running","completed","partial","failed","interrupted","cancelled"].includes(safeRun.status)) {
    thread.liveRun = {...thread.liveRun,status:"unknown",outcomeUnknown:true,checkedAt:now};
    return false;
  }
  const steps = Array.isArray(safeRun.steps) ? safeRun.steps : [];
  const events = Array.isArray(safeRun.events) ? safeRun.events : [];
  const runId = safeRun.id || thread.workflow?.runId || 'unknown';
  thread.workflow ||= { id: runId, runId, steps: [], status: safeRun.status || 'unknown', createdAt: now };
  thread.turns ||= [];
  thread.workflow.steps = steps.map(toUiStep);
  thread.workflow.status = safeRun.status || 'unknown';
  thread.workflow.planner = safeRun.planner;
  const busy = ['planning', 'running'].includes(safeRun.status);
  const uiStatus = busy ? 'running' : (safeRun.status === 'completed' ? 'completed' : ['cancelled','interrupted'].includes(safeRun.status) ? 'interrupted' : 'failed');
  let runError = null;
  if (!busy && uiStatus === 'failed') {
    const failedStep = steps.find((s) => s?.status === 'failed' && s?.error);
    runError = safeRun.error
      || (failedStep ? `步骤 ${failedStep.order}「${failedStep.label}」失败：${failedStep.error}` : null)
      || (safeRun.summary ? String(safeRun.summary).split('\n').find((l) => l.trim()) : null)
      || null;
  }
  thread.liveRun = { ...(thread.liveRun || {}), provider: 'hermes', hermesRunId: runId, status: uiStatus, outcomeUnknown:false, error: runError, checkedAt: now,
    items: [
      { id: `${runId}-plan`, type: 'plan', status: busy ? 'inProgress' : 'completed', title: `Hermes 编排（${safeRun.planner || '规划中'}）`,
        steps: steps.map((s) => ({ step: `${s.order}. ${s.label} → ${s.providerName || s.provider || '待分配'}${s.attempts?.length > 1 ? `（尝试 ${s.attempts.length} 次）` : ''}`, status: s.status || 'pending' })) },
      ...events.slice(-12).map((e, i) => ({ id: `${runId}-ev-${i}`, type: 'agentMessage', status: 'completed', text: String(e?.text ?? '') })),
    ] };
  thread.workflow.postedSteps ||= [];
  for (const s of steps) {
    const postedKey = `${runId}:${s?.id}`;
    if (s?.status === 'completed' && s.output && !thread.workflow.postedSteps.includes(postedKey) && !thread.turns.some((t) => t.id === `turn-${runId}-${s.id}`)) {
      thread.workflow.postedSteps.push(postedKey);
      thread.turns.push({ id: `turn-${runId}-${s.id}`, role: 'assistant', provider: s.provider, model: s.model,
        content: `**[步骤 ${s.order}/${steps.length} · ${s.label}]**（质检 ${s.score ?? '—'}/10）\n\n${s.output}`, createdAt: now });
    }
  }
  if (!busy && !thread.turns.some((t) => t.id === `turn-${runId}-final`)) {
    const head = { completed: '✅ **Hermes 工作流完成**', partial: '⚠️ **Hermes 工作流部分完成**', cancelled: '⏸ **Hermes 工作流已取消**', interrupted: '⏸ **Hermes 工作流被中断**' }[safeRun.status] || '❌ **Hermes 工作流失败**';
    thread.turns.push({ id: `turn-${runId}-final`, role: 'system', provider: 'system', content: `${head}\n\n${safeRun.summary || safeRun.error || ''}`, createdAt: now });
    thread.liveRun.completedAt = now;
  }
  thread.updatedAt = now;
  return !busy;
}
