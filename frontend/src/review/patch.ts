export interface ReviewLine {
  index: number;
  text: string;
  oldPath: string;
  newPath: string;
  oldLine: number | null;
  newLine: number | null;
  kind: "file" | "add" | "del" | "ctx" | "meta" | "hunk";
}

const separator = /^diff --(?:git|cc|combined) /;
const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/;

// The server asks Git for UTF-8 paths. Controls and literal backslashes can
// still be C-quoted. Unknown escapes cannot be used as file coordinates.
function gitPath(raw: string, prefix = "") {
  let value = raw.replace(/\t$/, "");
  if (value === "/dev/null") return "";
  if (value.startsWith('"')) {
    if (!value.endsWith('"')) return "";
    try {
      value = JSON.parse(value.replace(/\\([abvtfnr"\\]|[0-7]{3})/g, (match, escape: string) => {
        if (escape === "a") return "\\u0007";
        if (escape === "v") return "\\u000b";
        if (escape.length === 3 && parseInt(escape, 8) < 128) {
          return JSON.stringify(String.fromCharCode(parseInt(escape, 8))).slice(1, -1);
        }
        return match;
      }));
    } catch {
      return "";
    }
  }
  return value.startsWith(prefix) && !value.includes("\ufffd") ? value.slice(prefix.length) : "";
}

function samePathHeader(header: string) {
  const paths = header.slice("diff --git ".length);
  const middle = (paths.length - 1) / 2;
  if (!Number.isInteger(middle) || paths[middle] !== " ") return "";
  const left = gitPath(paths.slice(0, middle), "a/");
  return gitPath(paths.slice(middle + 1), "b/") === left ? left : "";
}

function parseSection(lines: ReviewLine[], fallback: string) {
  const first = lines[0];
  const combined = first.text.match(/^diff --(?:cc|combined) (.+)$/);
  const guessed = combined ? gitPath(combined[1]) : samePathHeader(first.text);
  let oldPath = guessed || fallback;
  let newPath = oldPath;
  let inHunk = false;
  let invalid = !!combined;
  let oldLine = 0, newLine = 0, oldLeft = 0, newLeft = 0;
  for (const row of lines) {
    const text = row.text;
    if (text.startsWith("@@")) {
      const match = hunk.exec(text);
      if (!match || oldLeft || newLeft) { invalid = true; break; }
      inHunk = true;
      row.kind = "hunk";
      oldLine = Number(match[1]);
      oldLeft = Number(match[2] ?? 1);
      newLine = Number(match[3]);
      newLeft = Number(match[4] ?? 1);
      if (![oldLine + oldLeft, newLine + newLeft].every(Number.isSafeInteger) ||
          (!oldLine && oldLeft) || (!newLine && newLeft)) invalid = true;
    } else if (!inHunk) {
      if (text.startsWith("--- ")) oldPath = gitPath(text.slice(4), "a/");
      if (text.startsWith("+++ ")) newPath = gitPath(text.slice(4), "b/");
      if (/^(rename|copy) from /.test(text)) oldPath = gitPath(text.replace(/^(rename|copy) from /, ""));
      if (/^(rename|copy) to /.test(text)) newPath = gitPath(text.replace(/^(rename|copy) to /, ""));
      if (/^(Binary files |GIT binary patch|\* Unmerged path )/.test(text)) invalid = true;
    } else if (!text.startsWith("\\ ")) {
      if (!/^[+ -]/.test(text)) { invalid = true; break; }
      if (text[0] !== "+") { row.oldLine = oldLine++; oldLeft--; }
      if (text[0] !== "-") { row.newLine = newLine++; newLeft--; }
      if (oldLeft < 0 || newLeft < 0 || (row.oldLine && !oldPath) || (row.newLine && !newPath)) {
        invalid = true;
        break;
      }
      row.kind = text[0] === "+" ? "add" : text[0] === "-" ? "del" : "ctx";
    }
  }
  for (const row of lines) {
    row.oldPath = oldPath;
    row.newPath = newPath;
    if (invalid || oldLeft || newLeft) {
      row.kind = "meta";
      row.oldLine = row.newLine = null;
    }
  }
  if (oldPath || newPath) first.kind = "file";
}

export function parseDiffLines(diff: string, fallback = ""): ReviewLine[] {
  if (!diff) return [];
  const raw = diff.split("\n");
  if (raw.at(-1) === "") raw.pop();
  const result: ReviewLine[] = [];
  for (let start = 0; start < raw.length;) {
    let end = start + 1;
    while (end < raw.length && !separator.test(raw[end])) end++;
    const section: ReviewLine[] = raw.slice(start, end).map((text, index) => ({
      index: start + index, text, kind: "meta", oldPath: "", newPath: "", oldLine: null, newLine: null,
    }));
    parseSection(section, fallback);
    for (const row of section) result.push(row);
    start = end;
  }
  return result;
}

export function lineLabel(line: ReviewLine) {
  const { oldPath, newPath, oldLine, newLine } = line;
  const path = oldPath && newPath && oldPath !== newPath ? oldPath + " → " + newPath : newPath || oldPath;
  const coordinates = [oldLine && "旧 " + oldLine, newLine && "新 " + newLine].filter(Boolean);
  return path + " · " + (coordinates.join(" / ") || "整个文件");
}
