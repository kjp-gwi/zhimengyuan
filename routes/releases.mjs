import path from "node:path";

export function createReleasesRouter({
  dataDir,
  buildInfo,
  readStore,
  readJsonBody,
  sendJson,
  listReleases,
  requestRollback,
}) {
  return async function handleReleasesRoute(req, res, pathname, searchParams) {
    if (pathname === "/api/releases" && req.method === "GET") {
      const store = readStore();
      const busyCount = store.threads.filter((t) => t.liveRun?.status === "running" || t.liveRun?.status === "starting").length;
      sendJson(res, 200, listReleases({
        releaseRoot: process.env.RELEASE_ROOT || path.join(dataDir, "releases"),
        currentLink: process.env.CURRENT_LINK || path.join(dataDir, "current"),
        currentVersion: buildInfo.version,
        busyCount,
      }));
      return true;
    }

    if (pathname === "/api/releases/rollback" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = requestRollback({
        releaseId: body?.releaseId,
        releaseRoot: process.env.RELEASE_ROOT || path.join(dataDir, "releases"),
        currentLink: process.env.CURRENT_LINK || path.join(dataDir, "current"),
        dataDir,
        requestDir: process.env.ROLLBACK_REQUEST_DIR || dataDir,
      });
      sendJson(res, result.status, result.body);
      return true;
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
      sendJson(res, 200, { busy: busyThreads.length, threads: busyThreads });
      return true;
    }

    return false;
  };
}
