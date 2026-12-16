import crypto from "node:crypto";
import { spawn } from "node:child_process";

const sessions = new Map();
const MAX_BUFFER_CHARS = 120_000;
const MAX_SESSIONS = 20;

export function createTerminalSession({ cwd, cols = 100, rows = 28 } = {}) {
  if (sessions.size >= MAX_SESSIONS) throw new Error(`终端会话数已达上限（${MAX_SESSIONS}），请先关闭旧会话`);

  const id = `term-${crypto.randomBytes(4).toString("hex")}`;
  // Use python3 pty wrapper when available for true interactive PTY without native node-pty build
  const shell = process.env.SHELL || "/bin/bash";
  const dimension = (value, fallback, max) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(1, Math.min(max, Math.trunc(number))) : fallback;
  };
  const safeCols = dimension(cols, 100, 500);
  const safeRows = dimension(rows, 28, 200);
  const child = spawn(
    "python3",
    [
      "-u",
      "-c",
      `import os, pty, select, signal, termios, fcntl, struct
pid, fd = pty.fork()
if pid == 0:
    os.execvpe(${JSON.stringify(shell)}, [${JSON.stringify(shell)}, "-i"], dict(os.environ, TERM="xterm-256color"))
else:
    def terminate(_signum, _frame):
        raise SystemExit
    signal.signal(signal.SIGTERM, terminate)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ${safeRows}, ${safeCols}, 0, 0))
        while True:
            ready, _, _ = select.select([fd, 0], [], [])
            if fd in ready:
                data = os.read(fd, 4096)
                if not data: break
                os.write(1, data)
            if 0 in ready:
                data = os.read(0, 4096)
                if not data: break
                os.write(fd, data)
    except OSError:
        pass
    finally:
        os.close(fd)
        try:
            os.killpg(pid, signal.SIGHUP)
        except ProcessLookupError:
            pass
`,
    ],
    {
      cwd: cwd || process.cwd(),
      env: { ...process.env, TERM: "xterm-256color" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  const nowIso = new Date().toISOString();
  const session = {
    id,
    cwd: cwd || process.cwd(),
    createdAt: nowIso,
    lastActiveAt: nowIso,
    child,
    buffer: "",
    clients: new Set(),
    exited: false,
    exitCode: null,
  };

  const pushChunk = (chunk) => {
    const text = chunk.toString("utf8");
    session.lastActiveAt = new Date().toISOString();
    session.buffer = (session.buffer + text).slice(-MAX_BUFFER_CHARS);
    const frame = `event: data\ndata: ${JSON.stringify({ data: text })}\n\n`;
    for (const res of session.clients) {
      try {
        res.write(frame);
      } catch {
        session.clients.delete(res);
      }
    }
  };

  child.stdout.on("data", pushChunk);
  child.stderr.on("data", pushChunk);
  child.on("error", error => pushChunk(error.message));
  child.stdin.on("error", () => {});
  child.on("close", (code) => {
    session.exited = true;
    session.exitCode = code;
    session.lastActiveAt = new Date().toISOString();
    const frame = `event: exit\ndata: ${JSON.stringify({ code })}\n\n`;
    for (const res of session.clients) {
      try {
        res.write(frame);
        res.end();
      } catch {}
    }
    session.clients.clear();
    if (session.closing) sessions.delete(id);
    else setTimeout(() => sessions.delete(id), 300_000).unref?.();
  });

  sessions.set(id, session);
  return { id, cwd: session.cwd, createdAt: session.createdAt, lastActiveAt: session.lastActiveAt };
}

export function listTerminalSessions() {
  const list = [];
  for (const session of sessions.values()) {
    if (session.closing) continue;
    list.push({
      id: session.id,
      cwd: session.cwd,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      exited: session.exited,
      exitCode: session.exitCode,
      bufferLength: session.buffer.length,
    });
  }
  return list.sort((a, b) => String(b.lastActiveAt).localeCompare(String(a.lastActiveAt)));
}

export function getTerminalSession(id) {
  const session = sessions.get(id);
  return session?.closing ? null : session || null;
}

export function writeTerminalInput(id, data) {
  const session = getTerminalSession(id);
  if (!session || session.exited) return false;
  session.child.stdin.write(String(data ?? ""));
  return true;
}

export function closeTerminalSession(id) {
  const session = sessions.get(id);
  if (!session || session.closing) return false;
  session.closing = true;
  session.child.stdin.end();
  if (session.exited) sessions.delete(id);
  return true;
}

export async function closeAllTerminalSessions() {
  const exits = [];
  for (const [id, session] of sessions) {
    if (!session.exited) exits.push(new Promise(resolve => session.child.once("close", resolve)));
    closeTerminalSession(id);
  }
  await Promise.all(exits);
}
