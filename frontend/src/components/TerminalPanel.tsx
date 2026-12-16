import React, { useCallback, useEffect, useRef, useState } from "react";
import { Play, Square, Send, RotateCcw } from "lucide-react";
import { useStudioStore } from "../stores/studioStore";

function stripAnsi(raw: string): string {
  // Keep readable text while stripping ANSI CSI/OSC control sequences
  return raw
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "");
}

const STORAGE_KEY_PREFIX = "zmy-terminal-session:";

function storageKeyFor(cwd: string) {
  return `${STORAGE_KEY_PREFIX}${cwd || "default"}`;
}

export const TerminalPanel: React.FC = () => {
  const { activeCwd } = useStudioStore();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [connStatus, setConnStatus] = useState<"idle" | "connected" | "reconnecting" | "exited">("idle");
  const [output, setOutput] = useState("");
  const [cmd, setCmd] = useState("");
  const [error, setError] = useState("");
  const esRef = useRef<EventSource | null>(null);
  const outRef = useRef<HTMLPreElement | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const sessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    if (outRef.current) {
      outRef.current.scrollTop = outRef.current.scrollHeight;
    }
  }, [output]);

  const clearReconnect = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const attachStream = useCallback((id: string, { isRestore = false }: { isRestore?: boolean } = {}) => {
    clearReconnect();
    esRef.current?.close();
    setSessionId(id);
    setConnStatus("connected");
    if (isRestore) {
      setOutput(`[已恢复终端会话 ${id} · 同步历史输出缓冲…]\n`);
    }
    const es = new EventSource(`/zhimengyuan/api/terminal/${encodeURIComponent(id)}/stream`);
    let receivedFirst = false;
    es.addEventListener("data", (e) => {
      try {
        const payload = JSON.parse((e as MessageEvent).data);
        const clean = stripAnsi(payload.data || "");
        reconnectAttemptsRef.current = 0;
        setConnStatus("connected");
        setOutput((prev) => {
          if (isRestore && !receivedFirst) {
            receivedFirst = true;
            return clean.slice(-80_000);
          }
          receivedFirst = true;
          return (prev + clean).slice(-80_000);
        });
      } catch {}
    });
    es.addEventListener("exit", () => {
      setOutput((prev) => prev + "\n[终端会话已退出]\n");
      es.close();
      setConnStatus("exited");
      setSessionId(null);
      try { localStorage.removeItem(storageKeyFor(activeCwd)); } catch {}
    });
    es.onerror = () => {
      if (sessionIdRef.current !== id) return;
      es.close();
      reconnectAttemptsRef.current += 1;
      if (reconnectAttemptsRef.current > 5) {
        setConnStatus("exited");
        setSessionId(null);
        setError("终端连接中断（原会话可能已随服务重启结束），请点击「启动终端」重新打开。");
        try { localStorage.removeItem(storageKeyFor(activeCwd)); } catch {}
        return;
      }
      setConnStatus("reconnecting");
      const delay = Math.min(10_000, 1500 * reconnectAttemptsRef.current);
      reconnectTimerRef.current = window.setTimeout(async () => {
        if (sessionIdRef.current !== id) return;
        try {
          const check = await fetch("/zhimengyuan/api/terminal");
          if (check.ok) {
            const payload = await check.json();
            const list: Array<{ id: string; exited: boolean }> = Array.isArray(payload.sessions) ? payload.sessions : [];
            if (!list.some((s) => s.id === id && !s.exited)) {
              setConnStatus("exited");
              setSessionId(null);
              setError("原终端会话已结束，请重新启动。");
              try { localStorage.removeItem(storageKeyFor(activeCwd)); } catch {}
              return;
            }
          }
        } catch {}
        if (sessionIdRef.current === id) {
          attachStream(id, { isRestore: true });
        }
      }, delay);
    };
    esRef.current = es;
  }, [activeCwd, clearReconnect]);

  // Auto-restore existing terminal session for this cwd on mount / cwd change
  useEffect(() => {
    let cancelled = false;
    const tryRestore = async () => {
      try {
        const res = await fetch("/zhimengyuan/api/terminal");
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const sessions: Array<{ id: string; cwd: string; exited: boolean }> = Array.isArray(data.sessions) ? data.sessions : [];
        let savedId = "";
        try { savedId = localStorage.getItem(storageKeyFor(activeCwd)) || ""; } catch {}
        const match =
          (savedId && sessions.find((s) => s.id === savedId && !s.exited)) ||
          sessions.find((s) => !s.exited && (!activeCwd || s.cwd === activeCwd));
        if (match && !cancelled) {
          try { localStorage.setItem(storageKeyFor(activeCwd), match.id); } catch {}
          attachStream(match.id, { isRestore: true });
        }
      } catch {}
    };
    void tryRestore();
    return () => {
      cancelled = true;
      clearReconnect();
      esRef.current?.close();
    };
  }, [activeCwd, attachStream, clearReconnect]);

  const startSession = async () => {
    setError("");
    clearReconnect();
    esRef.current?.close();
    try {
      const res = await fetch("/zhimengyuan/api/terminal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: activeCwd || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      try { localStorage.setItem(storageKeyFor(activeCwd), data.id); } catch {}
      setOutput(`[Ghostty-style PTY 已启动 · ${data.cwd}]\n`);
      attachStream(data.id, { isRestore: false });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const stopSession = async () => {
    if (!sessionId) return;
    clearReconnect();
    esRef.current?.close();
    const id = sessionId;
    setSessionId(null);
    setConnStatus("idle");
    try { localStorage.removeItem(storageKeyFor(activeCwd)); } catch {}
    await fetch(`/zhimengyuan/api/terminal/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
  };

  const sendInput = async (text: string) => {
    if (!sessionId) return;
    await fetch(`/zhimengyuan/api/terminal/${encodeURIComponent(sessionId)}/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: text }),
    });
  };

  const handleSubmit = async () => {
    if (!sessionId) return;
    const line = cmd;
    setCmd("");
    await sendInput(line + "\n");
  };

  const statusText =
    connStatus === "connected" ? "已连接 · 断线自动恢复" :
    connStatus === "reconnecting" ? "重连中…" :
    connStatus === "exited" ? "已退出" : "未启动";

  return (
    <div className="zmy-pane">
      <div className="zmy-toolbar">
        <span className="zmy-badge">Ghostty PTY</span>
        <span className={`zmy-term-status is-${connStatus}`}>{statusText}</span>
        <div className="zmy-spacer" />
        {sessionId && (
          <button
            type="button"
            className="zmy-icon-btn"
            title="重新同步缓冲"
            onClick={() => attachStream(sessionId, { isRestore: true })}
          >
            <RotateCcw size={14} />
          </button>
        )}
        {!sessionId ? (
          <button type="button" className="zmy-primary-btn" onClick={() => void startSession()}>
            <Play size={14} />
            <span>启动终端</span>
          </button>
        ) : (
          <button type="button" className="zmy-icon-btn danger" title="关闭终端" onClick={() => void stopSession()}>
            <Square size={14} />
          </button>
        )}
      </div>
      {error && <div className="zmy-error">{error}</div>}
      <pre ref={outRef} className="zmy-terminal-screen">
        {output || <span data-i18n="点击「启动终端」在当前工作区/Worktree 中打开交互式 PTY（刷新页面会自动恢复未关闭的会话）。" />}
      </pre>
      <div className="zmy-commit-bar">
        <input
          className="zmy-input zmy-mono"
          disabled={!sessionId}
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          placeholder={sessionId ? "输入命令并回车 (e.g. git status)..." : "请先启动终端"}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleSubmit();
            if (e.key === "c" && e.ctrlKey && sessionId) {
              e.preventDefault();
              void sendInput("\x03");
            }
          }}
        />
        <button type="button" className="zmy-primary-btn" title="发送命令" disabled={!sessionId} onClick={() => void handleSubmit()}>
          <Send size={14} />
        </button>
      </div>
    </div>
  );
};
