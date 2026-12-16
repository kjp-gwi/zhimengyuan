import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/**
 * Lightweight zero-dependency ZIP central-directory reader for OOXML (.docx, .xlsx, .pptx).
 */
function readZipEntries(buffer) {
  const entries = new Map();
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Not a valid ZIP/Office archive");
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < totalEntries; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, { compressionMethod, raw });
  }
  return entries;
}

function readZipText(entries, name) {
  const entry = entries.get(name);
  if (!entry) return "";
  if (entry.compressionMethod === 0) return entry.raw.toString("utf8");
  if (entry.compressionMethod === 8) return zlib.inflateRawSync(entry.raw).toString("utf8");
  return "";
}

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function stripXmlTags(xml) {
  return decodeXmlEntities(
    xml
      .replace(/<\/(w:p|a:p|row)>/gi, "\n")
      .replace(/<\/(w:tc|c)>/gi, "\t")
      .replace(/<[^>]+>/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );
}

export function isOfficeFile(filename) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  return ext === ".docx" || ext === ".xlsx" || ext === ".pptx";
}

export function parseOfficeFile(filePath, originalName = "") {
  const ext = path.extname(originalName || filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  const entries = readZipEntries(buf);

  if (ext === ".docx") {
    const xml = readZipText(entries, "word/document.xml");
    const text = stripXmlTags(xml);
    return { kind: "docx", text, sections: [{ title: "Document", text }] };
  }

  if (ext === ".pptx") {
    const slideNames = [...entries.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
    const sections = slideNames.map((name, idx) => ({
      title: `Slide ${idx + 1}`,
      text: stripXmlTags(readZipText(entries, name)),
    }));
    return {
      kind: "pptx",
      sections,
      text: sections.map((s) => `## ${s.title}\n${s.text}`).join("\n\n"),
    };
  }

  if (ext === ".xlsx") {
    const sharedXml = readZipText(entries, "xl/sharedStrings.xml");
    const sharedStrings = [...sharedXml.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/gi)].map((m) =>
      stripXmlTags(m[1]),
    );
    const sheetNames = [...entries.keys()]
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
    const sections = sheetNames.map((name, idx) => {
      const xml = readZipText(entries, name);
      const rows = [...xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/gi)].map((rm) => {
        const cells = [...rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)].map((cm) => {
          const attrs = cm[1];
          const inner = cm[2];
          const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/i);
          if (!vMatch) return stripXmlTags(inner);
          const val = vMatch[1];
          if (/\bt="s"/.test(attrs)) return sharedStrings[Number(val)] ?? val;
          return decodeXmlEntities(val);
        });
        return cells.join("\t");
      });
      return { title: `Sheet ${idx + 1}`, text: rows.join("\n") };
    });
    return {
      kind: "xlsx",
      sections,
      text: sections.map((s) => `## ${s.title}\n${s.text}`).join("\n\n"),
    };
  }

  throw new Error(`Unsupported Office format: ${ext}`);
}
