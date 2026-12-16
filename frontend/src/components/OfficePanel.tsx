import React, { useState } from "react";
import { FileSpreadsheet, Upload, Copy } from "lucide-react";

interface ParsedOffice {
  kind: string;
  text: string;
  sections: Array<{ title: string; text: string }>;
}

export const OfficePanel: React.FC = () => {
  const [parsed, setParsed] = useState<ParsedOffice | null>(null);
  const [fileName, setFileName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleFile = async (file: File) => {
    setLoading(true);
    setError("");
    setFileName(file.name);
    try {
      const upRes = await fetch("/zhimengyuan/api/uploads", {
        method: "POST",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
        },
        body: file,
      });
      const uploaded = await upRes.json();
      if (!upRes.ok) throw new Error(uploaded.error || `Upload HTTP ${upRes.status}`);

      const parseRes = await fetch("/zhimengyuan/api/office/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storedName: uploaded.storedName, originalName: file.name }),
      });
      const data = await parseRes.json();
      if (!parseRes.ok) throw new Error(data.error || `Parse HTTP ${parseRes.status}`);
      setParsed(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const insertToComposer = () => {
    if (!parsed?.text) return;
    const el = document.getElementById("composer-input") as HTMLTextAreaElement | null;
    if (!el) return;
    const snippet = `\n\n[Office 文档解析: ${fileName}]\n${parsed.text.slice(0, 12000)}`;
    el.value = (el.value || "") + snippet;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.focus();
  };

  return (
    <div className="zmy-pane">
      <div className="zmy-toolbar">
        <span className="zmy-badge">
          <FileSpreadsheet size={12} /> Office 解析 (.docx / .xlsx / .pptx)
        </span>
        <label className="zmy-primary-btn" style={{ cursor: "pointer" }}>
          <Upload size={14} />
          <span>{loading ? "解析中..." : "上传解析"}</span>
          <input
            type="file"
            accept=".docx,.xlsx,.pptx"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {error && <div className="zmy-error">{error}</div>}
      {parsed ? (
        <>
          <div className="zmy-row">
            <span className="zmy-hint">
              {fileName} · {parsed.kind.toUpperCase()} · {parsed.sections.length} 个分节
            </span>
            <button type="button" className="zmy-seg-btn active" onClick={insertToComposer}>
              <Copy size={12} /> 插入到输入框
            </button>
          </div>
          <pre className="zmy-diff-view">{parsed.text || "(文档无文本内容)"}</pre>
        </>
      ) : (
        <div className="zmy-empty">上传 Word (.docx)、Excel (.xlsx) 或 PowerPoint (.pptx) 文件，自动提取结构化文本并一键注入对话上下文。</div>
      )}
    </div>
  );
};
