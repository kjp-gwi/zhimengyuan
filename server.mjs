import { shouldAssist, prepareAssistance, observeAssistant, applyObservation } from "./lib/normal-assist.mjs";
import { activeSnapshot } from "./lib/active-snapshot.mjs";
import { uncertain, settled, blockReason, recordState, nextCheck, detachReleasedSession, repairReleasedStarts } from "./lib/execution-state.mjs";
import { recoveryKey } from "./public/js/recovery.js";
import { isDeepStrictEqual } from "node:util";
import { replyGroups, reconcileReplies } from "./lib/queued-replies.mjs";
import { heartbeat } from "./backend/deployment.mjs";
import {localAccess, localOwner} from "./backend/local-access.mjs";
import {rpc,quotaSnapshot,providers,executeTurn,recoverTurn,steerTurn,cancelTurn,syncAsyncFollowups} from './integrations/workbench-client.mjs';
import {hermesPlan,hermesStart,hermesRun,hermesRuns,hermesDoctor,hermesCancel,applyRun,subscribeHermesEvents} from './integrations/hermes-client.mjs';
import { prepareComparison } from "./backend/comparison.mjs";
import {verifyComparisonTree,getGitStatus,getGitDiff,commitGitChanges,listWorktrees,createWorktree,removeWorktree,isManagedWorktreePath} from './backend/git-service.mjs';
import {isOfficeFile,parseOfficeFile} from './backend/office-parser.mjs';
import {createTerminalSession,getTerminalSession,listTerminalSessions,writeTerminalInput,closeTerminalSession,closeAllTerminalSessions} from './backend/terminal-service.mjs';
import {listReleases,requestRollback} from './lib/releases.mjs';
import {renderEmergencyRollbackPage} from './lib/rollback-page.mjs';
import {safeDecodeURIComponent,createAttachmentStore} from './lib/attachments.mjs';
import {isGoalCompletedReply,detectCompletionClaim,analyzeTask as analyzeTaskWithProviders} from './lib/workflow.mjs';
import {createFeishuNotifier,describeOutcome} from './lib/feishu.mjs';
import {resolveQuotedTurn,buildQuotePrompt,buildHandoffContext} from './lib/handoff.mjs';
import { createDeliveryQueue, pendingVerification } from './lib/delivery-queue.mjs';
import {reviewDelivery, detectDeliveryRequest, extractReplyFileRefs, redactSecrets} from './lib/delivery.mjs';
import { openStore } from './lib/open-store.mjs';
import {buildHandoffSummary} from './lib/store.mjs';
import {looksLikeLargeTask,planWorthSuggesting,buildWorkflowHandoffTask} from './lib/workflow-handoff.mjs';
import {sendJson,readJsonBody,readRawBody} from './lib/http-utils.mjs';
import {createStaticHandler} from './lib/static.mjs';
import {buildDailyBackdropSvg} from './lib/backdrop.mjs';
import {resolveEffort, validServiceTier} from './lib/effort.mjs';
import {getPopularWallpapers, getWeeklyShaders} from './lib/wallpapers.mjs';
import {searchThreads} from './lib/thread-search.mjs';
import {upsertHermesSyncThread} from './lib/hermes-sync.mjs';
import {createGitTerminalRouter} from './routes/git-terminal.mjs';
import { createClusterMetricsRouter } from './routes/cluster-metrics.mjs';
import {buildInsights} from './lib/insights.mjs';
import {consultRoles} from './lib/roles.mjs';
import {createToday,detachTracking} from "./lib/today.mjs";
import {createGardenRoutes,carryConsultation,summarizeConsultation} from './lib/garden-routes.mjs';
import {createKnowledgeRoutes} from './lib/knowledge-routes.mjs';
import {resolveWikiLinksInText,buildContextInjectionPayload,pinDecision,decisionView} from './lib/knowledge.mjs';
export {isGoalCompletedReply,buildHandoffSummary};
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const WORKTREES_ROOT = process.env.WORKTREES_ROOT || path.join(DATA_DIR, "worktrees");
const DEFAULT_WORKSPACE_PATH = process.env.DEFAULT_WORKSPACE_PATH || path.join(DATA_DIR, "workspace");
const QUOTA_STATE_DIR = process.env.QUOTA_STATE_DIR || DATA_DIR;
const QUOTA_WAIT_MS = Math.max(0, Number(process.env.QUOTA_WAIT_MS ?? 8000));
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const TEXT_EXT_RE = /\.(txt|md|markdown|json|ya?ml|toml|ini|conf|log|csv|tsv|xml|html?|css|scss|js|mjs|cjs|ts|tsx|jsx|py|sh|bash|zsh|sql|go|rs|java|c|cpp|h|hpp|rb|php)$/i;

const {
  resolveUploadFilePath,
  extractAttachmentStoredName,
  cleanupOrphanedUploads,
  buildAttachmentPromptSuffix,
} = createAttachmentStore(UPLOADS_DIR);

// Validates that a client-supplied git cwd resolves to a known managed location.
// Returns the resolved absolute path, or throws if the path is unrecognised.
function resolveGitCwd(raw) {
  const candidate = path.resolve(raw || DEFAULT_WORKSPACE_PATH);
  if (candidate === path.resolve(DEFAULT_WORKSPACE_PATH)) return candidate;
  if (isManagedWorktreePath(candidate, path.resolve(WORKTREES_ROOT))) return candidate;
  throw new Error("cwd must be the default workspace or a managed worktree path");
}

const PORT = Number(process.env.PORT || 3210);
const HOST = process.env.HOST || "127.0.0.1";
function resolveReleasedAt(fallback) {
  try {
    const metaPath = path.join(__dirname, "RELEASE_META.json");
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (meta?.releasedAt) {
        const d = new Date(meta.releasedAt);
        if (!Number.isNaN(d.getTime())) {
          const pad = (n) => String(n).padStart(2, "0");
          return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        }
      }
    }
  } catch {
    // Fall back to static build timestamp
  }
  return fallback;
}

import {agyPool} from './integrations/workbench-client.mjs';
import {handlePool} from './lib/claude-pool.mjs';
const poolSocket=process.env.CLAUDE_POOL_SOCKET;
const BUILD_INFO = {
  ...(poolSocket ? {claudePool:true} : {}),
  version: `v${JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version}`,
  releasedAt: resolveReleasedAt(""),
};
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
const TERMINAL_ACCESS_TOKEN = process.env.WORKBENCH_ACCESS_TOKEN || process.env.CODEX_WEBUI_ACCESS_TOKEN;
const TERMINAL_AUTH_HASH = TERMINAL_ACCESS_TOKEN
  ? crypto.createHash("sha256").update(`Bearer ${TERMINAL_ACCESS_TOKEN}`).digest()
  : null;

function isTerminalAuthorized(req) {
  if (localOwner(req)) return true;
  if (!TERMINAL_AUTH_HASH) return false;
  const actual = crypto.createHash("sha256").update(req.headers.authorization || "").digest();
  return crypto.timingSafeEqual(actual, TERMINAL_AUTH_HASH);
}

const FEISHU_NOTIFY_WEBHOOK = process.env.FEISHU_NOTIFY_WEBHOOK || process.env.FEISHU_BOT_WEBHOOK || "";

const notifyFeishuTaskEvent = createFeishuNotifier({
  webhookUrl: FEISHU_NOTIFY_WEBHOOK,
  publicBaseUrl: PUBLIC_BASE_URL,
});

function analyzeTask(taskDescription) {
  return analyzeTaskWithProviders(taskDescription, PROVIDERS);
}

let PROVIDERS = [];
const BOOTSTRAP_UPSTREAM_TIMEOUT_MS = Number(process.env.BOOTSTRAP_UPSTREAM_TIMEOUT_MS || 3000);
async function loadProvidersBounded(timeoutMs = BOOTSTRAP_UPSTREAM_TIMEOUT_MS) {
  const pending = providers().then((list) => {
    if (Array.isArray(list) && list.length) PROVIDERS = list;
    return list;
  });
  pending.catch((error) => console.warn("[bootstrap providers]", error?.message || error));
  let timer = null;
  try {
    const raced = await Promise.race([
      pending.catch(() => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    return Array.isArray(raced) && raced.length ? raced : PROVIDERS;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const jobs=new Map();
const refreshing=new Map();
const terminal=status=>["completed","failed","interrupted"].includes(status);
// In-process stop signals: threadId → { requestId, interrupted }
// One cancellation controller per running local job.
const stopSignals=new Map();
import { eventFrames, selectFrame, sendFrame } from "./lib/event-window.mjs";
import {createReports, waiting} from './lib/silence.mjs';
// Unchanged polls deliberately skip the database. Borrow only the fresh
// check time from the matching live attempt, never override stored outcomes.
const pollingRuns = new Map();
const silenceReports = createReports(id => {
  const thread = lookup(id), live = pollingRuns.get(id), saved = thread?.liveRun;
  if (live?.attemptId && live.attemptId === saved?.attemptId && live.status === saved.status &&
      live.checkedAt > (saved.checkedAt || '')) {
    return {...thread,liveRun:{...saved,checkedAt:live.checkedAt}};
  }
  return thread;
}, report=>broadcastEvent('task.report', report));
const sseClients = new Map();
let systemHudCache = { data: null, exp: 0 };

function broadcastEvent(type, payload) {
  if (type === 'thread.updated' && payload?.thread) silenceReports.observe(payload.thread);
  if (sseClients.size === 0) return;
  let frames;
  try {
    const onlyTail = type === "thread.updated" && payload?.thread?.turns?.length > 30 &&
      [...sseClients.values()].every(view => view.recent);
    frames = eventFrames(type, payload, onlyTail);
  } catch {
    return;
  }
  for (const [client, view] of sseClients) {
    try {
      if (!sendFrame(client, selectFrame(view, frames))) sseClients.delete(client);
    } catch {
      sseClients.delete(client);
    }
  }
}

// Carry the checked revision into the write. JSON reads share their cached object,
// so stage just this row separately until the atomic rename succeeds.
function decisionSnapshot(id) {
  const store = readStore();
  const i = store.threads.findIndex(t => t.id === id);
  if (i < 0 || snapshotKey) return { store, thread: store.threads[i] };
  const threads = store.threads.slice();
  const thread = threads[i] = structuredClone(threads[i]);
  return { store: { ...store, threads }, thread };
}

function lookup(id) {
  return readThread ? readThread(id) : readStore().threads.find(t => t.id === id);
}

function saveThread(thread) {
  recordState(thread);
  const store = readStore();
  const i = store.threads.findIndex(t => t.id === thread.id);
  if (i >= 0) {
    // Consultation fields are owned by /consult; a stale copy held by another writer must not drop them.
    carryConsultation(store.threads[i], thread);
    mergeThread?.(thread, store.threads[i]);
    store.threads[i] = thread;
    writeStore(store, { type: "thread.updated", payload: { thread } });
  } else {
    // Q01: thread was deleted concurrently — log and skip to avoid phantom resurrection
    console.warn(`[saveThread] thread ${thread.id} no longer in store; skipping write`);
  }
}
/** Workspace root whose artifacts/ directory is read back for delivery checks. */
function workspaceRootFor(thread) {
  if (thread?.worktreePath && isManagedWorktreePath(path.resolve(thread.worktreePath), path.resolve(WORKTREES_ROOT))) return thread.worktreePath;
  const ws = readStore().workspaces?.find((w) => w.id === thread?.workspaceId);
  return ws?.path || DEFAULT_WORKSPACE_PATH;
}

// Resolve only references already present in a saved assistant reply. URLs never accept a path.
const previewTypes = new Map(Object.entries({
  png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg", gif:"image/gif", webp:"image/webp", avif:"image/avif",
  pdf:"application/pdf", mp4:"video/mp4", webm:"video/webm", mov:"video/quicktime", m4v:"video/mp4",
  mp3:"audio/mpeg", m4a:"audio/mp4", wav:"audio/wav", ogg:"audio/ogg",
}));
function replyFiles(thread, turn) {
  const files = new Map();
  const workspace = path.resolve(workspaceRootFor(thread));
  if (!fs.existsSync(workspace)) return files;
  const canonical = fs.realpathSync(workspace);
  const shared = process.env.CHAT_EXPORT_DIR;
  for (const ref of extractReplyFileRefs(turn.content)) {
    const raw = safeDecodeURIComponent(ref.split(/[?#]/)[0], "");
    if (!raw || raw.split("/").includes("..")) continue;
    const legacy = raw.startsWith("sandbox:/mnt/data/");
    if (legacy && (!shared || thread.worktreePath || !fs.existsSync(DEFAULT_WORKSPACE_PATH) || canonical !== fs.realpathSync(DEFAULT_WORKSPACE_PATH))) continue;
    const root = legacy ? path.resolve(shared) : path.join(canonical, "artifacts");
    let target = legacy ? raw.slice("sandbox:/mnt/data/".length) : raw.replace(/^file:\/\//i, "");
    if (target.startsWith(workspace + path.sep)) target = canonical + target.slice(workspace.length);
    const abs = path.resolve(legacy ? root : canonical, target);
    if (!abs.startsWith(root + path.sep)) continue;
    const rel = path.relative(root, abs), name = path.basename(abs);
    if (/(^|\/)\.|[\x00-\x1f\\]|credential|secret|token|passw|api_?key|id_(rsa|ecdsa|ed25519)/i.test(rel) || redactSecrets(rel) !== rel) continue;
    const ext = path.extname(name).slice(1).toLowerCase();
    const type = previewTypes.get(ext);
    if (!type && !/^(docx?|xlsx?|pptx?|odt|ods|odp|zip|rar|7z|tar|gz|txt|csv|tsv|json|md|markdown|html?|svg|log|patch|py|js|sql|xml|yaml|yml|epub)$/.test(ext)) continue;
    if (files.has(abs)) { files.get(abs).refs.push(ref); continue; }
    try {
      const st = fs.lstatSync(abs);
      if (!st.isFile() || st.nlink !== 1 || !st.size || fs.realpathSync(abs) !== abs) continue;
      const timestamp = Date.parse(turn.createdAt || turn.delivery?.updatedAt);
      if (Number.isFinite(timestamp) && st.mtimeMs > timestamp + 2000) continue;
      fs.accessSync(abs, fs.constants.R_OK);
      const key = fileKey(thread, turn, abs, st);
      files.set(abs, {key, name, size:st.size, type, refs:[ref]});
    } catch (error) {
      if (!["ENOENT","ENOTDIR","EACCES","ELOOP","EPERM"].includes(error.code)) throw error;
    }
  }
  return files;
}

function fileKey(thread, turn, abs, st) {
  return crypto.createHash("sha256").update(JSON.stringify([thread.id, turn.id, abs,
    st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs])).digest("hex");
}

function sendChatFile(req, res, [,threadId,turnId,key,preview]) {
  res.setHeader("Cache-Control", "private, no-store");
  if (!isTerminalAuthorized(req)) return sendJson(res,403,{error:"请先登录"});
  const thread = lookup(safeDecodeURIComponent(threadId));
  const turn = thread?.turns.find(t => t.id === safeDecodeURIComponent(turnId) && t.role === "assistant" && !t.imported);
  const missing = () => sendJson(res,404,{error:"原文件已更改或不可用"});
  if (!turn || (thread.worktreePath && !isManagedWorktreePath(path.resolve(thread.worktreePath), path.resolve(WORKTREES_ROOT)))) return missing();
  const files = replyFiles(thread, turn);
  if (!key) return sendJson(res,200,{files:[...files.values()]});
  const [abs, file] = [...files].find(([,f]) => f.key === key) || [];
  if (!file || (preview && !file.type)) return missing();
  const {size, name} = file;
  let start = 0, end = size - 1;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m?.[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    else start = m?.[2] ? Math.max(0, size - Number(m[2])) : size;
    if (start > end) return res.writeHead(416,{"Content-Range":"bytes */"+size}).end();
    res.setHeader("Content-Range",`bytes ${start}-${end}/${size}`);
  }
  let fd;
  try {
    fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || fs.realpathSync(abs) !== abs || fileKey(thread,turn,abs,st) !== key) return missing();
    res.writeHead(range ? 206 : 200, {
      "Accept-Ranges":"bytes", "Content-Length":end-start+1,
      "Content-Type":preview ? file.type : "application/octet-stream",
      "Content-Disposition":(preview ? "inline" : "attachment")+"; filename*=UTF-8''"+encodeURIComponent(name).replaceAll("'","%27"),
      "Cross-Origin-Resource-Policy":"same-origin",
    });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(abs,{fd,start,end});
    fd = undefined;
    res.on("close",()=>stream.destroy());
    stream.on("error",error=>res.destroy(error)).pipe(res);
  } catch (error) {
    if (res.headersSent) return res.destroy(error);
    return missing();
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const MANUAL_STOP_RE = /^(已手动停止|已暂停目标自动推进)$/;
/**
 * A finished round without its own deliverable must not keep presenting an older round's pending/verified item as current.
 * The old item stays on its own assistant turn (history + evidence); an outstanding goal review is kept until the user decides.
 */
function retireStaleDelivery(thread) {
  const d = thread?.delivery;
  if (!d) return;
  if (d.goalId && thread.goal?.id === d.goalId && thread.goal.status === "pending_review") return;
  delete thread.delivery;
}
function lastAssistantText(thread, turnId) {
  const turns = thread?.turns || [];
  const t = turnId ? turns.find((x) => x.id === turnId && x.role === "assistant") : [...turns].reverse().find((x) => x.role === "assistant");
  return String(t?.content || "");
}

const evaluateDelivery = createDeliveryQueue();

// The caller persists this marker together with its per-run idempotency flag.
// A restart never re-executes the turn or trusts files possibly replaced since.
function deferDelivery(thread, result, kind, turnId) {
  const run = thread.liveRun;
  const marker = {
    id: crypto.randomUUID(), kind, turnId, requestId: run.clientRequestId,
    nativeTurnId: run.turnId, runId: run.hermesRunId, goalId: kind === "goal" ? thread.goal.id : undefined,
  };
  run.deliveryCheck = marker;
  retireStaleDelivery(thread);
  const threadId = thread.id;
  result.then(async delivery => {
    // Each attempt first re-reads the marker. A committed result is never sent twice.
    for (let attempt = 0; ; attempt++) {
      try {
        return completeDelivery(threadId, marker.id, delivery);
      } catch (error) {
        if (attempt >= 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  })
    .catch(error => console.error("[delivery persistence]", threadId, error.message));
}

function completeDelivery(threadId, id, delivery) {
  const thread = lookup(threadId);
  const run = thread?.liveRun;
  const marker = run?.deliveryCheck;
  if (!marker || marker.id !== id) return;
  delete run.deliveryCheck;
  run.deliveryCheckedAt = new Date().toISOString();
  const { kind, turnId, requestId, nativeTurnId, runId, goalId } = marker;
  const turn = turnId && thread.turns.find(t => t.id === turnId);
  if (run.status !== "completed" || run.clientRequestId !== requestId || run.turnId !== nativeTurnId ||
      run.hermesRunId !== runId || (kind === "workflow" && thread.workflow?.runId !== runId) ||
      (kind === "goal" && (thread.goal?.id !== goalId || thread.goal.status !== "running")) ||
      (turnId && !turn)) {
    saveThread(thread);
    drainQueuedTurn(threadId);
    return;
  }
  if (kind === "goal") {
    finishGoalReview(thread, turn, delivery);
  } else {
    if (kind === "workflow") delivery.runId = runId;
    thread.delivery = delivery;
    if (turn) turn.delivery = { ...delivery };
    saveThread(thread);
    if (kind === "run") {
      void notifyFeishuTaskEvent(thread, describeOutcome(thread), turn?.content || "", requestId);
      advanceGoalIfNeeded(threadId);
    } else if (marker.notify) notifyWorkflowOutcome(thread, runId);
    else if (workflowWatchers.has(threadId)) return; // The watcher still owns notification and queue release.
  }
  drainQueuedTurn(threadId);
}

/**
 * Idempotent per-request finalisation of a local run: delivery read-back (non-goal rounds) and one truthful notification.
 * Called from the job's finally and from refresh-recovery so a restart never loses or doubles the outcome.
 */
function finalizeRun(threadId) {
  const thread = readStore().threads.find((t) => t.id === threadId);
  const run = thread?.liveRun;
  if (!run || !settled(run) || !run.clientRequestId || run.hermesRunId) return;
  if (run.finalizedFor === run.clientRequestId) return;
  run.finalizedFor = run.clientRequestId;
  const isGoalRound = thread.goal && String(run.clientRequestId).startsWith(`goal-${thread.goal.id}-`);
  if (run.status === "completed" && !isGoalRound) {
    const userTurn = [...thread.turns].reverse().find((t) => t.role === "user" && t.clientRequestId === run.clientRequestId);
    const assistantTurn = run.turnId ? thread.turns.find((t) => t.id === run.turnId && t.role === "assistant") : null;
    if (userTurn) {
      const requestText = [userTurn.content, ...(run.steeredItems || []).map((s) => s.content)].join("\n");
      const delivery = evaluateDelivery({
        requestText, replyText: assistantTurn?.content || "", workspaceRoot: workspaceRootFor(thread),
        sinceMs: Date.parse(run.acceptedAt) || 0, turnId: assistantTurn?.id, requestId: run.clientRequestId,
      });
      if (delivery instanceof Promise) {
        deferDelivery(thread, delivery, "run", assistantTurn?.id);
        saveThread(thread);
        return;
      }
      if (delivery) {
        thread.delivery = delivery;
        if (assistantTurn) assistantTurn.delivery = { ...delivery };
      } else retireStaleDelivery(thread);
    } else retireStaleDelivery(thread);
  }
  saveThread(thread);
  const silent = (isGoalRound && run.status === "completed") || (run.status === "interrupted" && MANUAL_STOP_RE.test(run.error || ""));
  if (!silent) void notifyFeishuTaskEvent(thread, describeOutcome(thread), lastAssistantText(thread, run.turnId) || run.error || "", run.clientRequestId);
}

/** Delivery read-back for a terminal Hermes workflow run (idempotent per runId). Mutates thread; caller persists. */
function finalizeWorkflowDelivery(thread) {
  const runId = thread?.workflow?.runId;
  if (!runId || thread.liveRun?.status !== "completed" || thread.workflow.deliveryCheckedFor === runId) return;
  thread.workflow.deliveryCheckedFor = runId;
  const reply = (thread.turns || []).filter((t) => String(t.id || "").startsWith(`turn-${runId}-`)).map((t) => t.content).join("\n\n");
  const delivery = evaluateDelivery({
    requestText: thread.workflow.task, replyText: reply, workspaceRoot: workspaceRootFor(thread),
    sinceMs: Date.parse(thread.workflow.createdAt) || 0,
  });
  if (delivery instanceof Promise) {
    const final = thread.turns.find(t => t.id === `turn-${runId}-final`);
    deferDelivery(thread, delivery, "workflow", final?.id);
    return;
  }
  if (!delivery) { retireStaleDelivery(thread); return; }
  delivery.runId = runId;
  thread.delivery = delivery;
  const finalTurn = thread.turns.find((t) => t.id === `turn-${runId}-final`);
  if (finalTurn) finalTurn.delivery = { ...delivery };
}

function launchThreadTurn(thread, item, claimStore) {
  const { content: rawContent, provider: nextProvider, model: nextModel, effort: nextEffort, clientRequestId: requestId, attachments = [], quotedTurn = null, forceContext = false, knowledgeRefs = [] } = item;
  const now = new Date().toISOString();
  const hasWikiLinks = String(rawContent || "").includes("[[") || (Array.isArray(knowledgeRefs) && knowledgeRefs.length > 0);
  let content = rawContent;
  let knowledgePrefix = "";
  let contextInjections = [];
  if (hasWikiLinks) {
    const allThreads = claimStore?.threads || readStore().threads || [];
    const resolved = resolveWikiLinksInText(rawContent, allThreads, thread.workspaceId);
    content = resolved.normalizedText;
    const explicitIds = Array.isArray(knowledgeRefs) ? knowledgeRefs.map((r) => (typeof r === "string" ? r : r?.targetId)).filter(Boolean) : [];
    const modeById = {};
    if (Array.isArray(knowledgeRefs)) {
      for (const r of knowledgeRefs) {
        if (r && typeof r === "object" && r.targetId && r.mode === "full") modeById[r.targetId] = "full";
      }
    }
    const injected = buildContextInjectionPayload({
      text: content,
      explicitIds,
      modeById,
      threads: allThreads,
      workspaceId: thread.workspaceId,
      currentThreadId: thread.id,
    });
    knowledgePrefix = injected.promptPrefix;
    contextInjections = injected.items.map((it) => ({
      targetId: it.targetId,
      title: it.title,
      mode: it.mode,
      tokenEstimate: it.tokenEstimate,
      ...(it.decision ? {decision:it.decision} : {}),
    }));
  }
  const needContext = forceContext || thread.activeProvider !== nextProvider || !thread.nativeSessions?.[nextProvider];
  const context = needContext ? buildHandoffContext(thread) : "";
  // Resolve the quote from this thread's own history before the new turn is appended.
  const quotePrefix = buildQuotePrompt(thread, quotedTurn);
  if (thread.turns.length > 0 && thread.activeProvider !== nextProvider) {
    thread.turns.push({
      id: `turn-${crypto.randomBytes(4).toString("hex")}`,
      role: "system",
      provider: nextProvider,
      model: nextModel,
      effort: nextEffort,
      content: buildHandoffSummary(thread, thread.activeProvider, nextProvider),
      createdAt: now,
    });
  }
  thread.activeProvider = nextProvider;
  thread.activeModel = nextModel;
  thread.activeEffort = nextEffort;
  thread.activeServiceTier = item.serviceTier ?? null;
  if (thread.turns.length === 0 && thread.title === "新对话") {
    thread.title = content.slice(0, 32);
  }
  const userTurn = {
    id: `turn-${crypto.randomBytes(4).toString("hex")}`,
    role: "user",
    clientRequestId: requestId,
    ...(item.autoAssist ? { autoAssist: true } : {}),
    ...(item.id ? { queueId: item.id } : {}),
    provider: nextProvider,
    model: nextModel,
    effort: nextEffort,
    serviceTier: thread.activeServiceTier,
    content,
    ...(quotedTurn ? { quotedTurn: { id: quotedTurn.id, role: quotedTurn.role, roleLabel: quotedTurn.roleLabel, preview: quotedTurn.preview,
      ...(quotedTurn.chars ? { chars: quotedTurn.chars, sha256: quotedTurn.sha256 } : {}),
      ...(quotePrefix.includes("· 原文缺失>>>") ? { missing: true } : {}) } } : {}),
    ...(attachments.length ? { attachments: attachments.map(a => ({ id: a.id, name: a.name, storedName: extractAttachmentStoredName(a) || undefined, size: a.size, mime: a.mime, url: a.url })) } : {}),
    ...(contextInjections.length ? { contextInjections } : {}),
    createdAt: now,
  };
  thread.turns.push(userTurn);
  thread.updatedAt = now;
  const persist = () => {
    // Single read: get current store, merge external changes, write back — no second readStore().
    const store = readStore();
    const i = store.threads.findIndex((t) => t.id === thread.id);
    if (i < 0) return;
    const cur = store.threads[i];
    if (cur.liveRun?.status === "interrupted" || cur.liveRun?.attemptId !== thread.liveRun?.attemptId) return;
    if (cur.liveRun?.clientRequestId && cur.liveRun.clientRequestId !== requestId) return;
    for (const field of ["stopRequestedAt","cancelSentAt","cancelError"]) {
      if (cur.liveRun?.[field]) thread.liveRun[field] = cur.liveRun[field];
    }
    thread.queuedTurns = cur.queuedTurns || [];
    recordState(thread);
    thread.deletedQueuedTurns = cur.deletedQueuedTurns || [];
    thread.goal = cur.goal ?? thread.goal;
    carryConsultation(cur, thread);
    // A user may confirm/reject a delivery while this run is in flight; never overwrite that review.
    if (Object.hasOwn(cur, "delivery")) thread.delivery = cur.delivery;
    else delete thread.delivery;
    const reviewed = new Map((cur.turns || []).filter((t) => t?.delivery).map((t) => [t.id, t.delivery]));
    for (const t of thread.turns || []) if (reviewed.has(t.id)) t.delivery = reviewed.get(t.id);
    thread.title = cur.title;
    thread.pinned = cur.pinned;
    thread.archived = cur.archived;
    if (cur.decisions) thread.decisions = cur.decisions;
    if (cur.tags !== undefined) thread.tags = cur.tags;
    if (cur.properties !== undefined) thread.properties = cur.properties;
    if (cur.summary !== undefined) thread.summary = cur.summary;
    if (Array.isArray(cur.turns)) {
      const seen = new Set((thread.turns || []).map((t) => t.id));
      for (const t of cur.turns) {
        if ((t?.steered || t?.executorQueued) && t.id && !seen.has(t.id)) {
          thread.turns.push(t);
          seen.add(t.id);
        }
      }
    }
    if (cur.liveRun?.steeredItems?.length && thread.liveRun) {
      thread.liveRun.steeredItems = cur.liveRun.steeredItems;
    }
    thread.updatedAt = new Date().toISOString();
    store.threads[i] = thread;
    writeStore(store, { type: "thread.updated", payload: { thread } });
  };
  const stopController = new AbortController();

  thread.liveRun = { status: 'starting', provider: nextProvider, clientRequestId: requestId, acceptedAt: now, queuedAt:item.queuedAt, attemptId:crypto.randomUUID(), items: [] };
  if (shouldAssist(thread, item)) thread.liveRun.stages = [];
  if (claimStore) {
    recordState(thread);
    writeStore(claimStore, { type:"thread.updated", payload:{thread} });
  } else saveThread(thread);
  stopSignals.set(thread.id, stopController);
  const wantsFile = detectDeliveryRequest(content).localFiles || /图片|画一|出图|配图|海报|文档|报表|表格|附件|下载|导出|视频|音频|压缩包|ppt|pdf|excel|word/i.test(content);
  const attSuffix = buildAttachmentPromptSuffix(attachments) + (wantsFile
    ? "\n\n[聊天附件] 如产生交给用户的文件，请将最终版本保存为工作区 artifacts/ 下可读且不重名的文件，回复中用 [文件名](artifacts/文件名) 引用，路径空格用 %20。用户指定的其他保存要求仍须遵守。" : "");
  const buildPrompt = (ctx) => (ctx ? ctx + '\n\n本次请求（以此为准）：\n' : '') + knowledgePrefix + quotePrefix + content + attSuffix;
  const task = (async () => {
    const prompt = buildPrompt(context);
    try {
      if (thread.compareGroupId) {
        if (!thread.compareCwdVerifiedAt || !isManagedWorktreePath(thread.worktreePath, path.resolve(WORKTREES_ROOT))) {
          throw new Error("未核实对比工作目录，请新建对比");
        }
        await verifyComparisonTree(thread);
      }
      const effectivePrompt = thread.worktreePath && !prompt.includes(thread.worktreePath)
        ? `[Worktree 目录: ${thread.worktreePath}${thread.worktreeBranch ? ` · 分支 ${thread.worktreeBranch}` : ""}，请仅在此目录内读写文件与执行命令]\n\n${prompt}`
        : prompt;
      let drafts = "";
      if (thread.liveRun.stages) {
        const catalog = await loadProvidersBounded();
        drafts = await prepareAssistance(thread, rawContent, catalog, persist, stopController.signal);
        if (thread.liveRun.status !== "starting") {
          persist();
          return;
        }
        persist();
      }
      pollingRuns.set(thread.id,thread.liveRun);
      await executeTurn(thread, drafts + effectivePrompt, nextProvider, nextModel, nextEffort, persist, { signal: stopController.signal });
    } catch (error) {
      const failMsg = String(error?.message || error || '');
      const run = thread.liveRun;
      const rejected = !run.turnId && (!run.submittedAt || error?.definitive === true) && !uncertain({error: failMsg});
      if (rejected) {
        if (error?.stoppedBeforeStart) run.status = "interrupted";
        else run.startRejected = true;
        if (error?.admissionBlocked) run.admissionBlocked = true;
        delete run.threadId;
      }
      if (!terminal(run.status)) run.status = rejected ? "failed" : "unknown";
      if (terminal(run.status)) run.completedAt ||= new Date().toISOString();
      run.updatedAt = new Date().toISOString();
      run.error = failMsg;
      persist();
    }
  })()
    .finally(() => {
      if (jobs.get(thread.id) !== task) return;
      jobs.delete(thread.id);
      pollingRuns.delete(thread.id);
      if (stopSignals.get(thread.id) === stopController) stopSignals.delete(thread.id);
      if (lookup(thread.id)?.liveRun?.clientRequestId === requestId) finalizeRun(thread.id);
      const current = lookup(thread.id);
      if (uncertain(current?.liveRun)) watchExistingTurn(current);
      // Evaluate this goal round before a queued user turn replaces liveRun (the round is never skipped or mis-attributed).
      advanceGoalIfNeeded(thread.id);
      drainQueuedTurn(thread.id);
    });
  task.catch(error => console.error("[turn persistence]", thread.id, error.message));
  jobs.set(thread.id, task);
  return userTurn;
}

function finishGoalReview(thread, lastAssistant, delivery) {
  const replyText = String(lastAssistant?.content || "");
  const claim = detectCompletionClaim(replyText);
  delivery.goalId = thread.goal.id;
  thread.delivery = delivery;
  if (lastAssistant) lastAssistant.delivery = { ...delivery };
  const nowIso = new Date().toISOString();
  thread.goal.updatedAt = nowIso;
  if (delivery.status === "verified") {
    thread.goal.status = "completed";
    thread.goal.completedAt = nowIso;
    thread.goal.evidence = delivery.evidence.join("\n");
  } else {
    thread.goal.status = "pending_review";
    if (claim.evidence) thread.goal.claim = claim.evidence;
  }
  saveThread(thread);
  void notifyFeishuTaskEvent(thread, describeOutcome(thread), replyText, `goal-${thread.goal.id}`);
}

function advanceGoalIfNeeded(threadId) {
  if (jobs.has(threadId)) return;
  const store = readStore();
  const thread = store.threads.find((t) => t.id === threadId);
  if (!thread || thread.liveRun?.deliveryCheck || thread.goal?.status !== "running") return;
  const run = thread.liveRun;
  if (!run || !settled(run)) return;
  const pause = (reason) => {
    thread.goal.status = "stopped";
    thread.goal.updatedAt = new Date().toISOString();
    if (reason) thread.goal.pausedReason = reason;
    saveThread(thread);
  };
  // Strictly this goal id + this round's own clientRequestId; an interleaved ordinary reply is never goal evidence.
  if (run.clientRequestId !== `goal-${thread.goal.id}-r${thread.goal.round}`) {
    return pause("最近一轮不是本目标的推进轮次（插入了其他请求），未采信其回复；目标自动推进已暂停，需要时请重新发起");
  }
  if (run.status !== "completed") return pause();
  if (thread.goal.evaluatedFor === run.clientRequestId) return; // idempotent across job finally / refresh recovery
  thread.goal.evaluatedFor = run.clientRequestId;
  // Only this round's reply counts (never an older round's claim).
  const runTurnId = thread.liveRun.turnId;
  const lastAssistant = runTurnId ? (thread.turns || []).find((t) => t.id === runTurnId && t.role === "assistant") : null;
  const replyText = String(lastAssistant?.content || "");
  const claim = detectCompletionClaim(replyText);
  if (claim.claimed) {
    // A claim is not evidence: read deliverables back; without independent evidence stop the loop for human review.
    const delivery = evaluateDelivery({
      requestText: `${thread.goal.text}\n${thread.goal.criteria || ""}`, replyText, workspaceRoot: workspaceRootFor(thread),
      sinceMs: Date.parse(thread.goal.startedAt) || 0, force: true, claim: claim.evidence || "模型声明目标已完成",
      turnId: lastAssistant?.id, requestId: thread.liveRun.clientRequestId,
    });
    if (delivery instanceof Promise) {
      deferDelivery(thread, delivery, "goal", lastAssistant?.id);
      saveThread(thread);
    } else finishGoalReview(thread, lastAssistant, delivery);
    return;
  }
  if (thread.goal.round >= thread.goal.maxRounds) {
    thread.goal.status = "max_rounds";
    thread.goal.completedAt = new Date().toISOString();
    saveThread(thread);
    void notifyFeishuTaskEvent(thread, "max_rounds", replyText, `goal-${thread.goal.id}`);
    return;
  }
  if ((thread.queuedTurns || []).length > 0) {
    // This round was evaluated (no completion claim); the user's queued message runs next, so stop instead of auto-continuing.
    return pause(`第 ${thread.goal.round} 轮已评估（未声明完成）；你有插话在排队，目标自动推进已暂停，处理完后可重新发起`);
  }
  const stale = checkDecisions(store,thread,thread.goal.text+"\n"+thread.goal.criteria);
  if (stale) return pause(stale);
  thread.goal.round += 1;
  thread.goal.updatedAt = new Date().toISOString();
  saveThread(thread);
  const nextPrompt =
    `[🎯 目标自动推进 · 第 ${thread.goal.round}/${thread.goal.maxRounds} 轮]\n` +
    `最终目标：${thread.goal.text}\n` +
    (thread.goal.criteria ? `验收条件：${thread.goal.criteria}\n` : "") +
    `请基于上一轮进展继续推进未完成的部分并验证；若目标已完全闭环，请把本地产物保存在工作区 artifacts/ 下并在回复中用 markdown 链接列出，然后在结尾输出结构化 JSON {"goal_done": true, "evidence": "<简短验证证据>"}。系统会独立读回产物核验，文字声明本身不作为完成证据。`;
  launchThreadTurn(thread, {
    content: nextPrompt,
    provider: thread.goal.provider || thread.activeProvider,
    model: thread.goal.model || thread.activeModel,
    effort: thread.goal.effort || thread.activeEffort,
    serviceTier: thread.goal.serviceTier,
    clientRequestId: `goal-${thread.goal.id}-r${thread.goal.round}`,
  });
}

const workflowWatchers = new Set();
/** Mirrors a Hermes run into the WebUI thread until it is terminal (survives WebUI restarts via resumeWorkflows). */
async function startWorkflowThread({ task, steps, workspaceId, sourceThreadId, title }) {
  const run = await hermesStart(task, steps, { workspaceId, ...(sourceThreadId ? { sourceThreadId } : {}) });
  const now = new Date().toISOString();
  const thread = {
    id: `th-${crypto.randomBytes(4).toString("hex")}`, workspaceId,
    title: title || `\u{1F504} ${task.slice(0, 28)}`,
    activeProvider: "claude", activeModel: PROVIDERS.find(p => p.id === "claude")?.defaultModel || "claude-sonnet-4-6",
    createdAt: now, updatedAt: now,
    workflow: { id: run.id, runId: run.id, task, steps: [], status: run.status, createdAt: now, ...(sourceThreadId ? { sourceThreadId } : {}) },
    turns: [{ id: `turn-${crypto.randomBytes(4).toString("hex")}`, role: "user", provider: "hermes", content: task, createdAt: now }],
    liveRun: { status: "starting", provider: "hermes", hermesRunId: run.id, acceptedAt: now, items: [] },
  };
  applyRun(thread, run);
  const latestStore = readStore();
  latestStore.threads.unshift(thread);
  writeStore(latestStore);
  silenceReports.observe(thread);
  watchWorkflow(thread.id);
  return thread;
}

const WORKFLOW_POLL_BASE_MS = 2_000;
const WORKFLOW_POLL_MAX_BACKOFF_MS = 30_000;
const WORKFLOW_UNREACHABLE_TIMEOUT_MS = 30 * 60_000;

export function nextWatchWorkflowDelayMs(failures) {
  const count = Math.max(0, Math.floor(Number(failures) || 0));
  if (count === 0) return WORKFLOW_POLL_BASE_MS;
  return Math.min(WORKFLOW_POLL_MAX_BACKOFF_MS, WORKFLOW_POLL_BASE_MS * (2 ** Math.min(count - 1, 10)));
}

function notifyWorkflowOutcome(thread, runId) {
  // Summarise only this run's own turns, never an earlier round's reply.
  const turns = (thread.turns || []).filter((t) => String(t.id || "").startsWith(`turn-${runId}-`)).reverse();
  const assistantMsg = turns.find((t) => t.role === "assistant" && String(t.content || "").trim())?.content;
  const lastMsg = assistantMsg || turns.find((t) => t.role === "system")?.content || "";
  void notifyFeishuTaskEvent(thread, describeOutcome(thread), lastMsg, `run-${runId}`);
}

function watchWorkflow(threadId) {
  if (workflowWatchers.has(threadId)) return;
  workflowWatchers.add(threadId);
  let failures = 0;
  let firstFailureAt = 0;
  const tick = async () => {
    let thread = lookup(threadId);
    const runId = thread?.workflow?.runId;
    if (!runId || thread.liveRun?.attemptId || thread.liveRun?.status === "paused") { workflowWatchers.delete(threadId); return; }
    try {
      const fetched = await hermesRun(runId);
      // Re-read after the await so a user's delivery review / title edit made meanwhile is not overwritten by a stale copy.
      thread = lookup(threadId);
      if (thread?.liveRun?.attemptId || thread?.liveRun?.status === "paused") { workflowWatchers.delete(threadId); return; }
      if (thread?.workflow?.runId !== runId) { workflowWatchers.delete(threadId); if (thread?.workflow?.runId) watchWorkflow(threadId); return; }
      if (fetched?.id !== runId) throw Error("工作流回执编号不匹配");
      const done = applyRun(thread, fetched);
      if (thread.workflow.conflictingReceipt) {
        saveThread(thread);
        workflowWatchers.delete(threadId);
        return;
      }
      failures = 0;
      firstFailureAt = 0;
      saveThread(thread);
      if (done) {
        workflowWatchers.delete(threadId);
        finalizeWorkflowDelivery(thread);
        if (thread.liveRun.deliveryCheck) thread.liveRun.deliveryCheck.notify = true;
        saveThread(thread);
        if (!thread.liveRun.deliveryCheck) notifyWorkflowOutcome(thread, runId);
        drainQueuedTurn(threadId);
        return;
      }
    } catch (err) {
      failures += 1;
      if (!firstFailureAt) firstFailureAt = Date.now();
      if (Date.now() - firstFailureAt >= WORKFLOW_UNREACHABLE_TIMEOUT_MS) {
        workflowWatchers.delete(threadId);
        const latest = lookup(threadId);
        if (latest?.workflow?.runId !== runId || latest.liveRun?.attemptId || settled(latest.liveRun)) return;
        latest.liveRun = { ...(latest.liveRun || {}), status: "unknown", error: `Hermes 不可达：${err.message}` };
        saveThread(latest); return;
      }
    }
    setTimeout(runTick, nextWatchWorkflowDelayMs(failures));
  };
  const runTick = () => tick().catch(error => {
    workflowWatchers.delete(threadId);
    console.error("[workflow persistence]", threadId, error.message);
  });
  setTimeout(runTick, 1000);
}
function cleanupStaleLiveRunsOnBoot() {
  const store = readStore();
  let changed = false;
  for (const thread of store.threads) {
    if (repairReleasedStarts(thread)) {
      recordState(thread);
      changed = true;
    }
    const run = thread.liveRun;
    if (!run || settled(run) || run.status === "paused" || run.hermesRunId) continue;
    // The child receipt is persisted before submitting any stage. No binding
    // during catalogue lookup or between stages means nothing is in flight.
    if (run.stages && !run.assistantRun && !run.submittedAt && !run.turnId && !uncertain(run)) {
      run.status = run.stopRequestedAt ? "interrupted" : "failed";
      run.error = "后台分工已结束，主任务未提交，请核对后重试";
      run.completedAt = new Date().toISOString();
      recordState(thread);
      changed = true;
      continue;
    }
    if (uncertain(run) || !run.turnId) {
      run.status = "unknown";
      recordState(thread);
      changed = true;
    }
  }
  if (changed) writeStore(store);
}
// WebUI restarts lose the in-memory job, not the executor turn. Observe the
// original binding only. Never call turn/start to recover an existing task.
const observers = new Map();
function watchExistingTurn({id, liveRun: initial}) {
  const key = initial.attemptId || JSON.stringify([initial.threadId,initial.turnId,initial.clientRequestId]);
  if (observers.get(id) === key) return;
  observers.set(id, key);
  let misses = 0, attempt = 0;
  const tick = async () => {
    if (observers.get(id) !== key) return;
    const thread = lookup(id);
    const run = thread?.liveRun;
    if (!run || jobs.has(id) || settled(run) || run.status === "paused" ||
        run.attemptId !== initial.attemptId || run.threadId !== initial.threadId ||
        run.clientRequestId !== initial.clientRequestId || run.hermesRunId) {
      observers.delete(id);
      return;
    }
    const ok = await refreshThread(thread);
    misses = ok ? 0 : misses + 1;
    const latest = lookup(id);
    if (observers.get(id) !== key) return;
    if (!latest || settled(latest.liveRun)) { observers.delete(id); return; }
    let delay = misses ? nextWatchWorkflowDelayMs(misses) : Math.max(50, Number(process.env.TURN_POLL_INTERVAL_MS) || 1000);
    if (uncertain(latest.liveRun)) {
      const age = Date.now() - Date.parse(latest.liveRun.unknownSince);
      if (age >= 1800000 && !latest.liveRun.manualReview) {
        latest.liveRun.manualReview = true;
        saveThread(latest);
      }
      delay = nextCheck(age, attempt++);
      if (delay === null) { observers.delete(id); return; }
    }
    setTimeout(poll, delay).unref();
  };
  const poll = () => tick().catch(error => {
    console.warn("[turn recovery]", id, error.message);
    setTimeout(poll, nextWatchWorkflowDelayMs(++misses)).unref();
  });
  poll();
}
function hasNativeBinding(thread) {
  const run = thread.liveRun;
  return (!thread.workflow?.runId || run?.attemptId) && !run?.hermesRunId && !run?.deliveryCheck &&
    ["codex", "claude", "agy"].includes(run?.provider) &&
    [run.threadId, run.turnId].every(id => typeof id === "string" && id.trim());
}

// A local failure or interruption alone cannot prove a stop. Require the executor
// to report that exact last turn as stopped before detaching its session.
async function stoppedAtExecutor(thread) {
  if (!hasNativeBinding(thread)) return false;
  const { provider, threadId, turnId } = thread.liveRun;
  if (thread.nativeSessions?.[provider] && thread.nativeSessions[provider] !== threadId) return false;
  const executor = provider === "agy" ? "antigravity" : provider;
  try {
    const result = await rpc(provider === "codex" ? "thread/read" : "agent/thread/read",
      { executor, threadId, includeTurns: true }, 5000);
    const last = result?.thread?.turns?.at(-1);
    return result?.thread?.id === threadId && last?.id === turnId && settled(last) && ["interrupted", "failed"].includes(last.status);
  } catch {
    return false;
  }
}

// Match the existing 30-minute workflow read-back window. Missing timestamps
// and stale snapshots are not grounds to contact a former executor.
function needsCompletedDetails(thread, now = Date.now()) {
  const run = thread.liveRun;
  if (run?.status !== "completed" || run.error || Array.isArray(run.items) || !hasNativeBinding(thread)) return false;
  if (typeof run.clientRequestId !== "string" || !run.clientRequestId.trim()) return false;
  const session = thread.nativeSessions?.[run.provider];
  if (session && session !== run.threadId) return false;
  const age = now - Date.parse(run.completedAt || "");
  return age >= 0 && age < 30 * 60_000;
}

function resumeWorkflows() {
  cleanupStaleLiveRunsOnBoot();
  const nowMs = Date.now();
  const repairs = [];
  for (const t of readStore().threads) {
    if (t.liveRun?.status === "paused") continue;
    const check = t.liveRun?.deliveryCheck;
    if (check) {
      completeDelivery(t.id, check.id, pendingVerification(check, "服务重启时核验未结束，请人工核验"));
      continue;
    }
    if (t.workflow?.detailPending) continue;
    if (t.workflow?.runId && t.liveRun?.hermesRunId === t.workflow.runId && !settled(t.liveRun)) { watchWorkflow(t.id); continue; }
    const run = t.liveRun;
    if (run?.attemptId && settled(run) && !run.finalizedFor && run.clientRequestId) {
      finalizeRun(t.id);
      if (t.goal?.status === "running") advanceGoalIfNeeded(t.id);
    }
    if (t.dispatchPending && t.queuedTurns?.[0]?.protocol === 2 && settled(run)) {
      if (run?.attemptId && run.finalizedFor) advanceGoalIfNeeded(t.id);
      drainQueuedTurn(t.id);
      continue;
    }
    if ((uncertain(run) && run.attemptId) || (["starting", "running"].includes(run?.status) && hasNativeBinding(t))) watchExistingTurn(t);
    if (needsCompletedDetails(t, nowMs)) repairs.push({ id:t.id, provider:run.provider, threadId:run.threadId, turnId:run.turnId,
      clientRequestId:run.clientRequestId, completedAt:run.completedAt });
    // Run reached a terminal state just before a restart but its delivery read-back never ran: finish it once
    // (idempotent per runId, recent runs only, no notification — it may already have been sent before the restart).
    const doneMs = Date.parse(t.liveRun?.completedAt || "");
    if (t.workflow?.runId && t.liveRun?.status === "completed" && t.workflow.deliveryCheckedFor !== t.workflow.runId
        && t.liveRun.hermesRunId === t.workflow.runId && Number.isFinite(doneMs) && nowMs - doneMs < 30 * 60_000) {
      finalizeWorkflowDelivery(t);
      saveThread(t);
    }
  }
  // Keep optional historical reads sequential so a restart cannot fan out
  // one RPC per incomplete record. Re-check ownership before each read.
  if (repairs.length) void repairCompletedDetails(repairs).catch(error => console.warn("[turn details]", error.message));
}

async function repairCompletedDetails(records, attempt = 0) {
  const retry = [];
  for (const record of records) {
    const { id, ...expected } = record;
    try {
      const thread = readThread ? readThread(id) : readStore().threads.find(t => t.id === id);
      if (!thread || !needsCompletedDetails(thread) ||
          Object.keys(expected).some(key => thread.liveRun[key] !== expected[key])) continue;
      if (await refreshThread(thread)) continue;
    } catch (error) {
      console.warn("[turn details]", error.message);
    }
    retry.push(record);
  }
  const delay = [1000, 10000, 60000, 300000, 600000][attempt];
  if (retry.length && delay) {
    setTimeout(() => void repairCompletedDetails(retry, attempt + 1), delay).unref();
  }
}
const steering = new Map();

// Give existing entries stable positions even when several are removed and restored out of order.
function numberQueue(thread) {
  let last = 0;
  for (const item of thread.deletedQueuedTurns || []) last = Math.max(last, item.queueOrder);
  for (const item of thread.queuedTurns) {
    item.queueOrder ??= last + 1;
    last = Math.max(last, item.queueOrder);
  }
}

function checkDecisions(store, thread, text) {
  if (!text?.includes("[[decision:")) return;
  try {
    buildContextInjectionPayload({text, threads:store.threads, workspaceId:thread.workspaceId, currentThreadId:thread.id});
  } catch (e) {
    if (e.statusCode !== 409) throw e;
    return e.message;
  }
}

function drainQueuedTurn(threadId) {
  if (jobs.has(threadId) || steering.has(threadId)) return;
  const {store, thread:latest} = decisionSnapshot(threadId);
  if (!latest?.queuedTurns?.length || blockReason(latest) || !settled(latest.liveRun)) return;
  const head = latest.queuedTurns[0];
  if ((head.quotedTurn && !resolveQuotedTurn(latest, head.quotedTurn).ok) ||
      checkDecisions(store,latest,head.content)) {
    head.quoteInvalid = true;
    recordState(latest);
    writeStore(store,{type:"thread.updated",payload:{thread:latest}});
    return;
  }
  return launchThreadTurn(latest, latest.queuedTurns.shift(), store);
}
function refreshThread(thread) {
 if (thread.liveRun?.status === "paused") return;
 const detailsOnly = needsCompletedDetails(thread);
 if (jobs.has(thread.id) || (!detailsOnly &&
     (!uncertain(thread.liveRun) && (!["starting", "running"].includes(thread.liveRun?.status) || !hasNativeBinding(thread))))) return;
 if (refreshing.has(thread.id)) return refreshing.get(thread.id);
 const expectedRun = structuredClone(thread.liveRun);
 const recovered = structuredClone(thread);
 const priorIds = new Set(thread.turns.map(turn => turn.id));
 const observing = expectedRun.assistantRun;
 const pending = (observing ? observeAssistant(recovered.liveRun) : recoverTurn(recovered)).then(changed => {
   if (!changed || jobs.has(thread.id)) return;
   const latest = lookup(thread.id);
   const run = latest?.liveRun;
   if (!run || run.turnId !== expectedRun.turnId || run.threadId !== expectedRun.threadId
       || run.status !== expectedRun.status || run.clientRequestId !== expectedRun.clientRequestId) return;
   if (run.provider !== expectedRun.provider || run.attemptId !== expectedRun.attemptId || run.hermesRunId) return;
   if (observing) {
     if (run.assistantRun?.attemptId !== observing.attemptId || !applyObservation(run,changed)) return;
     const cancel = run.stopRequestedAt && !run.cancelSentAt && changed.turnId && !settled(run);
     if (cancel) run.cancelSentAt = new Date().toISOString();
     saveThread(latest);
     if (cancel) void cancelTurn({liveRun:changed});
     if (settled(run)) {
       finalizeRun(latest.id);
       drainQueuedTurn(latest.id);
     }
     return true;
   }
   if (!run.turnId && run.attemptId) run.turnId = recovered.liveRun.turnId;
   if (run.attemptId && !run.turnId && recovered.liveRun.startRejected) {
     Object.assign(run,recovered.liveRun);
     delete run.threadId;
     saveThread(latest);
     finalizeRun(latest.id);
     advanceGoalIfNeeded(latest.id);
     drainQueuedTurn(latest.id);
     return true;
   }
   if (!hasNativeBinding(latest)) return;
   if (detailsOnly) {
     // Never replay completion, delivery, notifications, goals or the queue.
     if (!needsCompletedDetails(latest) || run.completedAt !== expectedRun.completedAt ||
         recovered.liveRun.status !== "completed" || recovered.liveRun.error) return;
     run.items = recovered.liveRun.items;
     const reply = recovered.turns.find(turn => turn.id === run.turnId && turn.role === "assistant");
     if (reply && !priorIds.has(reply.id) && !latest.turns.some(turn => turn.id === reply.id)) latest.turns.push(reply);
     saveThread(latest);
     return true;
   }
   const cancelRecovered = run.stopRequestedAt && !run.cancelSentAt && recovered.liveRun.status === "running";
   if (cancelRecovered) run.cancelSentAt = new Date().toISOString();
   // Don't rewrite the store or push the entire conversation for a clock tick.
   if (!cancelRecovered && run.status === "running" && recovered.liveRun.status === "running" &&
       !run.connectionError && run.error === recovered.liveRun.error &&
       run.waitingForSlot === recovered.liveRun.waitingForSlot &&
       isDeepStrictEqual(run.items, recovered.liveRun.items)) return true;
   for (const key of ["items", "status", "outcomeUnknown", "waitingForSlot", "checkedAt", "lastProgressAt", "connectionError", "error", "completedAt"]) {
     if (Object.hasOwn(recovered.liveRun, key)) run[key] = recovered.liveRun[key];
   }
   const savedIds = new Set(latest.turns.map(turn => turn.id));
   latest.turns.push(...recovered.turns.filter(turn => !priorIds.has(turn.id) && !savedIds.has(turn.id)));
   latest.updatedAt = new Date().toISOString();
   saveThread(latest);
   if (cancelRecovered) void cancelTurn(latest);
   if (!settled(run) || (uncertain(expectedRun) && !expectedRun.attemptId)) return true;
   finalizeRun(latest.id);
   advanceGoalIfNeeded(latest.id);
   drainQueuedTurn(latest.id);
   return true;
 }).catch(error => console.warn(`[refreshThread] ${thread.id}: ${error.message}`))
   .finally(() => refreshing.delete(thread.id));
 refreshing.set(thread.id,pending);
 return pending;
}
const quotaRefreshInFlight = new Map();
const QUOTA_TRIGGER_COOLDOWN_MS = Math.max(0, Number(process.env.QUOTA_TRIGGER_COOLDOWN_MS ?? 60_000));
const QUOTA_AUTO_STALE_MS = Math.max(60_000, Number(process.env.QUOTA_AUTO_STALE_MS ?? 180_000));
const QUOTA_AUTO_COOLDOWN_MS = Math.max(60_000, Number(process.env.QUOTA_AUTO_COOLDOWN_MS ?? 300_000));
let lastQuotaTriggerAt = 0;
const { mergeThread, readStore, readThread, readThreadView, snapshotKey, readWorkday, readFollowupThreads, writeStore } = openStore({
  dataDir: DATA_DIR,
  storePath: STORE_PATH,
  defaultWorkspacePath: DEFAULT_WORKSPACE_PATH,
  broadcastEvent,
});
// 执梦园：只读洞察 + 用户主动的三角色复核（只写 thread.consultation*，经同一 store/SSE；不自动触发、不重试）。
const garden = createGardenRoutes({ readStore, writeStore, buildInsights, consultRoles, publicBaseUrl: PUBLIC_BASE_URL });
const knowledge = createKnowledgeRoutes({ readStore, writeStore });

const serveStatic = createStaticHandler(PUBLIC_DIR, {
  version: BUILD_INFO.version,
  releasedAt: BUILD_INFO.releasedAt,
});
const handleClusterMetrics = createClusterMetricsRouter({ authorized: isTerminalAuthorized, sendJson });
const handleGitTerminalRoute = createGitTerminalRouter({
  resolveGitCwd,
  getGitStatus,
  getGitDiff,
  commitGitChanges,
  listWorktrees,
  createWorktree,
  removeWorktree,
  worktreesRoot: WORKTREES_ROOT,
  resolveUploadFilePath,
  isOfficeFile,
  parseOfficeFile,
  isTerminalAuthorized,
  createTerminalSession,
  getTerminalSession,
  listTerminalSessions,
  writeTerminalInput,
  closeTerminalSession,
  defaultWorkspacePath: DEFAULT_WORKSPACE_PATH,
  safeDecodeURIComponent,
  sendJson,
  readJsonBody,
});

let feishuSyncInFlight = null;
let syncAgain = false;
let detailTimer;
function scheduleDetails() {
  clearTimeout(detailTimer);
  let due = Infinity;
  for (const thread of readStore().threads) {
    const pending = thread.workflow?.detailPending;
    if (pending && !pending.exhausted) due = Math.min(due,pending.nextAt);
  }
  if (Number.isFinite(due)) detailTimer = setTimeout(() => {
    syncFeishuWorkflows({scheduled:true}).catch(error => console.warn("[Feishu retry]",error.message));
  }, Math.max(100,due-Date.now())).unref();
}
let feishuLastSyncAt = 0;
const FEISHU_SYNC_COOLDOWN_MS = 30_000;
async function syncFeishuWorkflows({ scheduled = false } = {}) {
  if (feishuSyncInFlight) { syncAgain ||= scheduled; return feishuSyncInFlight; }
  if (!scheduled && Date.now() - feishuLastSyncAt < FEISHU_SYNC_COOLDOWN_MS) return;
  feishuLastSyncAt = Date.now();
  feishuSyncInFlight = (async () => {
    let list;
    try { list = await hermesRuns(20); } catch { list = {}; }
    const runs = Array.isArray(list?.runs) ? list.runs : [];
    const feishuRuns = runs.filter((r) => r?.id && r.source === "feishu");

    const initialStore = readStore();
    const byRunId = new Map();
    const ownsRun = (t, id) => t.workflow?.runId === id || t.liveRun?.hermesRunId === id || (Array.isArray(t.workflow?.runIds) && t.workflow.runIds.includes(id));
    for (const t of initialStore.threads) {
      const w = t.workflow;
      if (w?.detailPending && !feishuRuns.some(r => r.id === w.runId)) {
        feishuRuns.push({id:w.runId,source:w.source,status:w.status,createdAt:w.createdAt,meta:{threadKey:w.threadKey}});
      }
      if (t.workflow?.runId) byRunId.set(t.workflow.runId, t);
      if (t.liveRun?.hermesRunId) byRunId.set(t.liveRun.hermesRunId, t);
      for (const id of t.workflow?.runIds || []) byRunId.set(id, t);
    }
    // Oldest first, so a follow-up run is attached after the run it continues.
    feishuRuns.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
    for (const summary of feishuRuns) {
      const findThread = (store) => store.threads.find((t) => ownsRun(t, summary.id));
      const previous = byRunId.get(summary.id);
      // A run that was superseded by a later follow-up in the same conversation is history: never re-apply it.
      if (previous && (previous.workflow?.runId !== summary.id || previous.liveRun?.attemptId || previous.workflow?.conflictingReceipt)) continue;
      const busy = ["planning", "running"].includes(summary.status);
      const pending = previous?.workflow?.detailPending;
      if (pending?.exhausted || pending?.nextAt > Date.now()) continue;
      if (previous && !pending && !busy && previous.workflow?.status === summary.status &&
          previous.liveRun?.status !== "starting") continue;

      let fullRun = await hermesRun(summary.id).catch(() => null);
      const topic = previous?.workflow?.threadKey || summary.meta?.threadKey;
      if (fullRun?.id !== summary.id || !fullRun?.status ||
          (fullRun.source && fullRun.source !== "feishu") ||
          (topic && fullRun.meta?.threadKey && fullRun.meta.threadKey !== topic)) fullRun = null;
      // Requests can save turns while the orchestrator is responding.
      const store = readStore();
      let thread = findThread(store);
      if ((previous && !thread) || thread?.liveRun?.attemptId || thread?.liveRun?.status === "paused" || (thread && thread.workflow?.runId !== summary.id)) continue;
      if (thread && thread.archived && ["planning", "running"].includes(summary.status)) {
        thread.archived = false;
        store.threads = [thread, ...store.threads.filter((t) => t !== thread)];
        writeStore(store);
      }
      if (thread && !pending && thread.updatedAt !== previous?.updatedAt) {
        if (["planning", "running"].includes(thread.workflow?.status)) watchWorkflow(thread.id);
        continue;
      }
      const topicKey = summary.meta?.threadKey || fullRun?.meta?.threadKey || "";
      if (!thread) {
        // Same Feishu channel/topic = same WebUI conversation: find the conversation of this topic
        // (by threadKey, or by the prior runs the orchestrator lists in topicHistory).
        const priorIds = new Set((fullRun?.topicHistory || []).map((h) => h?.runId).filter(Boolean));
        const host = store.threads.find((t) => t.workflow?.source === "feishu"
          && ((topicKey && t.workflow?.threadKey === topicKey) || [...priorIds].some((id) => ownsRun(t, id))));
        if ((host && !settled(host.liveRun)) || host?.liveRun?.deliveryCheck || host?.workflow?.detailPending || (host && topicKey && host.workflow.threadKey && host.workflow.threadKey !== topicKey)) continue;
        if (host && !["planning", "running"].includes(host.workflow?.status)) {
          const createdAt = summary.createdAt || new Date().toISOString();
          const task = String(summary.task || "").trim() || "(飞书任务)";
          const runIds = [...new Set([...(host.workflow?.runIds || []), host.workflow?.runId].filter(Boolean))];
          host.archived = false;
          host.workflow = { id: summary.id, runId: summary.id, runIds, task, source: "feishu", threadKey: topicKey || host.workflow?.threadKey || "", steps: [], status: summary.status, createdAt };
          host.turns ||= [];
          host.turns.push({ id: `turn-${summary.id}-user`, role: "user", provider: "hermes", content: task, createdAt });
          host.liveRun = { status: "starting", provider: "hermes", hermesRunId: summary.id, acceptedAt: createdAt, items: [] };
          host.updatedAt = summary.updatedAt || createdAt;
          store.threads = [host, ...store.threads.filter((t) => t !== host)];
          thread = host;
        }
      }
      if (!thread) {
        const createdAt = summary.createdAt || new Date().toISOString();
        const task = String(summary.task || "").trim() || "(飞书任务)";
        thread = {
          id: `th-fs-${summary.id.slice(-8)}`,
          workspaceId: summary.meta?.workspaceId || store.workspaces[0]?.id,
          title: `📨 ${task.slice(0, 28)}`,
          activeProvider: "claude",
          activeModel: PROVIDERS.find((p) => p.id === "claude")?.defaultModel || "claude-sonnet-4-6",
          createdAt,
          updatedAt: summary.updatedAt || createdAt,
          workflow: { id: summary.id, runId: summary.id, runIds: [], task, source: "feishu", threadKey: topicKey, steps: [], status: summary.status, createdAt },
          turns: [{ id: `turn-${summary.id}-user`, role: "user", provider: "hermes", content: task, createdAt }],
          liveRun: { status: "starting", provider: "hermes", hermesRunId: summary.id, acceptedAt: createdAt, items: [] },
        };
        store.threads.unshift(thread);
      }
      if (!fullRun) {
        const attempt = pending?.attempt || 0;
        const delay = [1000,10000,60000,300000,600000][attempt];
        thread.workflow.detailPending = {runId:summary.id,attempt:attempt+1,nextAt:Date.now()+(delay||0),exhausted:!delay};
      } else {
        delete thread.workflow.detailPending;
        thread.workflow.detailAppliedFor = summary.id;
        if (applyRun(thread,fullRun)) finalizeWorkflowDelivery(thread);
      }
      recordState(thread);
      writeStore(store);
      silenceReports.observe(thread);
      if (fullRun && busy && !settled(thread.liveRun)) watchWorkflow(thread.id);
    }
  })().finally(() => {
    feishuSyncInFlight = null;
    scheduleDetails();
    if (syncAgain) {
      syncAgain = false;
      void syncFeishuWorkflows({scheduled:true}).catch(error => console.warn("[Feishu sync]",error.message));
    }
  });
  return feishuSyncInFlight;
}

// Only cache rows for which refreshThread is a no-op. Unknown, active and
// incomplete runs must keep the original recovery path, even when archived.
const summaries = new WeakMap();
function refreshSummary(thread) {
  const key = snapshotKey?.(thread);
  if (key && summaries.has(key)) return summaries.get(key);
  const run = thread.liveRun;
  const stable = !thread.workflow && !run?.deliveryCheck && !thread.queuedTurns?.length &&
    (!run || (terminal(run.status) && Array.isArray(run.items)));
  const summary = summarizeThread(thread);
  if (key && stable) summaries.set(key, summary);
  return summary;
}

function summarizeThread(thread) {
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  const lastTurnAt = turns.length ? (turns[turns.length - 1]?.createdAt || null) : null;
  let lastAssistantAt = null;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role === "assistant" && turns[i]?.createdAt) {
      lastAssistantAt = turns[i].createdAt;
      break;
    }
  }
  const liveRun = thread.liveRun
    ? {
        status: thread.liveRun.status,
        stopRequestedAt:thread.liveRun.stopRequestedAt, outcomeUnknown:thread.liveRun.outcomeUnknown,
        unknownSince:thread.liveRun.unknownSince, manualReview:thread.liveRun.manualReview,
        queuedAt:thread.liveRun.queuedAt, submittedAt:thread.liveRun.submittedAt,
        attemptId:thread.liveRun.attemptId, startedAt:thread.liveRun.startedAt,
        firstProgressAt:thread.liveRun.firstProgressAt, deliveryCheckedAt:thread.liveRun.deliveryCheckedAt,
        ...(thread.liveRun.stages ? {stages:thread.liveRun.stages} : {}),
        provider: thread.liveRun.provider,
        turnId: thread.liveRun.turnId,
        threadId: thread.liveRun.threadId,
        clientRequestId: thread.liveRun.clientRequestId,
        hermesRunId: thread.liveRun.hermesRunId,
        acceptedAt: thread.liveRun.acceptedAt,
        updatedAt: thread.liveRun.updatedAt,
        completedAt: thread.liveRun.completedAt,
        waitingForSlot: thread.liveRun.status === "running" && !!thread.liveRun.waitingForSlot,
        ...(thread.liveRun.deliveryCheck ? { checkingDelivery: true } : {}),
        ...(thread.liveRun.startRejected === true ? { startRejected: true } : {}),
        checkedAt: thread.liveRun.checkedAt,
        lastProgressAt: thread.liveRun.lastProgressAt,
        error: thread.liveRun.error,
        connectionError: thread.liveRun.connectionError,
      }
    : undefined;
  const workflow = thread.workflow
    ? {
        id: thread.workflow.id,
        runId: thread.workflow.runId,
        task: thread.workflow.task,
        source: thread.workflow.source,
        status: thread.workflow.status,
        detailPending: thread.workflow.detailPending,
        createdAt: thread.workflow.createdAt,
        updatedAt: thread.workflow.updatedAt,
        steps: Array.isArray(thread.workflow.steps)
          ? thread.workflow.steps.map((s) => ({ id: s.id, title: s.title, status: s.status, score: s.score }))
          : [],
      }
    : undefined;
  const queuedTurns = Array.isArray(thread.queuedTurns) && thread.queuedTurns.length
    ? thread.queuedTurns.map((q) => ({
        id: q.id,
        clientRequestId: q.clientRequestId,
        ...(q.steerUncertain ? { steerUncertain: true } : {}),
        provider: q.provider,
        model: q.model,
        effort: q.effort,
        serviceTier: q.serviceTier ?? null,
        queuedAt: q.queuedAt,
        content: String(q.content || "").slice(0, 160),
      }))
    : undefined;
  return {
    id: thread.id,
    queueBlockReason: blockReason(thread),
    workspaceId: thread.workspaceId,
    ...(thread.compareGroupId ? {
      compareGroupId: thread.compareGroupId, compareRole: thread.compareRole,
      compareTargetId: thread.compareTargetId, compareBase: thread.compareBase,
      worktreePath: thread.worktreePath, worktreeBranch: thread.worktreeBranch,
      compareCwdVerifiedAt: thread.compareCwdVerifiedAt,
    } : {}),
    title: thread.title,
    activeProvider: thread.activeProvider,
    activeModel: thread.activeModel,
    activeEffort: thread.activeEffort ?? null,
    activeServiceTier: thread.activeServiceTier ?? null,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    ...(thread.pinned ? { pinned: true } : {}),
    ...(thread.archived ? { archived: true } : {}),
    ...(thread.goal ? { goal: thread.goal } : {}),
    ...(thread.delivery ? { delivery: thread.delivery } : {}),
    ...(thread.consultation ? { consultation: summarizeConsultation(thread.consultation) } : {}),
    ...(workflow ? { workflow } : {}),
    ...(liveRun ? { liveRun } : {}),
    ...(queuedTurns ? { queuedTurns } : {}),
    ...(thread.deletedQueuedTurns?.length ? { deletedQueuedTurns: thread.deletedQueuedTurns.map(q => ({
      id: q.id, content: String(q.content || "").slice(0, 160),
    })) } : {}),
    turnCount: turns.length,
    lastTurnAt,
    lastAssistantAt,
    turns: [],
    turnsLoaded: false,
  };
}

const today = createToday({readStore,readWorkday,writeStore,authorized:isTerminalAuthorized});
export function createServer({workdaySource, guard}={}) {
  const day=workdaySource ? createToday({readStore,readWorkday,writeStore,authorized:isTerminalAuthorized,source:workdaySource}) : today;
  return http.createServer(async (req, res) => {
    if (guard && !guard(req, res)) return;
    // Compression is handled at the outer nginx edge; upstream httpx proxy
    // auto-decompresses gzip while forwarding Content-Encoding headers.
    res._acceptsGzip = false;
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const { searchParams } = url;
      const pathname = url.pathname.replace(/^\/zhimengyuan(?=\/|$)/, "") || "/";

      const fileRoute = pathname.match(/^\/api\/chat-files\/([^/]+)\/([^/]+)(?:\/([a-f0-9]{64})(\/preview)?)?$/);
      if (fileRoute && ["GET","HEAD"].includes(req.method)) return sendChatFile(req,res,fileRoute);

      if (pathname.startsWith("/api/chat-files/")) return sendJson(res,404,{error:"附件不可用"});

      if (pathname === "/api/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "Connection": "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ serverTime: new Date().toISOString() })}\n\n`);
        sseClients.set(res, { recent: searchParams.get("tail") === "30", reuse: searchParams.get("reuse") === "1" });
        for (const report of silenceReports.current()) {
          if (!sendFrame(res,eventFrames('task.report',report).full)) break;
        }
        const pingTimer = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            clearInterval(pingTimer);
            sseClients.delete(res);
          }
        }, 20_000);
        pingTimer.unref?.();
        const cleanup = () => {
          clearInterval(pingTimer);
          sseClients.delete(res);
        };
        req.on("close", cleanup);
        res.on("close", cleanup);
        return;
      }

      if (pathname === "/api/today") return await day.handle(req,res);
      if (await handleClusterMetrics(req, res, pathname, searchParams)) return;
      if (await handleGitTerminalRoute(req, res, pathname, searchParams)) return;
      if ((pathname === "/api/insights" || pathname.startsWith("/api/threads/")) && await garden.handle(req, res, pathname)) return;
      if (pathname === "/api/knowledge/decisions" && ["POST","GET"].includes(req.method)) {
        const body = req.method === "POST" ? await readJsonBody(req) : Object.fromEntries(searchParams);
        const {store,thread} = decisionSnapshot(body.threadId);
        if (req.method === "GET" && !body.threadId && body.workspaceId)
          return sendJson(res,200,decisionView(store.threads,{workspaceId:body.workspaceId}));
        if (!thread || !thread.workspaceId || thread.workspaceId !== body.workspaceId)
          return sendJson(res,404,{error:"请在当前工作区重新选择对话"});
        if (req.method === "GET") return sendJson(res,200,decisionView(store.threads,thread));
        const pinned = pinDecision(store.threads,thread,body);
        writeStore(store);
        return sendJson(res,201,pinned);
      }
      if (await knowledge.handle(req, res, pathname, searchParams)) return;

      if (pathname === "/api/wallpaper/shaders" && req.method === "GET") {
        return sendJson(res, 200, getWeeklyShaders(DATA_DIR));
      }

      if (pathname === "/api/wallpaper/list" && req.method === "GET") {
        const items = await getPopularWallpapers(DATA_DIR);
        const store = readStore();
        return sendJson(res, 200, {
          items: items.map((it, idx) => ({
            url: it.url,
            title: it.title || "未命名壁纸",
            idx,
            isLive: String(it.url || "").startsWith("live://"),
          })),
          currentUrl: store.wallpaper?.url || "",
        });
      }

      if (pathname === "/api/wallpaper/select" && req.method === "POST") {
        const body = await readJsonBody(req);
        const url = String(body?.url || "").trim();
        if (!url) return sendJson(res, 400, { error: "Missing wallpaper url" });
        const title = String(body?.title || "自定义壁纸").slice(0, 120);
        const rawIdx = Number.parseInt(String(body?.idx ?? "0"), 10);
        const nextIdx = Number.isFinite(rawIdx) && rawIdx >= 0 ? rawIdx + 1 : 0;
        const wallpaper = { url, title, nextIdx };
        const store = readStore();
        store.wallpaper = wallpaper;
        writeStore(store);
        return sendJson(res, 200, wallpaper);
      }

      if (pathname === "/api/wallpaper/next" && req.method === "GET") {
        const items = await getPopularWallpapers(DATA_DIR);
        const rawIdx = Number.parseInt(searchParams.get("idx") || "0", 10);
        const idx = Number.isFinite(rawIdx) && rawIdx >= 0 ? rawIdx % items.length : 0;
        const picked = items[idx];
        const wallpaper = {
          url: picked.url,
          title: picked.title,
          idx,
          nextIdx: (idx + 1) % items.length,
          total: items.length,
          updatedAt: new Date().toISOString(),
        };
        const store = readStore();
        store.wallpaper = wallpaper;
        writeStore(store);
        return sendJson(res, 200, wallpaper);
      }

      if (pathname === "/api/wallpaper/clear" && req.method === "POST") {
        const store = readStore();
        store.wallpaper = null;
        writeStore(store);
        return sendJson(res, 200, { ok: true, wallpaper: null });
      }

      if (pathname === "/api/daily-backdrop.svg" && (req.method === "GET" || req.method === "HEAD")) {
        const now = new Date();
        const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const svg = buildDailyBackdropSvg(dateStr);
        res.writeHead(200, {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        });
        res.end(req.method === "HEAD" ? undefined : svg);
        return;
      }

      if (pathname === "/rollback" && (req.method === "GET" || req.method === "HEAD")) {
        const html = renderEmergencyRollbackPage();
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
        });
        res.end(req.method === "HEAD" ? undefined : html);
        return;
      }

      if (pathname === "/api/releases" && req.method === "GET") {
        const store = readStore();
        const busyCount = store.threads.filter((t) => t.liveRun?.status === "running" || t.liveRun?.status === "starting").length;
        return sendJson(res, 200, listReleases({
          releaseRoot: process.env.RELEASE_ROOT || path.join(DATA_DIR, "releases"),
          currentLink: process.env.CURRENT_LINK || path.join(DATA_DIR, "current"),
          currentVersion: BUILD_INFO.version,
          busyCount,
        }));
      }

      if (pathname === "/api/releases/rollback" && req.method === "POST") {
        const body = await readJsonBody(req);
        const result = requestRollback({
          releaseId: body?.releaseId,
          releaseRoot: process.env.RELEASE_ROOT || path.join(DATA_DIR, "releases"),
          currentLink: process.env.CURRENT_LINK || path.join(DATA_DIR, "current"),
          dataDir: DATA_DIR,
          requestDir: process.env.ROLLBACK_REQUEST_DIR || DATA_DIR,
        });
        return sendJson(res, result.status, result.body);
      }

      if (pathname === "/api/busy-count" && req.method === "GET") {
        const exclude = new Set(
          String(searchParams.get("exclude") || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        );
        const store = readStore();
        const busyThreads = store.threads
          .filter((t) => !exclude.has(t.id) && (t.liveRun?.status === "running" || t.liveRun?.status === "starting"))
          .map((t) => ({ id: t.id, title: t.title, status: t.liveRun.status, provider: t.liveRun.provider }));
        return sendJson(res, 200, { busy: busyThreads.length, threads: busyThreads });
      }

      if (pathname === "/api/model-catalogs" && req.method === "GET") {
        return sendJson(res, 200, { providers: await providers() });
      }

      if (pathname === "/api/bootstrap" && req.method === "GET") {
        const summaryView = searchParams.get("view") === "summary";
        if (summaryView) {
          if (PROVIDERS.length || searchParams.get("deferCatalog") === "1") {
            void providers().then((list) => { if (Array.isArray(list) && list.length) PROVIDERS = list; }).catch(() => {});
          } else {
            PROVIDERS = await loadProvidersBounded();
          }
          void syncFeishuWorkflows().catch((error) => console.warn("[Feishu sync]", error.message));
        } else {
          PROVIDERS = await loadProvidersBounded();
          await Promise.race([
            syncFeishuWorkflows({ scheduled: true }).catch((error) => console.warn("[Feishu sync]", error.message)),
            new Promise((resolve) => setTimeout(resolve, BOOTSTRAP_UPSTREAM_TIMEOUT_MS)),
          ]);
        }
        const view = summaryView && readThreadView?.(summaries, refreshSummary);
        const store = view || readStore();
        let bootstrapThreads = store.threads;
        if (summaryView) {
          let activeThreadId = null;
          if (searchParams.get("includeActive") === "1") {
            const requestedId = searchParams.get("activeThreadId") || "";
            if (requestedId && store.threads.some((t) => t.id === requestedId)) {
              activeThreadId = requestedId;
            } else {
              const firstWsId = store.workspaces[0]?.id || null;
              const pickMostRecent = (list) => {
                if (!list.length) return null;
                let best = list[0];
                let bestTs = Date.parse(best.updatedAt || best.createdAt || "") || 0;
                for (let i = 1; i < list.length; i++) {
                  const ts = Date.parse(list[i].updatedAt || list[i].createdAt || "") || 0;
                  if (ts > bestTs) { best = list[i]; bestTs = ts; }
                }
                return best;
              };
              const chosen =
                pickMostRecent(store.threads.filter((t) => !t.archived && (!firstWsId || t.workspaceId === firstWsId))) ||
                pickMostRecent(store.threads.filter((t) => !t.archived)) ||
                pickMostRecent(store.threads);
              activeThreadId = chosen?.id || null;
            }
          }
          bootstrapThreads = store.threads.map((row) => {
            if (activeThreadId && row.id === activeThreadId) {
              const t = view ? view.detail(row.id) : row;
              const allTurns = Array.isArray(t.turns) ? t.turns : [];
              const maxInitial = 30;
              const hasMoreTurns = allTurns.length > maxInitial;
              return {
                ...t,
                turns: hasMoreTurns ? allTurns.slice(-maxInitial) : allTurns,
                turnCount: allTurns.length,
                hasMoreTurns,
                turnsLoaded: true,
              };
            }
            return view ? row : summarizeThread(row);
          });
        }
        const partial = summaryView && searchParams.get("scope") === "active" ?
          activeSnapshot(bootstrapThreads,searchParams.get("activeThreadId"),"",0) : null;
        return sendJson(res, 200, {
          providers: PROVIDERS,
          workspaces: store.workspaces,
          threads: bootstrapThreads,
          ...partial,
          quotas: store.quotas,
          buildInfo: BUILD_INFO,
          wallpaper: store.wallpaper ?? null,
          wallpaperCatalogVersion: getWeeklyShaders(DATA_DIR).version,
        });
      }

      const QUOTA_PROVIDERS = new Set(["claude", "codex", "agy"]);
      const normalizeSubscriptionExpiry = (value) => {
        if (value === null || value === undefined || value === "") return null;
        const str = String(value).trim();
        if (!str) return null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return undefined;
        const [y, m, d] = str.split("-").map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return undefined;
        return str;
      };
      const mergeSubscriptionExpiries = (quotas, store) => {
        if (!quotas || !Array.isArray(quotas.items)) return quotas;
        const overrides = store?.subscriptionExpiries && typeof store.subscriptionExpiries === "object"
          ? store.subscriptionExpiries
          : {};
        return {
          ...quotas,
          items: quotas.items.map((item) => {
            const manual = normalizeSubscriptionExpiry(overrides[item.provider]) || null;
            if (manual) {
              return { ...item, subscriptionExpiresAt: manual, subscriptionExpirySource: "manual" };
            }
            if (item.subscriptionExpirySource === "manual") {
              return { ...item, subscriptionExpiresAt: null, subscriptionExpirySource: null };
            }
            return {
              ...item,
              subscriptionExpiresAt: item.subscriptionExpiresAt || null,
              subscriptionExpirySource: item.subscriptionExpiresAt ? (item.subscriptionExpirySource || "auto") : null,
            };
          }),
        };
      };

      if (pathname === '/api/agy-pool') {
        return await handlePool(req,res,{path:poolSocket && 'agy',provider:'agy',authorized:isTerminalAuthorized,
          publicBaseUrl:PUBLIC_BASE_URL,lookup,query:searchParams},(_,payload)=>agyPool(payload));
      }
      if (pathname === '/api/claude-pool') {
        return await handlePool(req,res,{path:poolSocket,authorized:isTerminalAuthorized,publicBaseUrl:PUBLIC_BASE_URL,lookup,query:searchParams});
      }
      if (pathname === "/api/quotas/subscription-expiry" && req.method === "PATCH") {
        const body = await readJsonBody(req);
        const provider = String(body?.provider || "").trim().toLowerCase();
        if (!QUOTA_PROVIDERS.has(provider)) {
          return sendJson(res, 400, { error: "不支持的订阅渠道" });
        }
        const normalized = normalizeSubscriptionExpiry(body?.expiresAt);
        if (normalized === undefined) {
          return sendJson(res, 400, { error: "到期日期格式需为 YYYY-MM-DD" });
        }
        const store = readStore();
        if (!store.subscriptionExpiries || typeof store.subscriptionExpiries !== "object") {
          store.subscriptionExpiries = {};
        }
        if (normalized) {
          store.subscriptionExpiries[provider] = normalized;
        } else {
          delete store.subscriptionExpiries[provider];
        }
        if (store.quotas) {
          store.quotas = mergeSubscriptionExpiries(store.quotas, store);
        }
        writeStore(store);
        return sendJson(res, 200, {
          ok: true,
          provider,
          expiresAt: normalized,
          quotas: store.quotas || null,
        });
      }

      if (pathname === "/api/quotas" && req.method === "GET") {
        const store = readStore();
        const refresh = searchParams.get("refresh") === "1";
        const targetProvider = searchParams.get("provider") || "";
        const claudeQuotaPath = path.join(QUOTA_STATE_DIR, "claude-quota.json");
        const agyQuotaPath = path.join(QUOTA_STATE_DIR, "agy-quota.json");
        const statMtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
        const storedUpdatedMs = store.quotas?.updatedAt ? Date.parse(store.quotas.updatedAt) : 0;
        const filesNewerThanStore =
          Boolean(store.quotas) &&
          Math.max(statMtime(claudeQuotaPath), statMtime(agyQuotaPath)) > (Number.isFinite(storedUpdatedMs) ? storedUpdatedMs : 0);
        if (!refresh && store.quotas && Number.isFinite(storedUpdatedMs) && Date.now() - storedUpdatedMs >= QUOTA_AUTO_STALE_MS && Date.now() - lastQuotaTriggerAt >= QUOTA_AUTO_COOLDOWN_MS) {
          lastQuotaTriggerAt = Date.now();
          try {
            fs.writeFileSync(path.join(DATA_DIR, ".quota-refresh-trigger"), `${Date.now()}\n`, "utf8");
          } catch {}
        }
        if (refresh || !store.quotas || filesNewerThanStore) {
          const inflightKey = `${refresh ? "refresh" : "init"}:${targetProvider || "all"}`;
          let pending = quotaRefreshInFlight.get(inflightKey);
          if (!pending) {
            pending = (async () => {
              if (refresh && targetProvider !== "codex" && QUOTA_WAIT_MS > 0 && Date.now() - lastQuotaTriggerAt >= QUOTA_TRIGGER_COOLDOWN_MS) {
                lastQuotaTriggerAt = Date.now();
                const watchFiles = targetProvider === "claude"
                  ? [claudeQuotaPath]
                  : targetProvider === "agy"
                    ? [agyQuotaPath]
                    : [claudeQuotaPath, agyQuotaPath];
                const before = watchFiles.map(statMtime);
                let triggered = false;
                try {
                  fs.writeFileSync(path.join(DATA_DIR, ".quota-refresh-trigger"), `${Date.now()}\n`, "utf8");
                  triggered = true;
                } catch {}
                if (triggered) {
                  const deadline = Date.now() + QUOTA_WAIT_MS;
                  while (Date.now() < deadline) {
                    await new Promise((r) => setTimeout(r, 400));
                    if (watchFiles.every((p, idx) => statMtime(p) > before[idx])) break;
                  }
                }
              }
              const quotas = await quotaSnapshot(refresh, {
                provider: targetProvider,
                previous: readStore().quotas,
              });
              const latest = readStore();
              const merged = mergeSubscriptionExpiries(quotas, latest);
              latest.quotas = merged;
              writeStore(latest);
              return merged;
            })().finally(() => {
              quotaRefreshInFlight.delete(inflightKey);
            });
            quotaRefreshInFlight.set(inflightKey, pending);
          }
          const quotas = await pending;
          return sendJson(res, 200, mergeSubscriptionExpiries(quotas, readStore()));
        }
        return sendJson(res, 200, mergeSubscriptionExpiries(store.quotas, store));
      }

      if (pathname === "/api/uploads" && req.method === "POST") {
        const headerName = String(req.headers["x-file-name"] || "upload.bin");
        const rawName = safeDecodeURIComponent(headerName, headerName);
        const safeBase = path.basename(rawName).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").slice(0, 120) || "upload.bin";
        const mime = String(req.headers["content-type"] || "application/octet-stream").split(";")[0].trim();
        const buf = await readRawBody(req, MAX_UPLOAD_BYTES);
        if (!buf.length) return sendJson(res, 400, { error: "空文件无法上传" });
        fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        const id = `f-${crypto.randomBytes(6).toString("hex")}`;
        const storedName = `${id}-${safeBase}`;
        const fullPath = path.join(UPLOADS_DIR, storedName);
        fs.writeFileSync(fullPath, buf);
        let textPreview = null;
        if ((mime.startsWith("text/") || mime === "application/json" || TEXT_EXT_RE.test(safeBase)) && buf.length <= 64 * 1024) {
          textPreview = buf.toString("utf8").slice(0, 12000);
        } else if (isOfficeFile(safeBase)) {
          try {
            textPreview = parseOfficeFile(fullPath, safeBase).text.slice(0, 12000);
          } catch {}
        }
        return sendJson(res, 201, {
          id,
          name: safeBase,
          storedName,
          size: buf.length,
          mime,
          url: `/zhimengyuan/api/uploads/${encodeURIComponent(storedName)}`,
          ...(textPreview !== null ? { textPreview } : {}),
        });
      }

      const uploadGetMatch = pathname.match(/^\/api\/uploads\/([^/]+)$/);
      if (uploadGetMatch && req.method === "GET") {
        let decodedName = "";
        try {
          decodedName = decodeURIComponent(uploadGetMatch[1]);
        } catch {
          return sendJson(res, 400, { error: "无效的附件名称" });
        }
        const storedName = path.basename(decodedName);
        const fullPath = resolveUploadFilePath(storedName);
        if (!fullPath || !fs.existsSync(fullPath)) {
          return sendJson(res, 404, { error: "附件不存在" });
        }
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(storedName)}`,
          "Cache-Control": "private, max-age=3600",
        });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }

      if (pathname === "/api/workspaces" && req.method === "POST") {
        return sendJson(res, 409, { error: "工作目录由 zhimengyuan 服务端统一管理，此处不会创建虚假挂载。" });
      }

      if (pathname === "/api/threads/search" && req.method === "GET") {
        const q = searchParams.get("q") || "";
        const workspaceId = searchParams.get("workspaceId") || "";
        const rawLimit = searchParams.get("limit");
        const limit = rawLimit ? Number.parseInt(rawLimit, 10) : 80;
        const store = readStore();
        return sendJson(res, 200, searchThreads(store.threads, q, { workspaceId, limit, snapshotKey }));
      }

      if (pathname === "/api/threads" && req.method === "GET") {
        void syncFeishuWorkflows().catch(error => console.warn("[Feishu sync]", error.message));
        const limit = searchParams.get("limit");
        const offset = Number(searchParams.get("offset") ?? 0);
        const summaryView = searchParams.get("view") === "summary";
        if (limit !== null && (!/^[1-9][0-9]*$/.test(limit) || Number(limit) > 200
            || !Number.isSafeInteger(offset) || offset < 0)) {
          return sendJson(res, 400, { error: "limit must be 1–200 and offset must be a nonnegative integer" });
        }
        if (summaryView && searchParams.get("scope") === "active") {
          const rows = readThreadView?.(summaries,refreshSummary)?.threads || readStore().threads.map(refreshSummary);
          const page = activeSnapshot(rows, searchParams.get("activeThreadId"), searchParams.get("cursor"),Number(limit || 30));
          return page ? sendJson(res,200,page) : sendJson(res,409,{error:"归档列表已变化，请重新加载"});
        }
        if (summaryView && readThreadView) {
          const { threads } = readThreadView(summaries, refreshSummary, limit === null ? 0 : offset, limit);
          return sendJson(res, 200, { threads });
        }
        const store = readStore();
        const threads = limit === null ? store.threads : store.threads.slice(offset, offset + Number(limit));
        if (summaryView) return sendJson(res, 200, { threads: threads.map(refreshSummary) });
        return sendJson(res, 200, { threads });
      }

      if (pathname === "/api/threads/fanout" && req.method === "POST") {
        const body = await readJsonBody(req);
        const promptText = String(body.prompt || "").trim();
        if (!promptText) return sendJson(res, 400, { error: "请输入要并行对比的任务内容" });
        if (body.createWorktrees === false) {
          return sendJson(res, 409, { error: "不支持同目录并行写入，请改用单引擎串行执行" });
        }
        const rawTargets = body.targets === undefined ? [{ provider: "claude" }, { provider: "codex" }] : body.targets;
        if (!Array.isArray(rawTargets) || rawTargets.length < 2 || rawTargets.length > 3) {
          return sendJson(res, 400, { error: "请选择 2 至 3 个对比目标" });
        }
        await loadProvidersBounded();
        const store = readStore();
        const workspaceId = body.workspaceId || store.workspaces[0]?.id;
        const workspace = store.workspaces.find((w) => w.id === workspaceId);
        if (!workspace) return sendJson(res, 404, { error: "工作区不存在" });
        const compareGroupId = `cmp-${crypto.randomBytes(4).toString("hex")}`;
        const now = new Date().toISOString();
        const createdThreads = [];
        for (const t of rawTargets) {
          const provider = String(t?.provider || "").trim();
          if (!["agy", "claude", "codex"].includes(provider)) {
            return sendJson(res, 400, { error: `未知执行器: ${provider}` });
          }
          const providerMeta = PROVIDERS.find((entry) => entry.id === provider);
          if (!providerMeta?.models.length) {
            return sendJson(res, 503, { error: `执行器 ${provider} 模型目录暂不可用` });
          }
          const model = t.model && providerMeta.models.includes(t.model) ? t.model : providerMeta.defaultModel;
          const effortResolved = resolveEffort(providerMeta, model, t.effort, null);
          if ((t.model && t.model !== model) || effortResolved.invalid) {
            return sendJson(res, 400, { error: `目标 ${createdThreads.length + 1} 模型或思考强度不可用` });
          }
          const titlePrefix = `[对比·${provider.toUpperCase()}] `;
          const shortPrompt = promptText.replace(/\s+/g, " ").slice(0, 28);
          const thread = {
            id: `th-${crypto.randomBytes(4).toString("hex")}`,
            workspaceId,
            title: `${titlePrefix}${shortPrompt}`,
            activeProvider: providerMeta.id,
            activeModel: model,
            activeEffort: effortResolved.invalid ? null : effortResolved.effort,
            compareGroupId,
            compareRole: providerMeta.id,
            compareTargetId: `${compareGroupId}-${createdThreads.length + 1}-${provider}`,
            createdAt: now,
            updatedAt: now,
            turns: [],
          };
          createdThreads.push(thread);
        }
        const repo = workspace.path || workspace.localPath || DEFAULT_WORKSPACE_PATH;
        const failure = await prepareComparison(repo, WORKTREES_ROOT, createdThreads, rpc);
        if (failure) return sendJson(res, 409, failure);
        const fresh = readStore();
        fresh.threads.unshift(...createdThreads);
        writeStore(fresh);
        return sendJson(res, 201, {
          compareGroupId,
          threads: createdThreads,
          worktreesCreated: createdThreads.every(t => Boolean(t.worktreePath && t.compareCwdVerifiedAt)),
        });
      }

      if (pathname === "/api/threads" && req.method === "POST") {
        const body = await readJsonBody(req);
        const provider = body.provider || "agy";
        if (!["agy", "claude", "codex"].includes(provider)) {
          return sendJson(res, 400, { error: "未知执行器" });
        }
        let providerMeta = PROVIDERS.find((entry) => entry.id === provider);
        if (!providerMeta?.models.length || (body.model && !providerMeta.models.includes(body.model))) {
          await loadProvidersBounded();
          providerMeta = PROVIDERS.find((entry) => entry.id === provider);
        }
        if (!providerMeta?.models.length) {
          return sendJson(res, 503, { error: "执行器模型目录暂不可用，请稍后重试" });
        }
        const model = body.model || providerMeta.defaultModel;
        if (!providerMeta.models.includes(model)) return sendJson(res, 400, { error: "未知模型，请刷新模型列表" });
        const store = readStore();
        const workspaceId = body.workspaceId || store.workspaces[0]?.id;
        const serviceTier = body.serviceTier ?? null;
        if (!validServiceTier(providerMeta, model, serviceTier)) {
          return sendJson(res, 400, { error: "当前模型不支持所选速度，请刷新模型列表" });
        }
        const effortResolved = resolveEffort(providerMeta, model, body.effort, null);
        if (effortResolved.invalid) return sendJson(res,400,{error:'请选择该模型支持的真实思考强度'});
        const now = new Date().toISOString();
        const thread = {
          id: `th-${crypto.randomBytes(4).toString("hex")}`,
          workspaceId,
          title: String(body.title || "新对话").trim(),
          activeProvider: providerMeta.id,
          activeModel: model,
          activeEffort: effortResolved.effort,
          activeServiceTier: serviceTier,
          createdAt: now,
          updatedAt: now,
          turns: [],
        };
        store.threads.unshift(thread);
        writeStore(store);
        return sendJson(res, 201, thread);
      }

      const previewMatch = pathname.match(/^\/api\/threads\/([^/]+)\/handoff-preview$/);
      if (previewMatch && req.method === "GET") {
        const thread = lookup(previewMatch[1]);
        if (!thread) return sendJson(res,404,{error:"会话不存在"});
        const provider = searchParams.get("provider");
        const needed = provider !== thread.activeProvider || !thread.nativeSessions?.[provider];
        return sendJson(res,200,{text:needed ? buildHandoffContext(thread) : "",limit:9000,quoteLimit:60000});
      }
      const windowMatch = pathname.match(/^\/api\/threads\/([^/]+)\/window$/);
      if (windowMatch && req.method === "GET") {
        const around = searchParams.get("around");
        const limit = Number(searchParams.get("limit") ?? 30);
        if (!around || !Number.isInteger(limit) || limit < 1 || limit > 100) return sendJson(res,400,{error:"原文范围无效"});
        const thread = lookup(windowMatch[1]);
        const index = thread?.turns?.findIndex(turn => turn.id === around) ?? -1;
        if (index < 0) return sendJson(res,404,{error:"原文已不存在"});
        const total = thread.turns.length;
        const offset = Math.max(0,Math.min(total-limit,index-Math.floor(limit/2)));
        return sendJson(res,200,{around,offset,total,thread:{...thread,turns:thread.turns.slice(offset,offset+limit).map(t => ({...t,sourceHash:crypto.createHash("sha256").update(String(t.content ?? "")).digest("hex")})),turnCount:total,hasMoreTurns:total>limit,turnsLoaded:true}});
      }
      const readMatch=pathname.match(/^\/api\/threads\/([^/]+)$/);
      if(readMatch && req.method==='GET') {
        const thread = lookup(readMatch[1]);
        if(!thread)return sendJson(res,404,{error:'会话不存在'});
        thread.queueBlockReason = blockReason(thread);
        const tailParam = Number.parseInt(searchParams.get("tail") || "", 10);
        const allTurns = Array.isArray(thread.turns) ? thread.turns : [];
        let responseThread = thread;
        if (Number.isFinite(tailParam) && tailParam > 0 && allTurns.length > tailParam) {
          responseThread = {
            ...thread,
            turns: allTurns.slice(-tailParam),
            turnCount: allTurns.length,
            hasMoreTurns: true,
            turnsLoaded: true,
          };
        } else {
          responseThread = {
            ...thread,
            turnCount: allTurns.length,
            hasMoreTurns: false,
            turnsLoaded: true,
          };
        }
        return sendJson(res,200,{thread:responseThread,refreshing:refreshing.has(thread.id)||workflowWatchers.has(thread.id)});
      }

      const threadItemMatch = pathname.match(/^\/api\/threads\/([^/]+)$/);
      if (threadItemMatch && req.method === "PATCH") {
        const threadId = threadItemMatch[1];
        const body = await readJsonBody(req);
        const store = readStore();
        const thread = store.threads.find((t) => t.id === threadId);
        if (!thread) return sendJson(res, 404, { error: "Thread not found" });
        if (typeof body.title === "string") {
          const nextTitle = body.title.trim();
          if (!nextTitle) return sendJson(res, 400, { error: "title cannot be empty" });
          thread.title = nextTitle.slice(0, 80);
        }
        if (typeof body.pinned === "boolean") {
          thread.pinned = body.pinned;
        }
        if (typeof body.archived === "boolean") {
          thread.archived = body.archived;
          if(body.archived)detachTracking(store,threadId,false);
        }
        thread.updatedAt = new Date().toISOString();
        writeStore(store);
        return sendJson(res, 200, thread);
      }

      if (threadItemMatch && req.method === "DELETE") {
        const threadId = threadItemMatch[1];
        const force = searchParams.get("force") === "1";
        const store = readStore();
        const idx = store.threads.findIndex((t) => t.id === threadId);
        if (idx < 0) return sendJson(res, 404, { error: "Thread not found" });
        const target = store.threads[idx];
        const isRunning = !settled(target.liveRun) || target.liveRun?.deliveryCheck;
        if (isRunning) return sendJson(res, 409, { error: "任务正在执行中，无法删除该对话" });
        if (!force && target.turns && target.turns.length > 0) {
          return sendJson(res, 409, { error: "Only empty idle threads can be auto-released" });
        }
        store.threads.splice(idx, 1);
        detachTracking(store,threadId,true);
        writeStore(store);
        silenceReports.observe(null,threadId);
        cleanupOrphanedUploads(target, store.threads);
        return sendJson(res, 200, { deleted: threadId });
      }

      // Real user confirms/rejects the current delivery item in its own thread (stale ids rejected; no release authority).
      const deliveryMatch = pathname.match(/^\/api\/threads\/([^/]+)\/delivery$/);
      if (deliveryMatch && req.method === "POST") {
        const body = await readJsonBody(req);
        const {store, thread} = decisionSnapshot(deliveryMatch[1]);
        if (!thread) return sendJson(res, 404, { error: "Thread not found" });
        const result = reviewDelivery(thread, { id: body?.id, action: body?.action });
        if (!result.ok) return sendJson(res, result.status, { error: result.error });
        if (result.replayed) return sendJson(res, 200, { thread, replayed: true });
        thread.updatedAt = new Date().toISOString();
        writeStore(store, { type: "thread.updated", payload: { thread } });
        return sendJson(res, 200, { thread });
      }

      const goalMatch = pathname.match(/^\/api\/threads\/([^/]+)\/goal$/);
      if (goalMatch && req.method === "POST") {
        const threadId = goalMatch[1];
        const body = await readJsonBody(req);
        const goalText = String(body.goal || "").trim();
        if (!goalText) return sendJson(res, 400, { error: "goal is required" });
        if (!PROVIDERS.length) PROVIDERS = await providers();
        const store = readStore();
        const thread = store.threads.find((t) => t.id === threadId);
        if (!thread) return sendJson(res, 404, { error: "Thread not found" });
        // Never overwrite an in-flight ordinary run (its liveRun/session) with a new goal round.
        if (thread.queuedTurns?.length || thread.liveRun?.deliveryCheck || jobs.has(threadId) || !settled(thread.liveRun)) {
          return sendJson(res, 409, { error: "当前对话有任务在执行，请等待结束或先停止后再发起目标" });
        }
        const nextProvider = body.provider || thread.activeProvider || "agy";
        const providerMeta = PROVIDERS.find((p) => p.id === nextProvider);
        if (!providerMeta) return sendJson(res, 400, { error: "未知执行器" });
        const nextModel = body.model || providerMeta.defaultModel;
        const serviceTier = body.serviceTier ?? null;
        if (!validServiceTier(providerMeta, nextModel, serviceTier)) {
          return sendJson(res, 400, { error: "当前模型不支持所选速度，请刷新模型列表" });
        }
        const effortResolved = resolveEffort(providerMeta, nextModel, body.effort, thread.activeEffort);
        const nextEffort = effortResolved.invalid ? null : effortResolved.effort;
        const maxRounds = Math.min(12, Math.max(1, Number(body.maxRounds) || 5));
        const criteria = String(body.criteria || "").trim().slice(0, 500);
        const error = checkDecisions(store,thread,goalText+"\n"+criteria);
        if (error) return sendJson(res,409,{error});
        const requireApprovalBeforeRelease =
          body.requireApprovalBeforeRelease === true ||
          /发布|上线|release|deploy|重启服务/i.test(`${goalText} ${criteria}`);
        const now = new Date().toISOString();
        thread.goal = {
          id: `goal-${crypto.randomBytes(4).toString("hex")}`,
          text: goalText,
          criteria,
          maxRounds,
          round: 1,
          status: "running",
          requireApprovalBeforeRelease,
          provider: nextProvider,
          model: nextModel,
          effort: nextEffort,
          serviceTier,
          startedAt: now,
          updatedAt: now,
        };
        if (thread.title === "新对话") thread.title = `🎯 ${goalText.slice(0, 28)}`;
        const firstPrompt =
          `[🎯 目标自动推进 · 第 1/${maxRounds} 轮]\n` +
          `最终目标：${goalText}\n` +
          (criteria ? `验收条件：${criteria}\n` : "") +
          (requireApprovalBeforeRelease
            ? `安全决策门：涉及生产发布、服务重启或高危变更前，先完成本地测试并暂停输出变更摘要，待用户明确批准后再执行发布。\n`
            : "") +
          `请制定步骤并立即开始执行；每轮汇报当前进展。本地产物请保存在工作区 artifacts/ 下并在回复中用 markdown 链接列出；当目标完全达成并验证通过时，请在回复结尾输出结构化 JSON {"goal_done": true, "evidence": "<简短验证证据>"}。系统会独立读回产物核验，文字声明本身不作为完成证据。`;
        const userTurn = launchThreadTurn(thread, {
          content: firstPrompt,
          provider: nextProvider,
          model: nextModel,
          effort: nextEffort,
          serviceTier,
          clientRequestId: `goal-${thread.goal.id}-r1`,
        });
        return sendJson(res, 202, { thread, userTurn, goal: thread.goal, accepted: true });
      }

      if (pathname === "/api/threads/import" && req.method === "POST") {
        const body = await readJsonBody(req);
        const src = body?.thread && typeof body.thread === "object" ? body.thread : body;
        if (!src || !Array.isArray(src.turns)) {
          return sendJson(res, 400, { error: "Invalid thread payload: turns array is required" });
        }
        const store = readStore();
        const now = new Date().toISOString();
        const rawId = typeof src.id === "string" && /^th-[a-zA-Z0-9_-]{4,64}$/.test(src.id) ? src.id : "";
        const id = rawId && !store.threads.some((t) => t.id === rawId)
          ? rawId
          : `th-${crypto.randomBytes(4).toString("hex")}`;
        const imported = {
          id,
          workspaceId: store.workspaces.some((w) => w.id === src.workspaceId)
            ? src.workspaceId
            : (store.workspaces[0]?.id || "ws-default"),
          title: String(src.title || "导入的对话").slice(0, 80),
          activeProvider: ["claude", "codex", "agy"].includes(src.activeProvider) ? src.activeProvider : "agy",
          activeModel: typeof src.activeModel === "string" ? src.activeModel : "",
          activeEffort: src.activeEffort || null,
          nativeSessions: {},
          turns: src.turns.slice(-500).map((t) => ({
            imported: true,
            id: typeof t.id === "string" ? t.id : `turn-${crypto.randomBytes(4).toString("hex")}`,
            role: ["user", "assistant", "system"].includes(t.role) ? t.role : "assistant",
            provider: t.provider || src.activeProvider || "agy",
            model: t.model || "",
            content: String(t.content || ""),
            createdAt: t.createdAt || now,
          })),
          createdAt: src.createdAt || now,
          updatedAt: now,
        };
        store.threads.unshift(imported);
        writeStore(store, { type: "threads.changed", payload: { threadId: imported.id } });
        return sendJson(res, 201, { ok: true, thread: imported });
      }

      const exportMatch = pathname.match(/^\/api\/threads\/([^/]+)\/export$/);
      if (exportMatch && req.method === "GET") {
        const [, threadId] = exportMatch;
        const store = readStore();
        const thread = store.threads.find((t) => t.id === threadId);
        if (!thread) return sendJson(res, 404, { error: "Thread not found" });
        const fmt = (searchParams.get("format") || "json").toLowerCase();
        if (fmt === "md" || fmt === "markdown") {
          const md = [
            `# ${thread.title || thread.id}`,
            ``,
            `- ID: \`${thread.id}\``,
            `- 更新时间: ${thread.updatedAt || ""}`,
            ``,
            ...(thread.turns || []).map((t) => `## ${t.role === "user" ? "用户" : (t.provider || t.role)} (${t.createdAt || ""})\n\n${t.content || ""}\n`),
          ].join("\n");
          res.writeHead(200, {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": `attachment; filename="${thread.id}.md"`,
          });
          return res.end(md);
        }
        return sendJson(res, 200, { exportedAt: new Date().toISOString(), thread });
      }

      const rewindMatch = pathname.match(/^\/api\/threads\/([^/]+)\/rewind$/);
      if (rewindMatch && req.method === "POST") {
        const [, threadId] = rewindMatch;
        const body = await readJsonBody(req);
        const store = readStore();
        const thread = store.threads.find((t) => t.id === threadId);
        if (!thread) return sendJson(res, 404, { error: "Thread not found" });
        if (thread.liveRun?.deliveryCheck) return sendJson(res, 409, { error: "交付核验中，请稍后再撤回" });
        if (!settled(thread.liveRun) || thread.queuedTurns?.length) {
          return sendJson(res, 409, { error: "当前任务正在运行，请先按 Esc 或点击停止后再撤回" });
        }
        const turns = Array.isArray(thread.turns) ? thread.turns : [];
        let idx = -1;
        if (body.turnId) idx = turns.findIndex((t) => t.id === body.turnId);
        else if (Number.isInteger(body.turnIndex) && body.turnIndex >= 0 && body.turnIndex < turns.length) idx = body.turnIndex;
        if (idx < 0) return sendJson(res, 404, { error: "Turn not found" });
        const target = turns[idx];
        thread.turns = turns.slice(0, idx);
        thread.nativeSessions = {};
        if (thread.liveRun) delete thread.liveRun;
        thread.updatedAt = new Date().toISOString();
        writeStore(store, { type: "thread.updated", payload: { thread } });
        return sendJson(res, 200, { ok: true, thread, rewoundContent: target?.content || "" });
      }

      const queueSteerMatch = pathname.match(/^\/api\/threads\/([^/]+)\/queue\/([^/]+)\/steer$/);
      if (queueSteerMatch && req.method === "POST") {
        const [, threadId, queueId] = queueSteerMatch;
        const initial = lookup(threadId);
        if (!initial) return sendJson(res, 404, { error: "会话不存在" });
        const item = initial.queuedTurns?.find(q => q.id === queueId);
        if (!item) {
          const prior = initial.turns.find(t => t.queueId === queueId);
          if (!prior) return sendJson(res, 404, { error: "排队任务已变更" });
          return sendJson(res, 200, { thread: initial, userTurn: prior, steered: !!prior.steered,
            executorQueued: !!prior.executorQueued, alreadyStarted: !prior.steered && !prior.executorQueued });
        }
        if (steering.get(threadId) === queueId) return sendJson(res, 202, { pending: true });
        if (steering.has(threadId)) return sendJson(res, 409, { error: "正在引导，请稍后再试" });
        if (item.steerUncertain) return sendJson(res, 202, { uncertain: true, thread: initial });
        if (item.content?.includes("[[decision:")) return sendJson(res,409,{error:"固定决定需在出队时核对版本，请按队列发送"});
        const run = initial.liveRun;
        const target = searchParams.get("expectedTurnId");
        if (target && target !== run?.turnId) return sendJson(res, 409, { error: "当前任务已切换" });
        steering.set(threadId, queueId);
        try {
          if (run?.stopRequestedAt || uncertain(run) || run?.status === "paused") {
            return sendJson(res,409,{error:"正在等待原任务确认，暂不能引导"});
          }
          const canSteer = (run?.provider || initial.activeProvider) === "codex" && run?.status === "running" && run.threadId && run.turnId;
          let prioritized = !canSteer;
          let receipt;
          if (canSteer) {
            const quote = resolveQuotedTurn(initial,item.quotedTurn);
            if (!quote.ok) return sendJson(res,quote.status,{error:quote.error});
            const prompt = buildQuotePrompt(initial, item.quotedTurn) + item.content + buildAttachmentPromptSuffix(item.attachments);
            // Persist a hold before dispatch. A lost acknowledgement must never auto-run as a second turn.
            item.steerUncertain = true;
            saveThread(initial);
            try {
              receipt = await steerTurn(initial, prompt);
              // An agent can accept the input as a follow-up instead of injecting it.
              if (receipt?.turn?.id && !receipt.turnId) receipt = { ...receipt, queued: true };
              prioritized = receipt?.steering === false && !receipt.queued;
              if (!prioritized && receipt?.queued !== true && (receipt?.turnId ? receipt.turnId !== run.turnId : receipt?.steering !== true)) {
                return sendJson(res, 202, { uncertain: true });
              }
            } catch (error) {
              if (!error.definitive || error.httpStatus >= 500 || error.httpStatus === 408 || /timed? ?out|unknown outcome|outcome unknown|disconnected|connection (closed|lost)/i.test(error.message)) {
                return sendJson(res, 202, { uncertain: true });
              }
              prioritized = true;
            }
          }
          const thread = lookup(threadId);
          const idx = thread?.queuedTurns?.findIndex(q => q.id === queueId) ?? -1;
          if (idx < 0) return sendJson(res, 404, { error: "排队任务已变更" });
          const [current] = thread.queuedTurns.splice(idx, 1);
          delete current.steerUncertain;
          thread.updatedAt = new Date().toISOString();
          if (prioritized) {
            if (idx > 0) {
              numberQueue(thread);
              current.queueOrder = thread.queuedTurns[0].queueOrder - 1;
            }
            thread.queuedTurns.unshift(current);
            saveThread(thread);
            return sendJson(res, 200, { ok: true, prioritized, thread });
          }
          const executorQueued = receipt.queued === true;
          const userTurn = {
            id: `turn-${crypto.randomBytes(4).toString("hex")}`,
            role: "user", queueId, clientRequestId: item.clientRequestId,
            ...(item.autoAssist ? {autoAssist:true} : {}),
            provider: run.provider || initial.activeProvider, model: initial.activeModel,
            effort: initial.activeEffort, serviceTier: initial.activeServiceTier ?? null,
            content: item.content, ...(executorQueued ? { executorQueued } : { steered: true }),
            ...(item.attachments?.length ? { attachments: item.attachments } : {}),
            ...(item.quotedTurn ? { quotedTurn: item.quotedTurn } : {}),
            createdAt: thread.updatedAt,
          };
          thread.turns.push(userTurn);
          if (!executorQueued && thread.liveRun?.turnId === run.turnId) {
            thread.liveRun.steeredItems ||= [];
            thread.liveRun.steeredItems.push({ id: userTurn.id, content: item.content, at: thread.updatedAt });
          }
          saveThread(thread);
          return sendJson(res, 200, { thread, userTurn, steered: !executorQueued, executorQueued, inFlight: !executorQueued });
        } finally {
          steering.delete(threadId);
          setImmediate(() => drainQueuedTurn(threadId));
        }
      }

      const queueMatch = pathname.match(/^\/api\/threads\/([^/]+)\/queue\/([^/]+)(?:\/(restore|edit))?$/);
      if (queueMatch && req.method === (queueMatch[3] ? "POST" : "DELETE")) {
        const [, threadId, queueId, action = "delete"] = queueMatch;
        const thread = lookup(threadId);
        if (!thread) return sendJson(res, 404, { error: "Thread not found" });
        if (steering.has(threadId)) return sendJson(res, 409, { error: "正在引导，请稍后再试" });
        const restore = action === "restore";
        const source = restore ? thread.deletedQueuedTurns : thread.queuedTurns;
        const idx = source?.findIndex(q => q.id === queueId) ?? -1;
        if (idx < 0) return sendJson(res, 404, { error: "任务状态已变化，请刷新后重试" });
        const item = source[idx];
        if (restore) {
          if (thread.archived) return sendJson(res, 409, { error: "请先取消归档" });
          const queue = thread.queuedTurns ||= [];
          const same = q => item.clientRequestId && q.clientRequestId === item.clientRequestId;
          if (queue.some(same) || thread.turns.some(same)) return sendJson(res, 409, { error: "任务已提交" });
          numberQueue(thread);
          const pos = queue.findIndex(q => q.queueOrder > item.queueOrder);
          queue.splice(pos < 0 ? queue.length : pos, 0, item);
        } else if (action === "delete") {
          numberQueue(thread);
          (thread.deletedQueuedTurns ||= []).unshift(item);
        }
        source.splice(idx, 1);
        thread.updatedAt = new Date().toISOString();
        saveThread(thread);
        if (!restore) setImmediate(() => drainQueuedTurn(threadId));
        if (restore) {
          drainQueuedTurn(threadId);
          return sendJson(res, 200, { thread: lookup(threadId), restored: true });
        }
        return sendJson(res, 200, { thread, removed: true, ...(action === "edit" ? { item } : {}) });
      }

      const resumeMatch = pathname.match(/^\/api\/threads\/([^/]+)\/resume$/);
      if (resumeMatch && req.method === "POST") {
        const threadId = resumeMatch[1];
        // Finish the asynchronous read before comparing and writing the latest run.
        const expected = (await readJsonBody(req))?.expectedRun;
        let {store, thread} = decisionSnapshot(threadId);
        if (uncertain(thread?.liveRun)) return sendJson(res,409,{error:"原任务未决"});
        if (thread?.liveRun?.turnId && !thread.workflow && expected && expected === recoveryKey(thread)) {
          if (!await stoppedAtExecutor(thread)) {
            return sendJson(res, 409, { error: "无法确认原任务已停止，请先核对执行结果" });
          }
          ({store, thread} = decisionSnapshot(threadId));
        }
        if (!thread) return sendJson(res, 404, { error: "Thread not found" });
        if (thread.liveRun?.deliveryCheck) return sendJson(res, 409, { error: "交付核验中，请稍后再重置会话" });
        if (!expected || recoveryKey(thread) !== expected || jobs.has(threadId) ||
            stopSignals.has(threadId) || steering.has(threadId) || workflowWatchers.has(threadId) ||
            refreshing.has(threadId)) {
          return sendJson(res, 409, { error: "任务已变化或尚未确认，请刷新后核对本轮任务" });
        }
        const prov = thread.liveRun?.provider || thread.activeProvider;
        if (prov) {
          if (thread.nativeSessions?.[prov]) delete thread.nativeSessions[prov];
          if (thread.providerThreads?.[prov]) delete thread.providerThreads[prov];
        }
        thread.liveRun = null;
        thread.updatedAt = new Date().toISOString();
        writeStore(store, { type: "thread.updated", payload: { thread } });
        return sendJson(res, 200, { thread, unlocked: true });
      }

      const checkMatch = pathname.match(/^\/api\/threads\/([^/]+)\/recover$/);
      if (checkMatch && req.method === "POST") {
        const id = checkMatch[1];
        const body = await readJsonBody(req);
        const {store,thread} = decisionSnapshot(id);
        if (!thread) return sendJson(res,404,{error:"对话不存在"});
        const run = thread.liveRun;
        if (body.check === true) {
          if (thread.workflow?.detailPending) {
            thread.workflow.detailPending = {attempt:0,nextAt:0};
            saveThread(thread);
            await syncFeishuWorkflows({scheduled:true});
          } else if (run?.hermesRunId && thread.workflow?.runId && !settled(run) && run?.status !== "paused") watchWorkflow(id);
          else if (!settled(run)) await refreshThread(thread);
          return sendJson(res,200,{thread:lookup(id)});
        }
        if (jobs.has(id) || steering.has(id) || refreshing.has(id) || run?.deliveryCheck || (thread.workflow && !run?.attemptId) ||
            thread.goal?.status === "running") return sendJson(res,409,{error:"仍在执行或核对中"});
        const expectedQueue = thread.queuedTurns?.map(q => q.id) || [];
        if (body.workspaceId !== thread.workspaceId || !isDeepStrictEqual(body.queueIds,expectedQueue) ||
            body.attemptId !== run?.attemptId || body.worktreePath !== (thread.worktreePath || "")) {
          return sendJson(res,409,{error:"任务范围或等待队列已变化，请重新核对"});
        }
        if (body.resumeQueueId && body.resumeQueueId === thread.queuedTurns?.[0]?.id && settled(run)) {
          if (run?.admissionBlocked) delete run.admissionBlocked;
          for (const item of thread.queuedTurns) item.protocol = 2;
        } else if (body.acceptRisk === true && uncertain(run) && body.releaseTurnId &&
            body.releaseTurnId === (run.turnId || run.clientRequestId) && body.clientRequestId === run.clientRequestId &&
            body.acceptedAt === run.acceptedAt) {
          thread.releasedAttempts ||= [];
          const receipt = {...run,items:undefined,releasedAt:new Date().toISOString(),workspaceId:thread.workspaceId};
          thread.releasedAttempts.push(receipt);
          detachReleasedSession(thread,receipt);
          thread.liveRun = null;
        } else return sendJson(res,409,{error:"任务已变化，请重新核对"});
        recordState(thread);
        writeStore(store,{type:"thread.updated",payload:{thread}});
        drainQueuedTurn(id);
        return sendJson(res,200,{thread:lookup(id)});
      }

      const stopMatch = pathname.match(/^\/api\/threads\/([^/]+)\/(goal\/)?stop$/);
      if (stopMatch && req.method === "POST") {
        const id = stopMatch[1];
        const expected = await readJsonBody(req);
        const initial = lookup(id);
        if (!initial) return sendJson(res,404,{error:"对话不存在"});
        const run = initial.liveRun;
        if (["attemptId","clientRequestId","turnId","acceptedAt"].some(k => expected?.[k] && expected[k] !== run?.[k]) ||
            (expected?.goalId && expected.goalId !== initial.goal?.id)) {
          return sendJson(res,409,{error:"当前任务已切换，未发送停止指令"});
        }
        const now = new Date().toISOString();
        if (initial.goal && (stopMatch[2] || initial.goal.status === "running")) {
          initial.goal.status = "stopped";
          initial.goal.updatedAt = now;
        }
        const sendCancel = !settled(run) && !run.stopRequestedAt && run.status !== "paused";
        if (sendCancel) {
          run.stopRequestedAt = now;
          if (run.turnId || run.hermesRunId || run.assistantRun?.turnId) run.cancelSentAt = now;
        }
        saveThread(initial);
        let accepted = false, failure, response;
        if (sendCancel) {
          if (run.hermesRunId) {
            try {
              response = await hermesCancel(run.hermesRunId,"用户手动停止");
              accepted = true;
            } catch (err) { failure = err.message; }
          } else {
            const result = await cancelTurn(run.assistantRun ? {liveRun:run.assistantRun} : initial);
            accepted = result.ok;
            failure = result.error;
          }
        }
        const thread = lookup(id);
        if (!thread) return sendJson(res,404,{error:"对话不存在"});
        const current = thread.liveRun;
        const same = current && run && current.clientRequestId === run.clientRequestId &&
          current.attemptId === run.attemptId && current.hermesRunId === run.hermesRunId &&
          (!run.turnId || current.turnId === run.turnId);
        if (same && !settled(current)) {
          if (failure) current.cancelError = failure;
          if (response?.id && response.id === current.hermesRunId && response.status) {
            if (applyRun(thread,response)) finalizeWorkflowDelivery(thread);
          }
          saveThread(thread);
          if (current.hermesRunId) watchWorkflow(id);
          else if (!jobs.has(id)) watchExistingTurn(thread);
        }
        const pending = !!run && (!same || !settled(thread.liveRun));
        const stopped = !!same && !pending && thread.liveRun.status === "interrupted";
        const modern = searchParams.get("protocol") === "2";
        return sendJson(res,pending ? (modern ? 202 : 409) : stopped || modern ? 200 : 409,
          {thread,stopped,pending,cancelAccepted:accepted,remoteCanceled:stopped,
           ...(pending ? {error:"停止尚未确认，后续消息等待中"} : {})});
      }

      const turnMatch = pathname.match(/^\/api\/threads\/([^/]+)\/turns$/);
      if (turnMatch && req.method === "POST") {
        const threadId = turnMatch[1];
        const body = await readJsonBody(req);
        const attachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 10) : [];
        const content = String(body.content || "").trim() || (attachments.length ? "请查看上传的附件" : "");
        if (!content) {
          return sendJson(res, 400, { error: "content is required" });
        }
        const store = readStore();
        const thread = store.threads.find((t) => t.id === threadId);
        if (!thread) {
          return sendJson(res, 404, { error: "Thread not found" });
        }

        const requestId=String(body.clientRequestId||crypto.randomUUID());
        if(requestId.length>128)return sendJson(res,400,{error:'请求编号无效'});
        const attachmentKey = list => JSON.stringify((list || []).map(a =>
          [a?.id, a?.name, a && extractAttachmentStoredName(a) || null, a?.size, a?.mime, a?.url]));
        function handleReplay(current) {
          if (current.deletedQueuedTurns?.some(q => q.clientRequestId === requestId)) {
            sendJson(res, 409, { error: "任务已删除，请从已删除列表恢复" });
            return true;
          }
          const prior = current.turns.find(t => t.role === "user" && t.clientRequestId === requestId);
          const existing = prior || current.queuedTurns?.find(q => q.clientRequestId === requestId);
          if (!existing) return false;
          if (!!existing.autoAssist !== (body.autoAssist === true) || existing.content !== content || existing.provider !== (body.provider || existing.provider)
              || existing.model !== (body.model || existing.model)
              || (body.effort && body.effort !== existing.effort)
              || (existing.quotedTurn?.id || "") !== String(body.quotedTurn?.id || "").trim()
              || attachmentKey(existing.attachments) !== attachmentKey(attachments)
              || (existing.serviceTier ?? null) !== (body.serviceTier ?? null)) {
            sendJson(res, 409, { error: "请求编号已用于其他内容" });
          } else {
            const receipt = prior ? { userTurn: prior } : { queued: true, queueLength: current.queuedTurns.length };
            sendJson(res, 202, { thread: current, ...receipt, accepted: true, replayed: true });
          }
          return true;
        }
        if (handleReplay(thread)) return;
        const nextProvider = body.provider || thread.activeProvider || "agy";
        if (!["agy", "claude", "codex"].includes(nextProvider)) {
          return sendJson(res, 400, { error: "未知执行器" });
        }
        let providerMeta = PROVIDERS.find((p) => p.id === nextProvider);
        if (!providerMeta?.models.length || (body.model && !providerMeta.models.includes(body.model))) {
          await loadProvidersBounded();
          providerMeta = PROVIDERS.find((p) => p.id === nextProvider);
        }
        if (!providerMeta?.models.length) {
          return sendJson(res, 409, { error: "模型目录正在恢复，消息尚未提交，请稍后再发送" });
        }
        const nextModel = body.model || providerMeta.defaultModel;
        if (!providerMeta.models.includes(nextModel)) {
          return sendJson(res, 400, { error: "所选模型已不在当前目录，请重新选择模型" });
        }
        // Re-read thread after any async provider catalog load so we never overwrite concurrent liveRun/queuedTurns updates.
        const freshThread = lookup(threadId);
        if (!freshThread) {
          return sendJson(res, 404, { error: "Thread not found" });
        }
        if (handleReplay(freshThread)) return;
        if (freshThread.compareGroupId && (!freshThread.compareCwdVerifiedAt || nextProvider !== freshThread.compareRole
            || !freshThread.nativeSessions?.[nextProvider])) {
          return sendJson(res, 409, { error: "对比目标未核实或执行器已变更，请新建对比" });
        }
        const serviceTier = body.serviceTier ?? null;
        if (!validServiceTier(providerMeta, nextModel, serviceTier)) {
          return sendJson(res, 400, { error: "当前模型不支持所选速度，请刷新模型列表" });
        }
        const effortResolved = resolveEffort(providerMeta, nextModel, body.effort, freshThread.activeEffort);
        if (effortResolved.invalid) return sendJson(res,400,{error:'请选择该模型支持的真实思考强度'});
        const nextEffort = effortResolved.effort;
        // Quotes resolve only against this thread's own history; invalid ids / oversize originals are rejected, never truncated.
        const quoteResult = resolveQuotedTurn(freshThread, body.quotedTurn);
        if (!quoteResult.ok) return sendJson(res, quoteResult.status, { error: quoteResult.error });
        const quotedTurn = quoteResult.quotedTurn;
        const {store: queueStore, thread: current} = decisionSnapshot(threadId);
        if (!current) return sendJson(res,404,{error:"会话不存在"});
        if (handleReplay(current)) return;
        const error = checkDecisions(queueStore,current,content);
        if (error) return sendJson(res,409,{error});
        current.queuedTurns ||= [];
        current.queuedTurns.push({ id:"q-"+crypto.randomUUID(),protocol:2,clientRequestId:requestId,
          ...(body.autoAssist === true ? {autoAssist:true} : {}),
          content,provider:nextProvider,model:nextModel,effort:nextEffort,serviceTier,attachments,
          ...(quotedTurn ? {quotedTurn} : {}),queuedAt:new Date().toISOString() });
        numberQueue(current);
        recordState(current);
        writeStore(queueStore,{type:"thread.updated",payload:{thread:current}});
        drainQueuedTurn(threadId);
        const saved = lookup(threadId);
        const userTurn = saved.turns.find(t => t.clientRequestId === requestId && t.role === "user");
        sendJson(res,202,{thread:saved,accepted:true,...(userTurn ? {userTurn} : {queued:true,queueLength:saved.queuedTurns.length})});
        return;

      }

      if (pathname === "/api/workflows/analyze" && req.method === "POST") {
        const body = await readJsonBody(req);
        const task = String(body.task || "").trim();
        if (!task) return sendJson(res, 400, { error: "task is required" });
        try { return sendJson(res, 200, { task, ...(await hermesPlan(task)) }); }
        catch (err) {
          if (!PROVIDERS.length) PROVIDERS = await providers();
          return sendJson(res, 200, { task, planner: "local-rules", degraded: err.message, steps: analyzeTask(task) });
        }
      }

      if (pathname === "/api/workflows" && req.method === "POST") {
        const body = await readJsonBody(req);
        const task = String(body.task || "").trim();
        if (!task) return sendJson(res, 400, { error: "task is required" });
        if (task.includes("[[decision:")) return sendJson(res,409,{error:"请在普通对话或目标模式中引用固定决定"});
        const initialStore = readStore();
        const workspaceId = body.workspaceId || initialStore.workspaces[0]?.id;
        const steps = Array.isArray(body.steps) && body.steps.length ? body.steps : undefined;
        let thread;
        try { thread = await startWorkflowThread({ task, steps, workspaceId }); }
        catch (err) { return sendJson(res, 503, { error: `Hermes 编排服务不可用：${err.message}` }); }
        return sendJson(res, 201, { workflow: thread.workflow, thread });
      }

      // Normal mode: zero-token heuristic first, Hermes planner only for tasks that look large.
      if (pathname === "/api/workflows/suggest" && req.method === "POST") {
        const body = await readJsonBody(req);
        const task = String(body.task || "").trim();
        if (!looksLikeLargeTask(task)) return sendJson(res, 200, { suggest: false, reason: "small" });
        // A normal chat must not send a draft to a separate planning service.
        if (body.localOnly === true) return sendJson(res, 200, {suggest:true,reason:"local-rules"});
        try {
          const plan = await Promise.race([
            hermesPlan(task),
            new Promise((_, rej) => setTimeout(() => rej(new Error("plan timeout")), 12000)),
          ]);
          const suggest = planWorthSuggesting(plan.steps);
          return sendJson(res, 200, { suggest, reason: suggest ? "multi-step" : "single-step", planner: plan.planner, steps: plan.steps });
        } catch (err) {
          return sendJson(res, 200, { suggest: false, reason: "planner-unavailable", degraded: err.message });
        }
      }

      // Hand the current normal-mode conversation over to a Hermes workflow (new workflow thread).
      const toWorkflowMatch = pathname.match(/^\/api\/threads\/([^/]+)\/to-workflow$/);
      if (toWorkflowMatch && req.method === "POST") {
        const body = await readJsonBody(req);
        const source = readStore().threads.find((t) => t.id === toWorkflowMatch[1]);
        if (!source) return sendJson(res, 404, { error: "Thread not found" });
        if (source.workflow) return sendJson(res, 400, { error: "该对话已经是工作流" });
        if (source.liveRun && !terminal(source.liveRun.status)) return sendJson(res, 409, { error: "当前模型还在执行，请先停止再转交" });
        const note = String(body.note || "").trim().slice(0, 4000);
        if (!note && !(source.turns || []).some((t) => t.role === "user")) return sendJson(res, 400, { error: "对话为空，没有可转交的内容" });
        const task = buildWorkflowHandoffTask(source, note);
        let thread;
        try {
          thread = await startWorkflowThread({
            task, workspaceId: source.workspaceId, sourceThreadId: source.id,
            title: `\u{1F504} ↪ ${String(note || source.title || "").slice(0, 26)}`,
          });
        } catch (err) { return sendJson(res, 503, { error: `Hermes 编排服务不可用：${err.message}` }); }
        const latest = readStore().threads.find((t) => t.id === source.id);
        if (latest) {
          latest.turns.push({
            id: `turn-${crypto.randomBytes(4).toString("hex")}`, role: "system", provider: "hermes",
            content: `🔄 已转交给 Hermes 工作流继续执行${note ? `（补充说明：${note.slice(0, 200)}）` : ""}，见对话「${thread.title}」。`,
            handoffWorkflowThreadId: thread.id, createdAt: new Date().toISOString(),
          });
          latest.updatedAt = new Date().toISOString();
          saveThread(latest);
        }
        return sendJson(res, 201, { thread, sourceThread: latest || source });
      }

      if (pathname === "/api/system-hud" && req.method === "GET") {
        const now = Date.now();
        if (systemHudCache.data && now < systemHudCache.exp) {
          return sendJson(res, 200, systemHudCache.data);
        }
        try {
          const doc = await hermesDoctor();
          const hm = doc.hostMemory || {};
          const tk = heartbeat(doc);
          const th = tk?.host || {};
          const vs = doc.verifyStatus || {};
          const ev = doc.evidenceShadow7d || {};
          const payload = {
            ok: true,
            updatedAt: new Date().toISOString(),
            webuiVersion: BUILD_INFO.version,
            hermes: {
              version: doc.version || "?",
              liveRuns: Number(doc.liveRuns || 0),
              llmAvailable: Boolean(doc.llmAvailable),
              guardrailsActive: Number(doc.guardrails?.active || 0),
              evidenceDecided: Number(ev.decided || 0),
              evidenceTotal: Number(ev.total || 0),
              evidenceAgreementPct: ev.agreementRate != null ? Math.round(ev.agreementRate * 100) : null,
            },
            host: {
              memAvailMb: hm.memAvailableMb ?? null,
              memTotalMb: hm.memTotalMb ?? null,
              swapUsedMb: hm.swapUsedMb ?? null,
              load1m: hm.load1m ?? null,
            },
            remote: tk ? {
              ok: Boolean(tk.ok),
              memAvailMb: th.mem_avail_mb ?? null,
              memTotalMb: th.mem_total_mb ?? null,
              diskPct: tk.disk_pct ?? null,
              activeJobs: Number(th.active_claude_jobs || 0),
            } : null,
            feishu: {
              wsReady: doc.feishuHeartbeat?.wsReady ?? null,
              stale: doc.feishuHeartbeat?.stale ?? null,
            },
            memory: {
              ok: Boolean(doc.memoryStack?.ok),
              dbKb: doc.memoryStack?.dbBytes != null ? Math.round(doc.memoryStack.dbBytes / 1024) : null,
              walKb: doc.memoryStack?.walBytes != null ? Math.round(doc.memoryStack.walBytes / 1024) : null,
            },
            verify: vs.present ? {
              ok: Boolean(vs.ok),
              passedSuites: Number(vs.passedSuites || 0),
              totalSuites: Number(vs.totalSuites || 0),
              durationSec: vs.durationSec ?? null,
              driftCount: Array.isArray(vs.driftWarnings) ? vs.driftWarnings.length : 0,
            } : null,
          };
          systemHudCache = { data: payload, exp: now + 10_000 };
          return sendJson(res, 200, payload);
        } catch (err) {
          return sendJson(res, 200, { ok: false, webuiVersion: BUILD_INFO.version, degraded: err.message });
        }
      }

      if (pathname === "/api/hermes/runs" && req.method === "GET") {
        const limit = Math.max(1, Math.min(50, Number(searchParams.get("limit")) || 20));
        try { return sendJson(res, 200, await hermesRuns(limit)); }
        catch (err) { return sendJson(res, 502, { error: err.message }); }
      }
      if (pathname === "/api/hermes/sync" && req.method === "POST") {
        const body = await readJsonBody(req);
        const store = readStore();
        const defaultProviderMeta = PROVIDERS.find((p) => p.id === "claude") || PROVIDERS[0];
        const result = upsertHermesSyncThread(store, body, {
          defaultProvider: defaultProviderMeta?.id || "claude",
          defaultModel: defaultProviderMeta?.defaultModel || "claude-sonnet-4-6",
        });
        if (result.error) {
          return sendJson(res, result.statusCode || 400, { error: result.error });
        }
        const { created, thread, appendedCount, updatedCount, conversationKey } = result;
        writeStore(store, {
          type: created ? "threads.changed" : "thread.updated",
          payload: { threadId: thread.id, thread },
        });
        if (!created && (appendedCount > 0 || updatedCount > 0)) {
          broadcastEvent("threads.changed", { threadId: thread.id });
        }
        return sendJson(res, created ? 201 : 200, {
          ok: true,
          created,
          threadId: thread.id,
          conversationKey,
          appendedCount,
          updatedCount,
          thread: summarizeThread(thread),
        });
      }

      serveStatic(res, pathname, searchParams, req);
    } catch (err) {
      sendJson(res, err?.statusCode === 409 ? 409 : 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}

let pollingAsyncFollowups = false, followupCursor = 0;
async function pollAsyncFollowups() {
  if (pollingAsyncFollowups) return;
  pollingAsyncFollowups = true;
  try {
    const now = Date.now();
    const pool = readFollowupThreads?.(now) ?? readStore().threads ?? [];
    for (const cand of pool) {
      if (jobs.has(cand.id) || ["starting","running"].includes(cand.liveRun?.status)) continue;
      for (const { provider, threadId, parentId, until } of replyGroups(cand)) {
        if (now > until) continue;
        const result = await rpc("agent/thread/read", {
          executor: provider === "agy" ? "antigravity" : provider, threadId, includeTurns: true,
        }, 5000).catch(() => null);
        if (!result?.thread || jobs.has(cand.id)) continue;
        const store = readStore();
        const thread = store.threads.find(t => t.id === cand.id);
        if (["starting","running"].includes(thread?.liveRun?.status) ||
            !reconcileReplies(thread, result.thread, parentId)) continue;
        thread.updatedAt = new Date().toISOString();
        writeStore(store, { type: "thread.updated", payload: { thread } });
      }
    }
    const candidates = pool
      .filter((t) => {
        if (!t?.nativeSessions?.agy || t.archived) return false;
        if (jobs.has(t.id)) return false;
        if (t.liveRun && ["starting", "running"].includes(t.liveRun.status)) return false;
        const updatedMs = Date.parse(t.updatedAt || t.liveRun?.completedAt || "");
        return (t.liveRun?.provider==='agy' && waiting(t)) || (Number.isFinite(updatedMs) && (now - updatedMs) <= 15 * 60 * 1000);
      })
      .sort((a,b) => a.id.localeCompare(b.id));
    // Keep the same RPC budget, rotating so a busy inbox cannot starve older jobs.
    const batch = [];
    for (let i=0; i<Math.min(3,candidates.length); i++) batch.push(candidates[(followupCursor+i)%candidates.length]);
    followupCursor = candidates.length ? (followupCursor+batch.length)%candidates.length : 0;
    for (const cand of batch) {
      const copy = structuredClone(cand);
      let added = [];
      try {
        added = await syncAsyncFollowups(copy);
      } catch {
        continue;
      }
      if (!added.length) continue;
      const latestStore = readStore();
      const idx = latestStore.threads.findIndex((t) => t.id === cand.id);
      if (idx < 0) continue;
      const target = latestStore.threads[idx];
      // A response belongs only to the session that was queried before the await.
      if (target.archived || target.nativeSessions?.agy !== cand.nativeSessions.agy ||
          target.liveRun?.attemptId !== cand.liveRun?.attemptId || target.liveRun?.turnId !== cand.liveRun?.turnId ||
          jobs.has(target.id) || ["starting","running"].includes(target.liveRun?.status)) continue;
      let changed = false;
      for (const entry of added) {
        if (!(target.turns || []).some((t) => t.id === entry.id)) {
          target.turns.push(entry);
          changed = true;
        }
      }
      if (changed) {
        target.updatedAt = new Date().toISOString();
        writeStore(latestStore, { type: "thread.updated", payload: { thread: target } });
        const last = added[added.length - 1];
        // Async follow-up text is a plain reply: never re-announce an older delivery/goal verdict; dedupe per follow-up.
        void notifyFeishuTaskEvent(target, "single", last.content, `async-${last.id}`);
      }
    }
  } finally {
    pollingAsyncFollowups = false;
  }
}

if (import.meta.main ?? (process.argv[1] === fileURLToPath(import.meta.url))) {
  if (HOST !== "127.0.0.1") throw Error("Local mode requires HOST=127.0.0.1");
  startServer(localAccess(process.env.ZHIMENGYUAN_PASSWORD));
}

export function startServer(guard, monitor) {
  fs.mkdirSync(DEFAULT_WORKSPACE_PATH, {recursive: true});
  const server = createServer({guard});
  const checkToday = () => {
    try { today.tick(); } catch(e) { console.warn("[workday] readback failed",e.code || e.name); }
  };
  setInterval(checkToday,60000).unref();
  garden.recoverOnBoot(); // consultations in flight at the last exit → "unknown", read-only, never re-sent
  resumeWorkflows();
  for (const thread of readStore().threads) silenceReports.observe(thread);
  monitor?.(silenceReports.signal);
  syncFeishuWorkflows().catch(() => {});
  let hermesSseConnected = false;
  const hermesSseAbort = new AbortController();
  const syncingWorkflowRuns = new Set();
  subscribeHermesEvents((ev) => {
    if (ev?.source === "feishu") {
      syncFeishuWorkflows({ scheduled: true }).catch(() => {});
      return;
    }
    const runId = typeof ev?.runId === "string" ? ev.runId : "";
    if (!runId || syncingWorkflowRuns.has(runId)) return;
    const target = readStore().threads.find((t) => t.workflow?.runId === runId && !["completed", "failed", "cancelled"].includes(t.workflow?.status));
    if (!target) return;
    const targetId = target.id;
    syncingWorkflowRuns.add(runId);
    hermesRun(runId)
      .then((run) => {
        if (!run) return;
        // Re-read after the await: apply only to the same thread still owning this run (no stale copy, no resurrection).
        const latest = readStore().threads.find((t) => t.id === targetId && t.workflow?.runId === runId);
        if (!latest || latest.liveRun?.attemptId || latest.liveRun?.status === "paused" || run.id !== runId) return;
        const done = applyRun(latest, run);
        if (done) finalizeWorkflowDelivery(latest);
        saveThread(latest);
        // The watcher owns the single terminal notification/drain (deduped per run); start it if not already watching.
        if (done) watchWorkflow(targetId);
      })
      .catch(() => {})
      .finally(() => { syncingWorkflowRuns.delete(runId); });
  }, {
    signal: hermesSseAbort.signal,
    onStatusChange: (ok) => { hermesSseConnected = ok; },
  });
  let syncTick = 0;
  setInterval(() => {
    // When SSE push is connected, only run safety sync every 48s instead of every 8s.
    if (hermesSseConnected && (++syncTick % 6) !== 0) return;
    syncFeishuWorkflows({ scheduled: true }).catch(() => {});
  }, 8000);
  setInterval(() => { pollAsyncFollowups().catch(() => {}); }, 10000);
  const shutdown = async () => {
    hermesSseAbort.abort();
    server.close();
    server.closeAllConnections();
    const forceExit = setTimeout(() => process.exit(1), 3000);
    await closeAllTerminalSessions();
    clearTimeout(forceExit);
    process.exit(0);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  server.listen(PORT, HOST, () => {
    console.log(`[zhimengyuan] listening on http://${HOST}:${PORT}`);
  });
}
