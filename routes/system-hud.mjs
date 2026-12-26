// /api/system-hud 状态路由（从 server.mjs 抽离，自带 10s 内存缓存）。
export function createSystemHudRouter({ sendJson, hermesDoctor, heartbeat, BUILD_INFO }) {
  let cache = { data: null, exp: 0 };
  const reply = (res, status, body) => { sendJson(res, status, body); return true; };
  return async function handleSystemHudRoute(req, res, pathname) {
    if (pathname !== "/api/system-hud" || req.method !== "GET") return false;
    const now = Date.now();
    if (cache.data && now < cache.exp) return reply(res, 200, cache.data);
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
      cache = { data: payload, exp: now + 10_000 };
      return reply(res, 200, payload);
    } catch (err) {
      return reply(res, 200, { ok: false, webuiVersion: BUILD_INFO.version, degraded: err.message });
    }
  };
}
