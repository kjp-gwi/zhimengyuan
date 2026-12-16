export function renderEmergencyRollbackPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>zhimengyuan WebUI 应急回退</title>
  <style>
    :root{color-scheme:dark light;--bg:#191918;--card:#242421;--border:rgba(255,248,235,.14);--text:#eceae4;--muted:#9c978c;--accent:#d97757}
    @media(prefers-color-scheme:light){:root{--bg:#faf9f5;--card:#fff;--border:rgba(31,30,28,.12);--text:#1f1e1c;--muted:#6b665c;--accent:#c4623f}}
    *{box-sizing:border-box}body{margin:0;padding:24px 16px;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
    .wrap{max-width:560px;margin:0 auto}.head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px}
    h1{margin:0;font-size:18px}.sub{margin:0 0 16px;color:var(--muted);font-size:13px}
    .row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px;margin-bottom:8px;border-radius:10px;background:var(--card);border:1px solid var(--border)}
    .ver{font-weight:600;font-size:14px}.meta{color:var(--muted);font-size:12px;font-family:ui-monospace,monospace}
    button,a.btn{border:1px solid var(--border);background:transparent;color:var(--text);padding:6px 12px;border-radius:8px;font-size:12.5px;font-weight:600;cursor:pointer;text-decoration:none}
    button.primary{border-color:var(--accent);color:var(--accent)}button:disabled{opacity:.5;cursor:not-allowed}
    .pill{font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(217,119,87,.16);color:var(--accent);font-weight:600}
    #msg{margin:0 0 12px;font-size:13px;color:var(--accent)}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="head"><h1>应急版本回退</h1><a class="btn" href="/zhimengyuan/">返回主界面</a></div>
    <p class="sub">独立应急页（不依赖主界面 JS/CSS）。即使主界面白屏，也可在此一键回退至任意历史不可变版本。</p>
    <p id="msg"></p>
    <div id="list">正在读取版本列表…</div>
  </div>
  <script>
    const msg = document.getElementById("msg");
    const list = document.getElementById("list");
    async function load() {
      try {
        const res = await fetch("/zhimengyuan/api/releases", { cache: "no-store" });
        const data = await res.json();
        list.innerHTML = "";
        for (const r of (data.releases || [])) {
          const row = document.createElement("div");
          row.className = "row";
          row.innerHTML = '<div><div class="ver"></div><div class="meta"></div></div>';
          row.querySelector(".ver").textContent = r.version || r.id;
          row.querySelector(".meta").textContent = [r.releasedAt, r.gitSha].filter(Boolean).join(" · ") || r.id;
          if (r.isCurrent) {
            const p = document.createElement("span"); p.className = "pill"; p.textContent = "当前运行"; row.appendChild(p);
          } else {
            const b = document.createElement("button"); b.className = "primary"; b.textContent = "回退到此版本";
            b.onclick = () => rollback(r, b);
            row.appendChild(b);
          }
          list.appendChild(row);
        }
      } catch (e) { list.textContent = "加载失败: " + e.message; }
    }
    async function rollback(r, btn) {
      if (!confirm("确定回退到 " + (r.version || r.id) + " 吗？")) return;
      document.querySelectorAll("button").forEach(b => b.disabled = true);
      btn.textContent = "回退中…";
      msg.textContent = "正在切换至 " + (r.version || r.id) + " 并重启服务，请稍候…";
      try {
        const res = await fetch("/zhimengyuan/api/releases/rollback", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ releaseId: r.id })
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || ("HTTP " + res.status));
        setTimeout(() => { location.href = "/zhimengyuan/"; }, 3500);
      } catch (e) {
        msg.textContent = "回退失败: " + e.message;
        document.querySelectorAll("button").forEach(b => b.disabled = false);
        btn.textContent = "回退到此版本";
      }
    }
    load();
  </script>
</body>
</html>`;
}
