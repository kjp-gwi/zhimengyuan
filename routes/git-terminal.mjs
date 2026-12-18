import fs from "node:fs";

export function createGitTerminalRouter({
  resolveGitCwd,
  getGitStatus,
  getGitDiff,
  commitGitChanges,
  listWorktrees,
  createWorktree,
  removeWorktree,
  worktreesRoot,
  resolveUploadFilePath,
  isOfficeFile,
  parseOfficeFile,
  isTerminalAuthorized,
  createTerminalSession,
  getTerminalSession,
  listTerminalSessions,
  writeTerminalInput,
  closeTerminalSession,
  defaultWorkspacePath,
  safeDecodeURIComponent,
  sendJson,
  readJsonBody,
}) {
  return async function handleGitTerminalRoute(req, res, pathname, searchParams) {
    if (pathname === "/api/git/status" && req.method === "GET") {
      try {
        const cwd = resolveGitCwd(searchParams.get("cwd"));
        sendJson(res, 200, await getGitStatus(cwd, { countOnly: searchParams.get("view") === "count" }));
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (pathname === "/api/git/diff" && req.method === "GET") {
      try {
        const cwd = resolveGitCwd(searchParams.get("cwd"));
        const rawFilePath = searchParams.get("filePath") || "";
        sendJson(
          res,
          200,
          await getGitDiff(cwd, {
            scope: searchParams.get("scope") || "unstaged",
            baseRef: searchParams.get("baseRef") || "",
            sha: searchParams.get("sha") || "",
            filePath: rawFilePath,
          }),
        );
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (pathname === "/api/git/commit" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const cwd = resolveGitCwd(body.cwd);
        sendJson(res, 200, await commitGitChanges(cwd, { message: body.message, files: body.files }));
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (pathname === "/api/worktrees" && req.method === "GET") {
      try {
        const cwd = resolveGitCwd(searchParams.get("cwd"));
        sendJson(res, 200, { worktreesRoot, worktrees: await listWorktrees(cwd) });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (pathname === "/api/worktrees" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const cwd = resolveGitCwd(body.cwd);
        const created = await createWorktree(cwd, { branch: body.branch, worktreesRoot });
        sendJson(res, 201, created);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (pathname === "/api/worktrees" && req.method === "DELETE") {
      const body = await readJsonBody(req);
      try {
        const cwd = resolveGitCwd(body.cwd);
        sendJson(
          res,
          200,
          await removeWorktree(cwd, {
            worktreePath: body.worktreePath,
            worktreesRoot,
            force: Boolean(body.force),
          }),
        );
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (pathname === "/api/office/parse" && req.method === "POST") {
      const body = await readJsonBody(req);
      const storedName = String(body.storedName || "").trim();
      const originalName = String(body.originalName || storedName).trim();
      const fullPath = resolveUploadFilePath(storedName);
      if (!fullPath || !fs.existsSync(fullPath)) {
        sendJson(res, 404, { error: "Uploaded file not found" });
        return true;
      }
      if (!isOfficeFile(originalName)) {
        sendJson(res, 400, { error: "Only .docx, .xlsx, .pptx files are supported" });
        return true;
      }
      try {
        sendJson(res, 200, parseOfficeFile(fullPath, originalName));
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if ((pathname === "/api/terminal" || pathname.startsWith("/api/terminal/")) && !isTerminalAuthorized(req)) {
      sendJson(res, 401, { error: "Terminal authorization required" });
      return true;
    }
    if (pathname === "/api/terminal" && req.method === "GET") {
      sendJson(res, 200, { sessions: typeof listTerminalSessions === "function" ? listTerminalSessions() : [] });
      return true;
    }
    if (pathname === "/api/terminal" && req.method === "POST") {
      const body = await readJsonBody(req);
      const session = createTerminalSession({
        cwd: body.cwd || defaultWorkspacePath,
        cols: body.cols,
        rows: body.rows,
      });
      sendJson(res, 201, session);
      return true;
    }

    const termStreamMatch = pathname.match(/^\/api\/terminal\/([^/]+)\/stream$/);
    if (termStreamMatch && req.method === "GET") {
      const session = getTerminalSession(safeDecodeURIComponent(termStreamMatch[1]));
      if (!session) {
        sendJson(res, 404, { error: "Terminal session not found" });
        return true;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      });
      if (session.buffer) {
        res.write(`event: data\ndata: ${JSON.stringify({ data: session.buffer })}\n\n`);
      }
      if (session.exited) {
        res.write(`event: exit\ndata: ${JSON.stringify({ code: session.exitCode })}\n\n`);
        res.end();
        return true;
      }
      session.clients.add(res);
      const cleanup = () => session.clients.delete(res);
      req.on("close", cleanup);
      res.on("close", cleanup);
      return true;
    }

    const termInputMatch = pathname.match(/^\/api\/terminal\/([^/]+)\/input$/);
    if (termInputMatch && req.method === "POST") {
      const body = await readJsonBody(req);
      const ok = writeTerminalInput(safeDecodeURIComponent(termInputMatch[1]), body.data);
      if (!ok) {
        sendJson(res, 404, { error: "Terminal session not active" });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    const termDeleteMatch = pathname.match(/^\/api\/terminal\/([^/]+)$/);
    if (termDeleteMatch && req.method === "DELETE") {
      const ok = closeTerminalSession(safeDecodeURIComponent(termDeleteMatch[1]));
      sendJson(res, ok ? 200 : 404, { ok });
      return true;
    }

    return false;
  };
}
