import { uncertain, startRefusal } from "../lib/execution-state.mjs";
import { modelServiceTiers } from '../lib/effort.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = process.env.WORKBENCH_URL || "";
function headers() {
  // WORKBENCH_ACCESS_TOKEN is the canonical name; CODEX_WEBUI_ACCESS_TOKEN is kept for backward
  // compatibility during the transition period and will be removed after the old WebUI service retires.
  const token = process.env.WORKBENCH_ACCESS_TOKEN || process.env.CODEX_WEBUI_ACCESS_TOKEN;
  if (!token) throw new Error('Workbench access token not configured (set WORKBENCH_ACCESS_TOKEN)');
  return {'authorization': `Bearer ${token}`, 'content-type': 'application/json'};
}
// Q03: combine a timeout signal with an optional external abort signal
function combineSignals(timeoutMs, externalSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeout, externalSignal]);
  // Fallback for Node < 20.3
  const ac = new AbortController();
  const abort = (reason) => ac.abort(reason);
  if (externalSignal.aborted) { ac.abort(externalSignal.reason); return ac.signal; }
  externalSignal.addEventListener('abort', () => abort(externalSignal.reason), { once: true });
  timeout.addEventListener('abort', () => abort(timeout.reason), { once: true });
  return ac.signal;
}
async function read(endpoint, body, timeoutMs = 30000, signal) {
  if (!base) throw new Error("WORKBENCH_URL is not configured");
  const response = await fetch(base + endpoint, {headers:headers(), method:body ? 'POST':'GET',
    body:body ? JSON.stringify(body):undefined, signal:combineSignals(timeoutMs, signal)});
  const data = await response.json();
  if (!response.ok || data.error) {
    const err = new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error || response.status));
    err.httpStatus = response.status;
    if (["turn/start","agent/turn/start"].includes(body?.method) &&
        (response.status === 409 || (response.ok && data.type === "rpc/error"))) {
      const refusal = startRefusal(data.error);
      if (refusal) throw Object.assign(new Error(refusal),{definitive:true,admissionBlocked:true});
    }
    const rejected = [400,401,403,404,422,429].includes(response.status) ||
      (response.ok && data.type === "rpc/error" && /RESOURCE_EXHAUSTED|invalid (model|input)|unsupported (model|effort)/i.test(err.message));
    err.definitive = rejected || (response.status === 409 && body?.method?.endsWith("turn/steer") &&
      /No trusted running turn to steer/i.test(err.message));
    throw err;
  }
  return data;
}
export async function agyPool(payload) {
  try {
    return await read('/api/agy-pool',payload,10000);
  } catch (error) {
    if (error.httpStatus===409) return {error:'unavailable'};
    throw error;
  }
}
export async function rpc(method, params={}, timeoutMs = 30000, signal) {
  const reply = await read('/api/rpc', {id:crypto.randomUUID(), method, params}, timeoutMs, signal);
  if (reply.type !== 'rpc/result') { const error=new Error(JSON.stringify(reply.error || reply)); throw error; }
  return reply.result;
}
function normalizeExpiryDate(value) {
  if (!value) return null;
  const str = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const ms = Date.parse(str);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}
function readCodexSubscriptionExpiry() {
  const candidates = [
    process.env.CODEX_AUTH_FILE,
  ].filter(Boolean);
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const idToken = parsed?.tokens?.id_token || parsed?.id_token || '';
      if (typeof idToken !== 'string') continue;
      const parts = idToken.split('.');
      if (parts.length !== 3) continue;
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      const until = claims?.['https://api.openai.com/auth']?.chatgpt_subscription_active_until;
      const normalized = normalizeExpiryDate(until);
      if (normalized) return normalized;
    } catch { /* ignore unreadable codex auth */ }
  }
  return null;
}
function formatResetCountdown(resetsAtSec) {
  if (!resetsAtSec || !Number.isFinite(Number(resetsAtSec))) return '滚动窗口';
  const diffMs = Number(resetsAtSec) * 1000 - Date.now();
  if (diffMs <= 0) return '即将重置';
  const mins = Math.floor(diffMs / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;
  if (days > 0) return `${days}d${hours}h`;
  if (hours > 0) return `${hours}h${remMins}m`;
  return `${Math.max(1, remMins)}m`;
}
export async function quotaSnapshot(forceRefresh = false, { provider: targetProvider = '', previous = null, timeoutMs = 8000 } = {}) {
  const qs = forceRefresh ? '?refresh=1' : '';
  const endpoints={claude:'/api/claude-rate-limits'+qs, codex:'/api/relay-rate-limits'+qs, agy:'/api/agy-rate-limits?refresh=1'};
  const prevByProvider = new Map(Array.isArray(previous?.items) ? previous.items.map(it => [it.provider, it]) : []);
  const onlyOne = targetProvider && Object.prototype.hasOwnProperty.call(endpoints, targetProvider) && prevByProvider.size > 0;
  const items=await Promise.all(Object.entries(endpoints).map(async ([provider,url])=>{
    const prev = prevByProvider.get(provider);
    if (onlyOne && provider !== targetProvider && prev) {
      return {
        ...prev,
        resetIn: prev.resetsAt ? formatResetCountdown(prev.resetsAt) : prev.resetIn,
        secondaryResetIn: prev.secondaryResetsAt ? formatResetCountdown(prev.secondaryResetsAt) : (prev.secondaryResetIn || null),
      };
    }
    try {
      const raw=await read(url, undefined, timeoutMs);
      const snapshot = provider === 'agy' && raw.currentAccountId && raw.account?.id !== raw.currentAccountId
        ? raw.accounts?.find(account => account.id === raw.currentAccountId)
        : raw;
      const observed=Number(snapshot?.updatedAt);
      const stale=!observed || snapshot?.stale || Date.now()-observed>15*60*1000;
      const primary=snapshot?.rateLimits?.primary;
      const secondary=snapshot?.rateLimits?.secondary;
      const value = primary?.usedPercent == null ? NaN : Number(primary.usedPercent);
      const missingAgyQuota = provider === 'agy' && !Number.isFinite(value);
      const missingReason = snapshot?.error === 'ineligible'
        ? '当前 AGY 账号需要 Google 验证'
        : '当前 AGY 账号暂无额度数据';
      const secPct=Number(secondary?.usedPercent);
      const winMins=Number(primary?.windowDurationMins);
      const winText=winMins===300?'5h 窗口':(winMins===10080?'周窗口':(winMins?`${Math.round(winMins/60)}h 窗口`:'当前窗口'));
      const secRemain=Number.isFinite(secPct)?Math.max(0,Math.min(100,Math.round(100-secPct))):null;
      const secText=secRemain!==null?` · 周剩 ${secRemain}%`:'';
      const resetsAt = primary?.resetsAt || null;
      const autoSubExpiry = normalizeExpiryDate(raw.subscriptionExpiresAt)
        || (provider === 'codex' ? readCodexSubscriptionExpiry() : null);
      return {provider,label:{claude:'Claude',codex:'Codex',agy:'Antigravity'}[provider]||provider,
        plan:missingAgyQuota?'暂不可用':stale?'缓存':'实时',
        status:missingAgyQuota?'unknown':stale?'stale':'observed',
        observedAt:observed?new Date(observed).toISOString():null,
        usedPct:Number.isFinite(value)?Math.max(0,Math.min(100,Math.round(100-value))):null,
        windowLabel:missingAgyQuota?missingReason:`${winText}${secText}`,
        resetsAt,
        secondaryResetsAt: secondary?.resetsAt || null,
        resetIn:formatResetCountdown(resetsAt),
        secondaryResetIn: secondary?.resetsAt ? formatResetCountdown(secondary.resetsAt) : null,
        subscriptionExpiresAt: autoSubExpiry,
        subscriptionExpirySource: autoSubExpiry ? 'auto' : null,
        manageUrl:null};
    } catch(error) {
      if (prev && prev.usedPct !== null && prev.usedPct !== undefined) {
        return {
          ...prev,
          plan: '缓存',
          status: 'stale',
          resetIn: prev.resetsAt ? formatResetCountdown(prev.resetsAt) : (prev.resetIn || '—'),
          secondaryResetIn: prev.secondaryResetsAt ? formatResetCountdown(prev.secondaryResetsAt) : (prev.secondaryResetIn || null),
          error: error.message,
        };
      }
      const autoSubExpiry = provider === 'codex' ? readCodexSubscriptionExpiry() : null;
      return {provider,label:{claude:'Claude',codex:'Codex',agy:'Antigravity'}[provider]||provider,plan:'暂不可用',status:'unknown',usedPct:null,
        windowLabel:'未获取到数据',resetsAt:null,resetIn:'—',
        subscriptionExpiresAt: autoSubExpiry,
        subscriptionExpirySource: autoSubExpiry ? 'auto' : null,
        manageUrl:null,error:error.message};
    }
  }));
  return {updatedAt:new Date().toISOString(),items};
}
let catalogCache; let catalogExpires=0; let catalogLoading;
const effortMemoryCache = { models: Object.create(null), unsupported: Object.create(null), loadedPath: null };

function effortCacheFilePath() {
  const dir = process.env.DATA_DIR;
  return dir ? path.join(dir, 'provider-efforts-cache.json') : null;
}

function loadEffortCache() {
  const filePath = effortCacheFilePath();
  if (!filePath || effortMemoryCache.loadedPath === filePath) return effortMemoryCache;
  effortMemoryCache.loadedPath = filePath;
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (parsed.models && typeof parsed.models === 'object') {
          Object.assign(effortMemoryCache.models, parsed.models);
        }
        if (parsed.unsupported && typeof parsed.unsupported === 'object') {
          Object.assign(effortMemoryCache.unsupported, parsed.unsupported);
        }
      }
    }
  } catch { /* Ignore unreadable cache files */ }
  return effortMemoryCache;
}

function persistEffortCache() {
  const filePath = effortCacheFilePath();
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ models: effortMemoryCache.models, unsupported: effortMemoryCache.unsupported }, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch { /* Best-effort persistence */ }
}

export function resetCatalogCacheForTests() {
  catalogCache = undefined;
  catalogExpires = 0;
  catalogLoading = undefined;
}

export function reconcileProviderModelDetails(providerId, modelDetails) {
  if (providerId !== 'agy' || !Array.isArray(modelDetails) || modelDetails.length === 0) return modelDetails;
  const cache = loadEffortCache();
  const anyHasEfforts = modelDetails.some((m) => Array.isArray(m.efforts) && m.efforts.length > 0);
  let dirty = false;
  if (anyHasEfforts) {
    for (const m of modelDetails) {
      const key = `${providerId}:${m.id}`;
      if (cache.unsupported[key]) {
        m.efforts = [];
        m.defaultEffort = null;
      } else if (Array.isArray(m.efforts) && m.efforts.length > 0) {
        const prev = cache.models[key];
        const nextSnap = { efforts: m.efforts, defaultEffort: m.defaultEffort || m.efforts[0]?.value || null };
        if (!prev || JSON.stringify(prev) !== JSON.stringify(nextSnap)) {
          cache.models[key] = nextSnap;
          dirty = true;
        }
      }
    }
    if (dirty) persistEffortCache();
    return modelDetails;
  }
  // Upstream AGY draftSettings() can read a recent session whose model lacks thought_level
  // (e.g. gemini-pro-orchestrator), causing agent/model/list to return efforts: [] for ALL models.
  // Restore last-known good efforts per model rather than locking every model to disabled default.
  const fallbackEntry = Object.entries(cache.models)
    .find(([k, v]) => k.startsWith(`${providerId}:`) && Array.isArray(v?.efforts) && v.efforts.length > 0)?.[1] || null;
  for (const m of modelDetails) {
    const key = `${providerId}:${m.id}`;
    if (cache.unsupported[key]) continue;
    const cached = cache.models[key] || fallbackEntry;
    if (cached && Array.isArray(cached.efforts) && cached.efforts.length > 0) {
      m.efforts = cached.efforts.map((e) => ({ ...e }));
      m.defaultEffort = cached.defaultEffort || m.efforts[0]?.value || null;
    }
  }
  return modelDetails;
}

function markModelEffortUnsupported(providerId, modelId) {
  if (!providerId || !modelId) return;
  const cache = loadEffortCache();
  const key = `${providerId}:${modelId}`;
  if (!cache.unsupported[key]) {
    cache.unsupported[key] = true;
    delete cache.models[key];
    persistEffortCache();
  }
  catalogExpires = 0;
}

export async function providers() {
  if (catalogCache && Date.now()<catalogExpires) return catalogCache;
  if (catalogLoading) return catalogLoading;
  catalogLoading=loadProviders().then(data=>{catalogCache=data;catalogExpires=Date.now()+(data.every(provider => provider.models.length) ? 60000 : 2000);return data;}).finally(()=>{catalogLoading=null;});
  return catalogLoading;
}
async function loadProviders() {
  return Promise.all(['claude','agy','codex'].map(async id=>{
    const executor=id==='agy'?'antigravity':id;
    const name={claude:'Claude Code',agy:'Antigravity',codex:'Codex CLI'}[id];
    try {
      const result=await rpc((id==='codex'?'':'agent/')+'model/list',{executor});
      const rawModelDetails=(result.data||[]).map(m=>{
        const modelId=m.model||m.id;
        const efforts=Array.isArray(m.supportedReasoningEfforts)
          ? m.supportedReasoningEfforts.map(e=>({
              value:typeof e==='string'?e:(e?.reasoningEffort||e?.value||''),
              label:typeof e==='string'?e:(e?.description||e?.reasoningEffort||e?.value||''),
            })).filter(e=>e.value)
          : [];
        return {
          id:modelId,
          displayName:m.displayName||modelId,
          isDefault:Boolean(m.isDefault),
          efforts,
          serviceTiers: modelServiceTiers(id, m),
          defaultServiceTier: m.defaultServiceTier ?? null,
          defaultEffort:m.defaultReasoningEffort||efforts[0]?.value||null,
        };
      });
      const modelDetails=reconcileProviderModelDetails(id, rawModelDetails);
      const models=modelDetails.map(m=>m.id);
      return {id,name,badge:models.length ? (id==='claude'?'Remote':'Local') : '目录暂无模型',models,modelDetails,
        defaultModel:modelDetails.find(m=>m.isDefault)?.id||models[0]||null,location:executor};
    } catch (error) {
      const cooling = id === 'agy' && /all agy accounts are currently in rate-limit cooldown/i.test(error.message);
      let retryAt = null;
      if (cooling) {
        const pool = await read('/api/agy-accounts', undefined, 1500).catch(() => null);
        const enabled = (pool?.accounts || []).filter(account => account.enabled);
        if (enabled.length && enabled.every(account => account.cooldownUntil > Date.now())) {
          retryAt = Math.min(...enabled.map(account => account.cooldownUntil));
        }
      }
      const connectionFailed = error.name === 'TimeoutError' || (error instanceof TypeError && error.message === 'fetch failed');
      const badge = cooling ? '上游限流冷却' : connectionFailed ? '执行器连接失败' : '模型目录查询失败';
      return {id,name,badge,modelDetails:[],models:[],defaultModel:null,retryAt};
    }
  }));
}
const terminal = status => ['completed','failed','interrupted'].includes(status);
function displayItems(items=[]) {
  return items.filter(i=>['agentMessage','commandExecution','fileChange','mcpToolCall','toolCall','webSearch','plan'].includes(i.type)).slice(-100).map(i=>({
    id:i.id,type:i.type,status:i.status||'inProgress',
    text: typeof i.text==='string'?i.text.slice(-16000):'',
    command:typeof i.command==='string'?i.command.slice(0,3000):Array.isArray(i.command)?i.command.join(' ').slice(0,3000):'',
    output:typeof i.aggregatedOutput==='string'?i.aggregatedOutput.slice(-12000):'',
    exitCode:i.exitCode??null,
    title:String(i.title||i.tool||i.name||'').slice(0,500),
    changes:Array.isArray(i.changes)?i.changes.map(c=>({path:String(c.path||''),kind:typeof c.kind==='string'?c.kind:c.kind?.type||''})):[],
    steps:Array.isArray(i.plan)?i.plan.map(p=>({step:String(p.step||''),status:String(p.status||'')})):[],
  }));
}
export function itemsProgressFingerprint(items = []) {
  if (!Array.isArray(items) || items.length === 0) return '0';
  return `${items.length}|` + items.map((i) =>
    `${i.id || ''}:${i.status || ''}:${(i.text || '').length}:${(i.output || '').length}:${Array.isArray(i.steps) ? i.steps.length : 0}`
  ).join(',');
}
async function readNativeTurn(run, executor, signal) {
  const {threadId, turnId} = run;
  const codex = run.provider === 'codex';
  let checkedLive = false;
  if (codex && run.status === 'running') {
    // A paginated turn may lack items. Only use it to confirm the live
    // projection is current. Always fetch the full turn for completion.
    try {
      const page = await rpc('thread/turns/list', {threadId, limit:1, sortDirection:'desc'}, 2000, signal);
      const latest = page.data?.[0];
      if (latest?.id === turnId && latest.status === 'inProgress') {
        checkedLive = true;
        const live = await rpc('host/thread/live', {threadId}, 2000, signal);
        if (live.active && live.turn?.id === turnId && live.turn.status === 'inProgress' && live.turn.items?.length) {
          return live.turn;
        }
      }
    } catch { signal?.throwIfAborted(); } // Older executors only support thread/read.
  }
  const result = await rpc((codex ? '' : 'agent/') + 'thread/read', {executor,threadId,includeTurns:true}, 30000, signal);
  if (result.thread?.id && result.thread.id !== threadId) return undefined;
  const turn = result.thread?.turns?.find(t => t.id === turnId);
  if (codex && !checkedLive && turn && !terminal(turn.status)) {
    try {
      const live = await rpc('host/thread/live', {threadId}, 2000, signal);
      if (live.turn?.id === turnId && live.turn.items?.length) return {...turn, items:live.turn.items};
    } catch { signal?.throwIfAborted(); }
  }
  return turn;
}

export async function recoverTurn(thread, { signal } = {}) {
  const run=thread.liveRun;
  if (run?.attemptId && !run.turnId && run.threadId) {
    const result = await rpc((run.provider === 'codex' ? '' : 'agent/') + 'workbench/attempt/read', {attemptId:run.attemptId, threadId:run.threadId, executor:run.provider === "agy" ? "antigravity" : run.provider}, 5000, signal);
    if (result?.attemptId !== run.attemptId || result.threadId !== run.threadId || uncertain(result)) return false;
    if (result.startRejected === true && !result.turnId) {
      Object.assign(run,{status:"failed",startRejected:true,outcomeUnknown:false,
        completedAt:new Date().toISOString(),error:"执行器确认设置失败，任务未启动"});
      return true;
    }
    if (!result.turnId) return false;
    run.turnId = result.turnId;
  }
  if (!run?.turnId || (terminal(run.status) && Array.isArray(run.items))) return false;
  const executor=run.provider==='agy'?'antigravity':run.provider;
  const turn = await readNativeTurn(run, executor, signal);
  if (!turn || (turn.threadId && turn.threadId !== run.threadId)) return false;
  run.outcomeUnknown = uncertain(turn);
  if (run.outcomeUnknown) {
    run.status = "unknown";
    run.checkedAt = new Date().toISOString();
    run.error = turn.error?.message || "原执行器尚未确认结果";
    return true;
  }
  // A partial upstream snapshot cannot fill missing terminal details.
  if (run.status === "completed" && (turn.status !== "completed" || !Array.isArray(turn.items) ||
      !turn.items.some(item => item?.type === "agentMessage" && typeof item.text === "string" && item.text.trim()) ||
      (turn.threadId && turn.threadId !== run.threadId))) return false;
  const items = turn.items;
  signal?.throwIfAborted();
  // Only an explicit scheduler operation can suspend the no-progress timer.
  // A quiet Claude turn without this marker is still subject to stall detection.
  const slot = run.provider === 'claude' && items?.findLast(i =>
    i.type === 'dynamicToolCall' && i.tool === 'AcquireExecutionSlot' &&
    /^runner-slot:job-[a-f0-9]{12}$/.test(i.nativeToolCallId));
  run.items=displayItems(items);
  run.status=terminal(turn.status)?turn.status:'running';
  run.waitingForSlot = run.status === 'running' && slot?.status === 'inProgress';
  run.checkedAt=new Date().toISOString();
  run.connectionError=null;
  const quotaError = run.provider === 'agy' && turn.status === 'completed'
    ? detectAgyInlineQuotaError(items)
    : '';
  if (quotaError) run.status = 'failed';
  run.error=quotaError||turn.error?.message||turn.error||null;
  if (terminal(run.status) && run.status !== 'interrupted' && slot?.status === 'failed') {
    const reason = slot.aggregatedOutput;
    run.status = reason === 'cancelled' ? 'interrupted' : 'failed';
    run.error = reason === 'queue_timeout' ? 'Claude 排队超时，任务未执行'
      : reason === 'cancelled' ? '已取消排队' : 'Claude 执行器准备失败，任务未执行';
  }
  if (terminal(run.status)) run.completedAt ||= run.checkedAt;
  if (turn.status==='completed' && slot?.status !== 'failed' && !thread.turns.some(t=>t.id===turn.id)) {
    const text=(turn.items||[]).filter(i=>i.type==='agentMessage').map(i=>i.text||'').join('\n');
    thread.turns.push({id:turn.id,role:'assistant',provider:run.provider,model:thread.activeModel,effort:thread.activeEffort||null,serviceTier:thread.activeServiceTier ?? null,
      content:text||'任务已结束，未返回文本回复。请查看实际工作步骤。',createdAt:run.checkedAt,nativeThreadId:run.threadId});
  }
  return true;
}
export async function steerTurn(thread, content) {
  const run = thread?.liveRun;
  if (!run || !run.threadId || !run.turnId) {
    throw new Error('当前任务尚未建立执行器会话，暂无法实时引导');
  }
  const provider = run.provider || thread.activeProvider;
  const executor = provider === 'agy' ? 'antigravity' : provider;
  const prefix = provider === 'codex' ? '' : 'agent/';
  return rpc(prefix + 'turn/steer', {
    executor,
    threadId: run.threadId,
    expectedTurnId: run.turnId,
    turnId: run.turnId,
    input: [{ type: 'text', text: content }],
  });
}

export async function cancelTurn(thread) {
  const run = thread?.liveRun;
  if (!run || !run.threadId || !run.turnId) {
    return { attempted: false, ok: false };
  }
  const provider = run.provider || thread.activeProvider;
  const executor = provider === 'agy' ? 'antigravity' : provider;
  const prefix = provider === 'codex' ? '' : 'agent/';
  try {
    await rpc(prefix + 'turn/interrupt', {
      executor,
      threadId: run.threadId,
      turnId: run.turnId,
    });
    return { attempted: true, ok: true };
  } catch (error) {
    return { attempted: true, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

const AGY_INLINE_QUOTA_BANNER_RE =
  /^⚠\s*(?:(?:Individual|Model|Account|Daily|Weekly)\s+)?(?:quota\s+(?:reached|exceeded|exhausted)|rate[\s_-]*limit(?:ed| exceeded| reached)?|usage\s+limit(?:\s+reached)?|too\s+many\s+requests|RESOURCE_EXHAUSTED)\b[^\n]{0,300}$/i;

export function detectAgyInlineQuotaError(textOrItems) {
  if (typeof textOrItems === 'string') {
    const trimmed = textOrItems.trim();
    return trimmed && AGY_INLINE_QUOTA_BANNER_RE.test(trimmed) ? trimmed : '';
  }
  if (!Array.isArray(textOrItems)) return '';
  for (let i = textOrItems.length - 1; i >= 0; i--) {
    const item = textOrItems[i];
    if (item?.type !== 'agentMessage' || typeof item.text !== 'string') continue;
    const trimmed = item.text.trim();
    if (!trimmed) continue;
    return AGY_INLINE_QUOTA_BANNER_RE.test(trimmed) ? trimmed : '';
  }
  return '';
}

export async function syncAsyncFollowups(thread, options = {}) {
  const nativeId = thread?.nativeSessions?.agy;
  if (!nativeId) return [];
  if (thread.liveRun && ['starting', 'running'].includes(thread.liveRun.status)) return [];
  const data = await rpc('agent/thread/read', { executor: 'antigravity', threadId: nativeId, includeTurns: true, limit: 5 }, 5000, options.signal);
  const turns = data?.thread?.turns || [];
  const added = [];
  for (const turn of turns) {
    if (!turn || !String(turn.id || '').startsWith('async-') || turn.status !== 'completed') continue;
    if ((thread.turns || []).some((t) => t.id === turn.id)) continue;
    const msgItems = (turn.items || []).filter((i) => i.type === 'agentMessage');
    if (msgItems.length === 0 || msgItems.some((i) => i.status && i.status !== 'completed')) continue;
    const text = msgItems.map((i) => i.text || '').join('\n').trim();
    if (!text) continue;
    const entry = {
      id: turn.id,
      role: 'assistant',
      provider: 'agy',
      model: thread.activeModel,
      effort: thread.activeEffort || null,
      content: text,
      createdAt: new Date().toISOString(),
      nativeThreadId: nativeId,
    };
    thread.turns.push(entry);
    added.push(entry);
  }
  return added;
}

export async function verifyNativeDirectory(thread, provider, threadId, signal, request = rpc) {
  if (!threadId || !thread.worktreePath || provider !== thread.compareRole) throw new Error("对比目标绑定失效，请新建对比");
  const prefix = provider === "codex" ? "" : "agent/";
  const executor = provider === "agy" ? "antigravity" : provider;
  const result = await request(prefix + "thread/read", { executor, threadId, includeTurns: false }, 8000, signal);
  if (result?.thread?.id !== threadId || result.thread.cwd !== thread.worktreePath) {
    throw new Error("未核实执行器工作目录，已停止提交");
  }
  return result.thread;
}

export async function executeTurn(thread, content, provider, model, effort, persist, options = {}) {
  const executor=provider==='agy'?'antigravity':provider;
  const prefix=provider==='codex'?'':'agent/';
  const maxRecoverErrors = Math.max(1, Number(options.maxRecoverErrors ?? process.env.TURN_RECOVER_MAX_ERRORS ?? 60));
  const pollIntervalMs = Math.max(50, Number(options.pollIntervalMs ?? process.env.TURN_POLL_INTERVAL_MS ?? 1000));
  const stallTimeoutMs = Math.max(0, Number(options.stallTimeoutMs ?? process.env.TURN_STALL_TIMEOUT_MS ?? 600_000));
  const signal = options.signal;
  const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : null;
  const startTimeoutMs = Math.max(30000, Number(options.startTimeoutMs ?? process.env.WORKBENCH_START_RPC_TIMEOUT_MS ?? 90000));
  // Q03: poll shouldStop every 500 ms and abort in-flight RPCs immediately when stop is requested
  const stopAc = new AbortController();
  let stopCheckTimer = null;
  if (shouldStop) {
    stopCheckTimer = setInterval(() => { if (shouldStop()) stopAc.abort(); }, 500);
    stopCheckTimer.unref?.();
  }
  try {
  thread.nativeSessions ||= {};
  let threadId=thread.nativeSessions[provider];
  const isConnRefused = (err) => err?.cause?.code === 'ECONNREFUSED' || err?.code === 'ECONNREFUSED';
  const retryConnRefused = async (fn) => {
    const delays = [1500, 3000, 4000];
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!isConnRefused(err) || attempt >= delays.length || signal?.aborted || shouldStop?.()) throw err;
        await delay(delays[attempt], undefined, { signal });
      }
    }
  };
  const ensureThreadId = async () => {
    const created=await retryConnRefused(() => rpc(prefix+'thread/start',{executor,model},startTimeoutMs, signal));
    const createdId=created.thread?.id;
    if (!createdId) throw new Error('未取得原生会话编号，结果待核对');
    thread.nativeSessions[provider]=createdId; persist();
    return createdId;
  };
  let nativeThread;
  if (thread.compareGroupId) {
    nativeThread = await verifyNativeDirectory(thread, provider, threadId, signal);
  } else if (!threadId) {
    threadId = await ensureThreadId();
  } else if (provider === 'codex') {
    const info = await retryConnRefused(() => rpc('thread/read', {threadId, includeTurns: false}, startTimeoutMs, signal));
    nativeThread = info?.thread;
    if (nativeThread?.id !== threadId) throw new Error('无法核实原会话，已停止提交');
  }
  // A persisted Codex thread may be absent from memory after an executor restart.
  // Restore it before creating an attempt upstream. Never replay a submitted turn.
  if (provider === 'codex' && nativeThread?.status?.type === 'notLoaded') {
    const resumed = await retryConnRefused(() => rpc('thread/resume', {threadId, excludeTurns: true}, startTimeoutMs, signal));
    if (resumed?.thread?.id !== threadId || resumed.thread.status?.type === 'notLoaded' ||
        (thread.compareGroupId && resumed.thread.cwd !== thread.worktreePath)) {
      throw new Error('原会话恢复未确认，已停止提交');
    }
  }
  // A tier set on turn/start sticks to the native thread. Clear it explicitly
  // when returning to automatic speed, even after switching providers.
  const startTurn = (tid, eff = effort) => {
    const tier = thread.activeServiceTier ?? null;
    const reset = thread.tierOverrides?.[provider] === tid;
    if (tier) {
      thread.tierOverrides ||= {};
      thread.tierOverrides[provider] = tid;
      persist();
    }
    Object.assign(thread.liveRun, { threadId: tid, submittedAt: new Date().toISOString() });
    return retryConnRefused(() => {
      persist();
      if (thread.liveRun.stopRequestedAt) throw Object.assign(new Error("已在提交前停止"), {definitive:true,stoppedBeforeStart:true});
      return rpc(prefix+'turn/start', {
        ...(thread.liveRun.attemptId ? {attemptId:thread.liveRun.attemptId, workspaceId:thread.workspaceId} : {}),
        executor, threadId: tid, model, ...(thread.compareGroupId ? { cwd: thread.worktreePath } : {}), ...(eff ? {effort: eff} : {}),
        ...(tier || reset ? {serviceTier: tier} : {}),
        input: [{type:'text', text: content}],
      }, startTimeoutMs, signal);
    });
  };
  let started;
  try {
    started = await startTurn(threadId, effort);
  } catch (err) {
    const errMsg = String(err?.message || err || '');
    if (provider === 'agy' && effort && /Antigravity session model settings are temporarily unavailable|Native AGY configuration value unavailable/i.test(errMsg)) {
      if (/temporarily unavailable/i.test(errMsg)) {
        markModelEffortUnsupported(provider, model);
      }
      err.definitive = true;
    }
    throw err;
  }
  const turnId=started.turn?.id;
  if (started.threadId && started.threadId !== threadId) throw new Error('启动回执的会话不符');
  if (started.outcomeUnknown || !turnId) throw new Error('未取得原生任务编号，结果待核对');
  if (!thread.activeServiceTier && thread.tierOverrides) delete thread.tierOverrides[provider];
  const startedAtMs = Date.now();
  Object.assign(thread.liveRun,{provider,threadId,turnId,status:'running',startedAt:new Date(startedAtMs).toISOString(),checkedAt:new Date(startedAtMs).toISOString(),lastProgressAt:new Date(startedAtMs).toISOString()});
  if (signal?.aborted) {
    await cancelTurn(thread);
    return;
  }
  persist();
  if (thread.liveRun.stopRequestedAt && !thread.liveRun.cancelSentAt) {
    thread.liveRun.cancelSentAt = new Date().toISOString();
    persist();
    await cancelTurn(thread);
  }
  let consecutiveErrors = 0;
  let lastFingerprint = itemsProgressFingerprint(thread.liveRun.items);
  let lastProgressAt = startedAtMs;
  while (!terminal(thread.liveRun.status)) {
    if (signal?.aborted || shouldStop?.()) break;
    try {
      const wasWaiting = thread.liveRun.waitingForSlot;
      await recoverTurn(thread, { signal });
      if (thread.liveRun.status === 'unknown') { persist(); break; }
      consecutiveErrors = 0;
      const nextFingerprint = itemsProgressFingerprint(thread.liveRun.items);
      if (nextFingerprint !== lastFingerprint || (wasWaiting && !thread.liveRun.waitingForSlot)) {
        if (thread.liveRun.items?.length) thread.liveRun.firstProgressAt ||= new Date().toISOString();
        lastFingerprint = nextFingerprint;
        lastProgressAt = Date.now();
        thread.liveRun.lastProgressAt = new Date(lastProgressAt).toISOString();
      } else if (!thread.liveRun.waitingForSlot && !terminal(thread.liveRun.status) && stallTimeoutMs > 0 && (Date.now() - lastProgressAt >= stallTimeoutMs)) {
        const nowIso = new Date().toISOString();
        if (!thread.liveRun.cancelSentAt) {
          thread.liveRun.cancelSentAt = nowIso;
          thread.liveRun.stopRequestedAt ||= nowIso;
          persist();
          await cancelTurn(thread);
        }
        const mins = Math.max(1, Math.round(stallTimeoutMs / 60_000));
        thread.liveRun.status = 'unknown';
        thread.liveRun.stopRequestedAt ||= nowIso;
        thread.liveRun.error = `任务超过 ${mins} 分钟无新进展，停止结果待核对`;
        persist();
        break;
      }
    } catch(error) {
      if (signal?.aborted) break;
      consecutiveErrors += 1;
      const errMsg = error instanceof Error ? error.message : String(error);
      thread.liveRun.connectionError = errMsg;
      if (consecutiveErrors >= maxRecoverErrors) {
        thread.liveRun.status = 'unknown';
        thread.liveRun.error = `连续 ${consecutiveErrors} 次轮询执行器失败：${errMsg}`;
        persist();
        break;
      }
    }
    if (signal?.aborted || shouldStop?.()) break;
    const liveItems = thread.liveRun.items || [];
    const run = thread.liveRun;
    const fp = crypto.createHash('sha256').update(JSON.stringify([
      run.turnId, run.status, run.waitingForSlot, run.error, run.connectionError,
      thread.turns.length, liveItems, run.steeredItems,
    ])).digest('hex');
    if (fp !== thread._lastPersistFp) {
      thread._lastPersistFp = fp;
      persist();
    }
    if (!terminal(thread.liveRun.status)) {
      const waitMs = consecutiveErrors > 0
        ? Math.min(5000, pollIntervalMs * Math.min(5, consecutiveErrors))
        : pollIntervalMs;
      try {
        await delay(waitMs, undefined, { signal });
      } catch (error) {
        if (!signal?.aborted) throw error;
      }
    }
  }
  } finally {
    if (stopCheckTimer) clearInterval(stopCheckTimer);
  }
}
