// Delivery verification: separates "the run finished" (liveRun) from "the deliverable exists" (thread.delivery).
// Reads files back independently; never executes them and never exposes their content (metadata + SHA-256 only).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const DELIVERY_STATUSES = ["pending", "verified", "rejected", "confirmed"];
const MAX_FILE_BYTES = 256 * 1024 * 1024; // per file; hashed in bounded chunks, never loaded whole
export const DEFER_DELIVERY = Symbol("defer-delivery");
const ROUND_BYTES = 320 * 1024 * 1024; // total read per evaluation
const ROUND_MS = 8_000; // wall-clock bound per evaluation
const MAX_TEXT_BYTES = 8 * 1024 * 1024; // text formats are decoded fully, so keep them small
const CHUNK = 1024 * 1024;
const MAX_CANDIDATES = 20;
const MTIME_SKEW_MS = 2_000;
const FUTURE_SKEW_MS = 5 * 60_000;
const OUT_OF_BOUNDS = "不在本工作区 artifacts/ 目录内，拒绝核验";
const HIDDEN = "[敏感路径已隐藏]";
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

// Format words use ASCII-only guards so they also match inside Chinese text with no spaces ("一份PDF文件", "HTML和MP4").
const W = (words) => new RegExp(`(?<![A-Za-z0-9])(?:${words})(?![A-Za-z0-9])`, "i");
const TYPE_WORDS = [
  [W("excel|xlsx|xls"), "xlsx"], [/工作簿/, "xlsx"], [W("word|docx"), "docx"], [W("pptx?|powerpoint"), "pptx"],
  [W("pdf"), "pdf"], [W("csv"), "csv"], [W("json"), "json"], [W("markdown|md"), "md"], [W("html?5?"), "html"], [/网页文件/, "html"],
  [W("png"), "png"], [W("svg"), "svg"], [W("jpe?g"), "jpg"], [W("gif"), "gif"], [W("mp4|m4v"), "mp4"], [W("zip"), "zip"], [W("txt"), "txt"],
];
const VERB_SRC = "生成|输出|导出|保存|写入|写到|写成|写一份|写一个|写个|创建|新建|产出|制作|做成|做一份|做一个|做个|整理成|落盘|存为|存到|另存|交付|渲染|转成|转换成|转换为|转为|打包|录制|剪辑|合成|绘制|画一张|画一个|给我一份|提供一份";
const FILE_VERB_RE = new RegExp(`(${VERB_SRC})`);
const FILE_NOUN_RE = /(文件|文档|报告|表格|清单|附件|幻灯片|演示文稿|图表|图片|视频|音频|网页)/;
const REMOTE_RE = /(上传|发送|发到|发给|推送|发布|同步|分享|传到|存到|保存到|放到)[^。；;\n]{0,12}(网盘|云盘|云文档|飞书|google\s*drive|dropbox|onedrive|邮箱|邮件|群里|对象存储|(?<![a-z0-9])(?:github|oss|s3)(?![a-z0-9]))|(网盘|云盘|邮件|邮箱)[^。；;\n]{0,6}(上传|发送|发给|分享)|上传到|发送到|推送到|发布到/i;
// "…保存html、mp4两种格式到网盘对应路径": destination after the format list.
const TO_REMOTE_RE = /到\s*(网盘|云盘|云文档|google\s*drive|dropbox|onedrive|对象存储)/i;
// Explicit execute commands (release/deploy/integrate). A read-back of attached files can never prove these.
const DEPLOY_RE = /(发布|上线|部署|发版|上架|接入|集成到|(?<![a-z])(?:deploy|release|publish)(?![a-z]))/i;
const DEPLOY_NOUN_RE = /(发布|部署|上线|发版|接入)(说明|文档|指南|教程|流程|方案|计划|步骤|清单|日志|记录|公告|会|时间|策略|规范|检查表|注意事项)|(?<![a-z])(?:release|deploy)\s*(?:notes?|docs?|plan|guide)(?![a-z])/gi;
const DEPLOY_NEG_RE = /(不要|不需要|无需|不用|别|禁止|暂不|暂时不|先不|不准|不得|不能|严禁|勿)[^，,。；;\n]{0,8}/g;
const DEPLOY_DONE_RE = /(已经|已|刚刚|刚)\s*(发布|上线|部署|发版|上架|接入)|(发布|上线|部署|发版|上架|接入)[^，,。；;\n]{0,10}(了吗|吗|么|呢)\s*[。！!]?\s*$/;
const DEPLOY_HOWTO_RE = /(怎么|如何|怎样|介绍|讲讲|解释|什么是|流程是)/;
const IMPERATIVE_RE = /(请|帮我|帮忙|麻烦|给我|把|将|让|你来|你去|直接|执行|完成后|开始|立即|马上|需要你)/;
const SUBJECTIVE_RE = /(美观|好看|漂亮|专业|高质量|质量要高|满意|有吸引力|易读|流畅|生动|精美)/;
// Questions about past work / explanations are not new deliverable requests.
const WHY_RE = /(为什么|为何|怎么(没|不|回事)|什么原因|难道|没有把|没把|未能|没能|\bwhy\b)|(是不是|是否|有没有)[^。！？!?]*[？?]\s*$/i;
const EXPLAIN_RE = /(解释|讲解|讲讲|说明一下|介绍一下|什么是|是什么|什么意思|含义|区别)/;
const EXPLAIN_THEN_MAKE_RE = new RegExp(`(并|然后|再|同时|顺便)\\s*(请|帮我)?\\s*(${VERB_SRC})`);
const HOWTO_RE = /(怎么|如何|怎样)[^。！？!?]*[？?]\s*$/;
// Inputs ("参考 X", "根据 X") are not deliverables; mask them up to the next production verb or clause break.
const INPUT_RE = new RegExp(`(参考|根据|基于|读取|阅读|对照|依据|按照|来自|从|附件中?的)(?:(?!${VERB_SRC})[^，,。；;\\n]){0,24}`, "g");
const NEGATED_RE = /(不要|不需要|无需|不用|别|而非|而不是|不是|除了)[^，,。；;、和与及\n]{0,6}/g;
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
// Conditions a file read-back cannot prove. Any hit keeps the delivery pending and is shown as a gap.
const CONDITIONS = [
  ["离线/运行环境", /(离线|断网|无网络|不联网|无需联网|本地运行)/],
  ["设备/浏览器实测", /(实测|真机|手机|移动端|平板|浏览器|兼容|跨平台|安卓|(?<![a-z])(?:ios|android)(?![a-z]))/i],
  ["部署/上架", /(部署|上线|上架|应用商店|app\s*store|服务器|域名|可访问)/i],
  ["语法/构建/测试", /(语法|编译|构建|无报错|不报错|没有报错|测试通过|通过测试|单元测试|(?<![a-z])lint|校验通过|可运行|能运行|正常运行)/i],
  ["交互/功能", /(交互|可点击|点击|按钮|动画|响应式|拖拽|功能正常|可操作|跳转|支持)/],
  ["播放/完整解码", /(播放|可播|解码|画面|音频|声音|音画|时长|分辨率|帧率|清晰度|字幕)/],
  ["内容要求", /(包含|包括|涵盖|列出|不少于|至少|不超过|字数|页数)/],
];
const CONSTRAINT_RE = /(必须|务必|一定要|确保|保证|要求|需要|应当|应该|还要|同时要|不要|禁止|不能|严禁|只能)/;
const FILLER_RE = new RegExp(`${VERB_SRC}|必须|务必|一定要|确保|保证|要求|需要|应当|应该|还要|同时要|请|帮我|帮忙|麻烦|给我|一份|一个|一张|一段|两种|两个|三种|多种|各一份|格式|版本|文件|文档|报告|保存|位置|目录|路径|名为|命名|名称|分别|类型|形式|同时|然后|最后|最终|的|是|为|成|和|与|及|并|且|都|也|要|用|以|到|在|里|中|下|上|再|把|将|份|个|种|[\\s\\p{P}\\p{S}]`, "gu");
const CREDENTIAL_RE = /(^|\/)(\.env(\..*)?|\.npmrc|\.netrc|\.pgpass|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|known_hosts|authorized_keys|shadow)$|\.(pem|key|p12|pfx|jks|keystore)$|(^|\/)\.(ssh|aws|gnupg|kube|docker)\/|credential|secret|token|passw|apikey|api_key/i;
const SECRET_TEXT_RE = /(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_.-]+|[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@\S*)|((?:token|secret|password|passwd|pwd|api[_-]?key|密码|口令|令牌)\s*[:=：]\s*)\S+/gi;
// artifacts/ paths in prose: any non-path char may precede (incl. Chinese, markdown **, `); stop at CJK punctuation and markdown syntax.
const ARTIFACT_PATH_RE = /(?<![A-Za-z0-9_./\\-])((?:\.\/)?artifacts\/[^\s"'`<>()（）[\]*|,，;；。、！？!?：:「」『』《》“”‘’]+?\.[A-Za-z0-9]{1,8})(?![A-Za-z0-9_/\\-]|\.[A-Za-z0-9])/g;
const MD_LINK_RE = /!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const ANGLE_PATH_RE = /<((?:\.\/)?artifacts\/[^>\n]+)>/g;
const TEXT_EXTS = new Set(["md", "markdown", "txt", "csv", "tsv", "log", "yaml", "yml", "toml", "ini", "xml", "js", "mjs", "cjs", "ts", "py", "sh", "sql", "css", "json", "html", "svg"]);
const BMFF_EXTS = new Set(["mp4", "mov"]);
const HEAD_EXTS = new Set(["pdf", "png", "jpg", "gif", "zip", "docx", "xlsx", "pptx"]);

/** Mask secrets in any text that may be echoed back to the UI/notifications. */
export function redactSecrets(text) {
  return String(text ?? "").replace(SECRET_TEXT_RE, (m, tok, pre) => (pre ? `${pre}[已隐藏]` : "[已隐藏]"));
}
const snippet = (s, n = 48) => {
  const t = redactSecrets(String(s).replace(/\s+/g, " ").trim());
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const sentencesOf = (s) => s.match(/[^。！？!?\n；;]+[。！？!?；;]*/g) || [];
const LEAD_HOWTO_RE = /^\s*(请问|想问一?下)?\s*(如何|怎么|怎样)/; // "如何发布到服务器" asked without a question mark
const isQuestion = (x) => WHY_RE.test(x) || HOWTO_RE.test(x) || LEAD_HOWTO_RE.test(x) || (EXPLAIN_RE.test(x) && !EXPLAIN_THEN_MAKE_RE.test(x));
/** An explicit "do the release/deploy/integration" command (not a how-to, a past-tense remark, a negation or a doc title). */
function isDeployCommand(s) {
  if (DEPLOY_HOWTO_RE.test(s) || DEPLOY_DONE_RE.test(s)) return false;
  const t = s.replace(DEPLOY_NOUN_RE, " ").replace(DEPLOY_NEG_RE, " ");
  const m = DEPLOY_RE.exec(t);
  if (!m) return false;
  if (/^(的|失败|报错|问题|原因|情况|状态|结果)/.test(t.slice(m.index + m[0].length).trim())) return false; // "部署失败的原因"
  const lead = t.slice(0, m.index).replace(/[\s\p{P}\p{S}]/gu, "");
  if (/(看看|看下|看一下|检查|排查|分析|查一下|查查|评估|讨论|回顾|总结)/.test(lead)) return false; // diagnosing, not executing
  return IMPERATIVE_RE.test(lead) || lead === "";
}

function detectAll(text) {
  const s = String(text || "");
  const paths = [];
  const types = new Set();
  const conditions = [];
  let wantsFile = false;
  let remote = false;
  let deploy = false;
  let subjective = false;
  const active = []; // non-question sentences
  for (const raw of sentencesOf(s)) {
    if (isQuestion(raw)) continue;
    const masked = raw.replace(INPUT_RE, " ");
    active.push({ raw, masked });
    const found = [...masked.matchAll(ARTIFACT_PATH_RE)].map((m) => m[1].replace(/^\.\//, ""));
    const noPaths = masked.replace(ARTIFACT_PATH_RE, " ").replace(URL_RE, " ");
    if (REMOTE_RE.test(noPaths) || TO_REMOTE_RE.test(noPaths)) remote = true;
    if (isDeployCommand(noPaths)) deploy = true;
    const plain = noPaths.replace(NEGATED_RE, " ");
    const typed = TYPE_WORDS.some(([re]) => re.test(plain));
    if (FILE_VERB_RE.test(masked) && (found.length || typed || FILE_NOUN_RE.test(plain))) {
      wantsFile = true;
      paths.push(...found);
    }
  }
  const required = wantsFile || remote || deploy;
  if (required) {
    for (const { raw, masked } of active) {
      const plain = masked.replace(ARTIFACT_PATH_RE, " ").replace(URL_RE, " ");
      if (wantsFile) for (const [re, ext] of TYPE_WORDS) if (re.test(plain.replace(NEGATED_RE, " "))) types.add(ext);
      if (SUBJECTIVE_RE.test(plain)) subjective = true;
      const hits = CONDITIONS.filter(([, re]) => re.test(plain));
      for (const [label] of hits) conditions.push({ label, text: snippet(raw) });
      if (!hits.length && !SUBJECTIVE_RE.test(plain) && CONSTRAINT_RE.test(plain)) {
        const rest = TYPE_WORDS.reduce((acc, [re]) => acc.replace(new RegExp(re.source, "gi"), ""), plain).replace(FILLER_RE, "");
        if (rest.length >= 2) conditions.push({ label: "附加约束", text: snippet(raw) });
      }
    }
  }
  return { required, wantsFile, paths: [...new Set(paths)], types: [...types], remote, deploy, subjective, conditions };
}

/** Zero-cost check of what the request explicitly asks for. Plain chat / questions → { required:false }. */
export function detectDeliveryRequest(text) {
  const d = detectAll(text);
  return {
    required: d.required, localFiles: d.wantsFile, explicitPaths: d.paths.slice(0, MAX_CANDIDATES), types: d.types,
    remote: d.remote, deploy: d.deploy, subjective: d.subjective, conditions: d.conditions, explicitPathCount: d.paths.length,
  };
}

function allReplyRefs(reply) {
  const s = String(reply || "");
  const refs = [];
  for (const m of s.matchAll(MD_LINK_RE)) refs.push(m[1] ?? m[2]);
  for (const m of s.matchAll(ANGLE_PATH_RE)) refs.push(m[1]);
  for (const m of s.replace(MD_LINK_RE, " ").matchAll(ARTIFACT_PATH_RE)) refs.push(m[1]);
  return [...new Set(refs.map((r) => String(r).trim()).filter((r) => r && !/^(https?:|mailto:|#|data:)/i.test(r)))];
}

/** Local file references the reply makes: markdown links/images and inline/plain `artifacts/...` paths (first 20). */
export function extractReplyFileRefs(reply) {
  return allReplyRefs(reply).slice(0, MAX_CANDIDATES);
}

const extOf = (p) => path.extname(p).slice(1).toLowerCase();
const normExt = (e) => (e === "jpeg" ? "jpg" : e === "htm" ? "html" : e === "markdown" ? "md" : e === "m4v" ? "mp4" : e);

/** Resolve a reference to an absolute path under <root>; out-of-bounds/sensitive refs get a non-echoing label. */
function locateRef(workspaceRoot, ref) {
  let raw = String(ref || "").trim();
  if (/^file:\/\//i.test(raw)) { try { raw = decodeURIComponent(new URL(raw).pathname); } catch { return { error: "文件链接无法解析", label: HIDDEN }; } }
  else { try { raw = decodeURIComponent(raw); } catch { /* keep raw */ } }
  raw = raw.replace(/[?#].*$/, "");
  const root = path.resolve(workspaceRoot || "");
  const artifactsRoot = path.join(root, "artifacts");
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
  if (!abs.startsWith(artifactsRoot + path.sep)) {
    const base = path.basename(raw);
    const sensitive = CREDENTIAL_RE.test(raw) || /^\/(etc|proc|sys|root|dev)\//.test(abs) || redactSecrets(raw) !== raw;
    return { error: OUT_OF_BOUNDS, label: sensitive ? HIDDEN : `…/${base.slice(0, 80)}`, abs };
  }
  const rel = path.relative(root, abs).split(path.sep).join("/");
  return { abs, rel, root, artifactsRoot };
}

// ─── Binary formats: basic container structure from head + tail windows, bounded by the real file size ───
// These are structural checks only (header, trailer, declared boundaries); they do not decode/render the content.
class StructGap extends Error {}
const structFail = (msg) => { throw new StructGap(msg); };
/** Head/tail windows of an open fd. Small files are read whole; larger ones keep only the first and last CHUNK. */
function regionView(fd, size) {
  const head = readAt(fd, 0, size <= 2 * CHUNK ? size : CHUNK);
  const whole = head.length === size;
  const tailPos = whole ? 0 : size - CHUNK;
  const tail = whole ? head : readAt(fd, tailPos, CHUNK);
  const at = (pos, len) => {
    if (!Number.isSafeInteger(pos) || pos < 0 || len < 0 || pos + len > size) return null;
    if (pos + len <= head.length) return head.subarray(pos, pos + len);
    if (pos >= tailPos && pos + len <= tailPos + tail.length) return tail.subarray(pos - tailPos, pos - tailPos + len);
    return null;
  };
  return { size, whole, at };
}
/** Bytes [pos,pos+len) or a readable gap: beyond the real size = broken; inside the unread middle = no evidence. */
function need(v, pos, len, what) {
  if (!Number.isSafeInteger(pos) || pos < 0 || pos + len > v.size) structFail(`${what}越出文件实际大小（${v.size} B），文件可能被截断`);
  return v.at(pos, len) ?? structFail(`${what}位于未读取的文件中段（仅读取头尾各 ${CHUNK / 1024 / 1024}MB），缺少结构证据，需人工核验`);
}
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function checkPdf(v) {
  if (!/^%PDF-\d\.\d/.test(need(v, 0, Math.min(v.size, 8), "PDF 文件头").toString("latin1"))) return "缺少 PDF 版本头（%PDF-x.y）";
  const tailLen = Math.min(v.size, 1024);
  const tail = need(v, v.size - tailLen, tailLen, "PDF 尾部").toString("latin1");
  if (!/%%EOF\s*$/.test(tail)) return "PDF 结尾缺少 %%EOF（文件可能被截断）";
  const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail);
  if (!m) return "PDF 尾部缺少有效的 startxref";
  const off = Number(m[1]);
  if (!Number.isSafeInteger(off) || off >= v.size - tailLen + m.index) return "PDF startxref 偏移越出文件实际范围";
  const at = need(v, off, Math.min(32, v.size - off), "PDF startxref 指向的交叉引用").toString("latin1");
  if (!/^\s*(xref\b|\d+\s+\d+\s+obj\b)/.test(at)) return "PDF startxref 未指向交叉引用表或交叉引用流";
  return null;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
function checkPng(v) {
  if (!need(v, 0, Math.min(v.size, 8), "PNG 文件头").equals(PNG_SIG)) return "缺少 PNG 文件头";
  if (v.size < 8 + 25 + 12) return "PNG 文件过短，缺少 IHDR/IEND";
  const ihdr = need(v, 8, 25, "PNG IHDR");
  if (ihdr.readUInt32BE(0) !== 13 || ihdr.toString("latin1", 4, 8) !== "IHDR") return "PNG 首个数据块不是有效的 IHDR";
  const w = ihdr.readUInt32BE(8), h = ihdr.readUInt32BE(12);
  if (!w || !h || w > 0x7fffffff || h > 0x7fffffff) return "PNG IHDR 尺寸无效";
  if (![1, 2, 4, 8, 16].includes(ihdr[16]) || ![0, 2, 3, 4, 6].includes(ihdr[17])) return "PNG IHDR 位深/颜色类型无效";
  if (crc32(ihdr.subarray(4, 21)) !== ihdr.readUInt32BE(21)) return "PNG IHDR 校验和不匹配";
  if (!need(v, v.size - 12, 12, "PNG IEND").equals(PNG_IEND)) return "PNG 结尾缺少 IEND（文件可能被截断）";
  let pos = 8, idat = false, iend = false, gap = false;
  while (pos < v.size) {
    if (pos + 12 > v.size) return "PNG 数据块越出文件实际大小";
    const hd = v.at(pos, 8);
    if (!hd) { gap = true; break; } // chain continues in the unread middle
    const len = hd.readUInt32BE(0), type = hd.toString("latin1", 4, 8);
    if (len > 0x7fffffff || !/^[A-Za-z]{4}$/.test(type)) return "PNG 数据块头无效";
    if (pos + 12 + len > v.size) return `PNG ${type} 数据块越出文件实际大小`;
    if (type === "IDAT") idat = true;
    if (type === "IEND") { iend = true; if (pos + 12 !== v.size) return "PNG IEND 之后存在多余数据"; }
    pos += 12 + len;
  }
  if (!gap && !iend) return "PNG 数据块链未以 IEND 结束";
  if (!idat) return gap ? "未在头尾可读范围内找到 PNG IDAT 图像数据块，缺少结构证据，需人工核验" : "PNG 缺少 IDAT 图像数据块";
  return null;
}

function checkGif(v) {
  const h = need(v, 0, Math.min(v.size, 13), "GIF 文件头");
  if (!/^GIF8[79]a/.test(h.toString("latin1", 0, 6))) return "缺少 GIF 文件头";
  if (v.size < 14) return "GIF 文件过短，缺少逻辑屏幕描述或结尾";
  if (!h.readUInt16LE(6) || !h.readUInt16LE(8)) return "GIF 逻辑屏幕尺寸无效";
  if (need(v, v.size - 1, 1, "GIF 结尾")[0] !== 0x3b) return "GIF 结尾缺少 0x3B 终止符（文件可能被截断）";
  const ctab = (packed) => (packed & 0x80 ? 3 * (2 << (packed & 7)) : 0);
  // Data sub-blocks from p: next position, -1 past the real size, null when the walk enters the unread middle.
  const subs = (p) => { for (;;) { if (p >= v.size) return -1; const b = v.at(p, 1); if (!b) return null; if (b[0] === 0) return p + 1; p += 1 + b[0]; } };
  let pos = 13 + ctab(h[10]), images = 0, gap = false;
  for (;;) {
    if (pos === null) { gap = true; break; }
    if (pos < 0 || pos >= v.size) return "GIF 数据块越出文件实际大小";
    const b = v.at(pos, 1);
    if (!b) { gap = true; break; }
    if (b[0] === 0x3b) { if (pos !== v.size - 1) return "GIF 终止符之后存在多余数据"; break; }
    if (b[0] === 0x21) pos = subs(pos + 2);
    else if (b[0] === 0x2c) {
      if (pos + 10 > v.size) return "GIF 图像描述块越出文件实际大小";
      const d = v.at(pos, 10);
      if (!d) { gap = true; break; }
      if (!d.readUInt16LE(5) || !d.readUInt16LE(7)) return "GIF 图像帧尺寸无效";
      images++;
      pos = subs(pos + 10 + ctab(d[9]) + 1); // +1: LZW minimum code size
    } else return "GIF 存在无效的数据块标识";
  }
  if (!images) return gap ? "未在头尾可读范围内找到 GIF 图像描述块，缺少结构证据，需人工核验" : "GIF 不含任何图像帧";
  return null;
}

function checkJpeg(v) {
  const h = need(v, 0, Math.min(v.size, 3), "JPEG 文件头");
  if (!(h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff)) return "缺少 JPEG 文件头（SOI）";
  if (v.size < 8) return "JPEG 文件过短";
  const e = need(v, v.size - 2, 2, "JPEG 结尾");
  if (!(e[0] === 0xff && e[1] === 0xd9)) return "JPEG 结尾缺少 EOI（FFD9）标记（文件可能被截断）";
  let pos = 2, sof = false;
  for (;;) {
    const m = need(v, pos, 4, "JPEG 段头");
    if (m[0] !== 0xff) return "JPEG 段标记无效";
    const t = m[1];
    if (t === 0xff) { pos += 1; continue; } // fill byte
    if (t === 0xd8 || t === 0xd9 || t === 0x01 || (t >= 0xd0 && t <= 0xd7)) return "JPEG 在图像扫描段前出现异常标记";
    const len = m.readUInt16BE(2);
    if (len < 2 || pos + 2 + len > v.size) return "JPEG 段长度越出文件实际大小";
    if (t >= 0xc0 && t <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(t)) {
      if (len < 8 || !need(v, pos + 7, 2, "JPEG 帧头").readUInt16BE(0)) return "JPEG 帧头（SOF）尺寸无效";
      sof = true;
    }
    if (t === 0xda) {
      if (!sof) return "JPEG 在帧头（SOF）之前出现扫描段";
      if (pos + 2 + len >= v.size - 2) return "JPEG 扫描段后缺少图像数据";
      return null;
    }
    pos += 2 + len;
  }
}

const OOXML_DIRS = { docx: "word/", xlsx: "xl/", pptx: "ppt/" };
function checkZip(v, ext) {
  const what = OOXML_DIRS[ext] ? "ZIP/OOXML 容器" : "ZIP";
  const h = v.at(0, Math.min(v.size, 4));
  if (v.size < 22 + 30 || !h || h.length < 4 || h.readUInt32LE(0) !== 0x04034b50) return `不是有效的 ${what}`;
  const win = Math.min(v.size, 22 + 0xffff);
  const t = need(v, v.size - win, win, "ZIP 尾部");
  let i = t.length - 22;
  for (; i >= 0; i--) if (t.readUInt32LE(i) === 0x06054b50 && i + 22 + t.readUInt16LE(i + 20) === t.length) break;
  if (i < 0) return `${what}缺少有效的结束目录（EOCD），文件可能被截断`;
  const eocdPos = v.size - win + i;
  const nDisk = t.readUInt16LE(i + 8), nTotal = t.readUInt16LE(i + 10), cdSize = t.readUInt32LE(i + 12), cdOff = t.readUInt32LE(i + 16);
  if (nTotal === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) return "ZIP64 结构暂不支持程序核验，需人工核验";
  if (t.readUInt16LE(i + 4) || t.readUInt16LE(i + 6) || nDisk !== nTotal) return "不支持分卷 ZIP";
  if (!nTotal) return `${what}不含任何条目`;
  if (cdOff < 30 || cdOff + cdSize !== eocdPos) return `${what}中央目录边界与结束目录（EOCD）不符`;
  const names = [];
  let p = cdOff;
  for (let k = 0; k < nTotal; k++) {
    if (p + 46 > eocdPos) return `${what}中央目录条目超出目录边界`;
    const e = need(v, p, 46, "ZIP 中央目录");
    if (e.readUInt32LE(0) !== 0x02014b50) return `${what}中央目录条目无效`;
    const nameLen = e.readUInt16LE(28), next = p + 46 + nameLen + e.readUInt16LE(30) + e.readUInt16LE(32);
    if (next > eocdPos) return `${what}中央目录条目超出目录边界`;
    const comp = e.readUInt32LE(20), local = e.readUInt32LE(42);
    if (comp === 0xffffffff || local === 0xffffffff) return "ZIP64 结构暂不支持程序核验，需人工核验";
    if (local + 30 > cdOff) return `${what}条目本地头偏移越界`;
    const lh = v.at(local, 30); // local headers in the unread middle are bounded by the checks above
    if (lh) {
      if (lh.readUInt32LE(0) !== 0x04034b50) return `${what}条目本地头无效`;
      if (local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28) + comp > cdOff) return `${what}条目数据越过中央目录边界`;
    }
    names.push(need(v, p + 46, nameLen, "ZIP 条目名").toString("utf8"));
    p = next;
  }
  if (p !== eocdPos) return `${what}中央目录条目数与目录大小不符`;
  const dir = OOXML_DIRS[ext];
  if (dir && (!names.includes("[Content_Types].xml") || !names.some((n) => n.startsWith(dir)))) return `缺少 ${ext} 必需结构`;
  return null;
}

function checkBinary(ext, v) {
  try {
    if (ext === "pdf") return checkPdf(v);
    if (ext === "png") return checkPng(v);
    if (ext === "gif") return checkGif(v);
    if (ext === "jpg") return checkJpeg(v);
    if (ext === "zip" || OOXML_DIRS[ext]) return checkZip(v, ext);
    return "UNSUPPORTED";
  } catch (err) {
    if (err instanceof StructGap) return err.message;
    throw err;
  }
}

function checkStructure(ext, buf) {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  if (ext === "json") { try { JSON.parse(text); return null; } catch { return "JSON 无法解析"; } }
  if (ext === "html") return /<(!doctype\s+html|html|body|div|p|h[1-6]|table|main|section)\b/i.test(text) ? null : "未发现 HTML 结构";
  if (ext === "svg") return /<svg\b/i.test(text) ? null : "未发现 <svg> 根元素";
  if (TEXT_EXTS.has(ext)) {
    if (text.includes("�")) return "不是有效的 UTF-8 文本";
    return text.trim() ? null : "仅包含空白";
  }
  return "UNSUPPORTED";
}

function readAt(fd, pos, len) {
  const b = Buffer.alloc(len);
  return b.subarray(0, fs.readSync(fd, b, 0, len, pos));
}
/** Walk ISO-BMFF boxes in [start,end) by positional header reads only (no payload loading). */
function bmffBoxes(fd, start, end, limit = 4096) {
  const out = [];
  for (let pos = start; pos < end;) {
    if (out.length >= limit) return { error: "盒子数量异常" };
    if (end - pos < 8) return { error: "尾部存在残缺盒子" };
    const h = readAt(fd, pos, 16);
    let size = h.readUInt32BE(0);
    const type = h.toString("latin1", 4, 8);
    let hdr = 8;
    if (!/^[\x20-\x7e]{4}$/.test(type)) return { error: "存在无效盒子类型" };
    if (size === 1) {
      if (h.length < 16) return { error: "64 位盒子头残缺" };
      const big = h.readBigUInt64BE(8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return { error: "盒子长度越界" };
      size = Number(big);
      hdr = 16;
    } else if (size === 0) size = end - pos;
    if (size < hdr || pos + size > end) return { error: `${type} 盒子长度越界` };
    out.push({ type, pos, size, hdr });
    pos += size;
  }
  return { boxes: out };
}
function checkBmff(fd, size) {
  const top = bmffBoxes(fd, 0, size);
  if (top.error) return `MP4 容器结构无效：${top.error}`;
  const b = top.boxes;
  if (b[0]?.type !== "ftyp") return "MP4 缺少开头的 ftyp 盒子";
  const moov = b.find((x) => x.type === "moov");
  const mdat = b.find((x) => x.type === "mdat" && x.size > x.hdr);
  if (!moov) return "MP4 缺少 moov（元数据）盒子";
  if (!mdat) return "MP4 缺少非空 mdat（媒体数据）盒子";
  const kids = bmffBoxes(fd, moov.pos + moov.hdr, moov.pos + moov.size);
  if (kids.error) return `MP4 moov 结构无效：${kids.error}`;
  if (!kids.boxes.some((x) => x.type === "mvhd") || !kids.boxes.some((x) => x.type === "trak")) return "MP4 moov 缺少 mvhd/trak";
  return null;
}

/** Read back one file reference under <workspace>/artifacts. Returns { ok, rel, ext, evidence } or { ok:false, rel, reason }. */
export function inspectArtifact(workspaceRoot, ref, { sinceMs = 0, budget = { bytes: Infinity }, now = Date.now() } = {}) {
  const loc = locateRef(workspaceRoot, ref);
  if (loc.error) return { ok: false, rel: loc.label, reason: loc.error };
  const { abs, artifactsRoot } = loc;
  let { rel } = loc;
  if (CREDENTIAL_RE.test(rel) || redactSecrets(rel) !== rel) return { ok: false, rel: `artifacts/${HIDDEN}`, reason: "疑似凭据文件，拒绝读取" };
  let st;
  try {
    if (fs.lstatSync(artifactsRoot).isSymbolicLink()) return { ok: false, rel, reason: "artifacts 目录是软链，拒绝核验" };
    st = fs.lstatSync(abs);
  } catch { return { ok: false, rel, reason: "文件不存在" }; }
  if (st.isSymbolicLink()) return { ok: false, rel, reason: "是软链，拒绝核验" };
  if (st.isDirectory()) return { ok: false, rel, reason: "是目录而非文件" };
  if (!st.isFile()) return { ok: false, rel, reason: "不是普通文件" };
  if (st.nlink > 1) return { ok: false, rel, reason: "存在硬链接，拒绝核验" };
  let expectedReal;
  try {
    expectedReal = path.join(fs.realpathSync(artifactsRoot), path.relative(artifactsRoot, abs));
    if (fs.realpathSync(abs) !== expectedReal) return { ok: false, rel, reason: "路径经过软链，拒绝核验" };
  } catch { return { ok: false, rel, reason: "路径无法解析" }; }
  if (st.size === 0) return { ok: false, rel, reason: "文件为空" };
  if (st.size > MAX_FILE_BYTES) return { ok: false, rel, reason: `超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 核验上限，需人工核验` };
  if (sinceMs && st.mtimeMs + MTIME_SKEW_MS < sinceMs) return { ok: false, rel, reason: "文件早于本次任务开始，是旧文件" };
  if (st.mtimeMs > now + FUTURE_SKEW_MS) return { ok: false, rel, reason: "修改时间晚于当前时间，无法确认生成时间" };
  const ext = normExt(extOf(abs));
  const kind = BMFF_EXTS.has(ext) ? "bmff" : TEXT_EXTS.has(ext) ? "text" : HEAD_EXTS.has(ext) ? "head" : null;
  if (!kind) return { ok: false, rel, ext, reason: `.${ext || "无扩展名"} 类型无法程序核验结构`, unverifiable: true };
  if (kind === "text" && st.size > MAX_TEXT_BYTES) return { ok: false, rel, ext, reason: `文本超过 ${MAX_TEXT_BYTES / 1024 / 1024}MB，无法完整核验结构`, unverifiable: true };
  if (st.size > budget.bytes) return { ok: false, rel, reason: "超出单次核验读取总量上限，需人工核验" };
  // A queued check must not accept a file created or changed while waiting.
  if (budget.identities) {
    const identity = [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join("/");
    if (budget.inlineBytes != null) budget.identities.set(abs, identity);
    else if (budget.identities.get(abs) !== identity) return { ok: false, rel, reason: "文件在等待核验时已变更" };
  }
  if (budget.inlineBytes != null) {
    if (st.size > budget.inlineBytes) budget.deferred = true;
    budget.inlineBytes -= st.size;
    return DEFER_DELIVERY; // Metadata pass only. Never double-count reads against the round limit.
  }
  budget.bytes -= st.size;

  let fd;
  try { fd = fs.openSync(abs, OPEN_FLAGS); } catch { return { ok: false, rel, reason: "文件不可读（可能已被替换为软链）" }; }
  try {
    const fst = fs.fstatSync(fd);
    if (!fst.isFile() || fst.ino !== st.ino || fst.dev !== st.dev || fst.nlink > 1 || fst.size !== st.size || fst.mtimeMs !== st.mtimeMs || fst.ctimeMs !== st.ctimeMs) return { ok: false, rel, reason: "文件在核验过程中被替换，拒绝核验" };
    try {
      const again = fs.statSync(abs);
      if (fs.realpathSync(abs) !== expectedReal || again.ino !== fst.ino || again.dev !== fst.dev) return { ok: false, rel, reason: "路径在核验过程中被替换，拒绝核验" };
    } catch { return { ok: false, rel, reason: "路径在核验过程中被替换，拒绝核验" }; }
    const hash = crypto.createHash("sha256");
    const chunk = Buffer.alloc(Math.min(CHUNK, fst.size));
    const keep = kind === "text" ? [] : null;
    let pos = 0;
    while (pos < fst.size) {
      if (budget.deadline && Date.now() > budget.deadline) return { ok: false, rel, reason: "核验超时（单轮时间上限），需人工核验" };
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, fst.size - pos), pos);
      if (n <= 0) break;
      const part = chunk.subarray(0, n);
      hash.update(part);
      if (keep) keep.push(Buffer.from(part));
      pos += n;
    }
    const post = fs.fstatSync(fd);
    if (pos !== fst.size || post.size !== fst.size || post.mtimeMs !== fst.mtimeMs || post.ctimeMs !== fst.ctimeMs) {
      return { ok: false, rel, reason: "文件在核验期间被修改，需重新核验" };
    }
    let structural;
    if (kind === "bmff") structural = checkBmff(fd, fst.size);
    else if (kind === "text") structural = checkStructure(ext, Buffer.concat(keep));
    // Binary formats: head/tail structure bounded by the real size (not a full decode); same fd, unchanged per fstat above.
    else structural = checkBinary(ext, regionView(fd, fst.size));
    if (structural === "UNSUPPORTED") return { ok: false, rel, ext, reason: `.${ext || "无扩展名"} 类型无法程序核验结构`, unverifiable: true };
    if (structural) return { ok: false, rel, ext, reason: structural };
    const digest = hash.digest("hex");
    return { ok: true, rel, ext, size: fst.size, sha256: digest, evidence: `${rel} · ${fst.size} B · sha256:${digest} · mtime ${new Date(fst.mtimeMs).toISOString()}` };
  } catch {
    return { ok: false, rel, reason: "文件不可读" };
  } finally {
    try { fs.closeSync(fd); } catch { /* already closed */ }
  }
}

const capList = (list, what) => (list.length <= MAX_CANDIDATES ? list : [...list.slice(0, MAX_CANDIDATES - 1), `…另有 ${list.length - MAX_CANDIDATES + 1} 项${what}未显示`]);

/**
 * Decide delivery for one run. Only the files that actually exist count; text claims never do.
 * Returns null for plain chat (no explicit file/remote deliverable) unless `force` (goal claims).
 */
export function evaluateDelivery({ requestText, replyText, workspaceRoot, sinceMs = 0, force = false, claim = "", codeProof = null, id, turnId, requestId, now = new Date() }, { inlineBytes, identities } = {}) {
  const req = detectAll(requestText);
  if (!req.required && !force && !codeProof) return null;
  const evidence = [];
  const missing = [];
  const passed = [];
  const budget = { bytes: ROUND_BYTES, inlineBytes, identities, deadline: Date.now() + ROUND_MS };
  // Same file via different spellings (./, %20, #anchor, file://, markdown link + plain path) is checked once.
  const unique = new Map();
  for (const [ref, explicit] of [...req.paths.map((p) => [p, true]), ...allReplyRefs(replyText).map((p) => [p, false])]) {
    const loc = locateRef(workspaceRoot, ref);
    const key = loc.abs || `raw:${ref}`;
    if (!unique.has(key)) unique.set(key, { ref, explicit });
    else if (explicit) unique.get(key).explicit = true;
  }
  const entries = [...unique.values()].sort((a, b) => Number(b.explicit) - Number(a.explicit));
  const truncated = entries.length > MAX_CANDIDATES;
  const selected = entries.slice(0, MAX_CANDIDATES);
  if (inlineBytes != null) {
    for (const { ref } of selected) inspectArtifact(workspaceRoot, ref, { sinceMs, budget, now: now.getTime() });
    if (budget.deferred) return DEFER_DELIVERY;
    delete budget.inlineBytes;
  }
  for (const { ref, explicit } of selected) {
    const r = inspectArtifact(workspaceRoot, ref, { sinceMs, budget, now: now.getTime() });
    if (r.ok) { evidence.push(r.evidence); passed.push(r); continue; }
    // Reply links outside artifacts (e.g. source files) only count against delivery when they look like a requested deliverable.
    const outOfBounds = r.reason === OUT_OF_BOUNDS;
    if (explicit || !outOfBounds || req.types.includes(normExt(extOf(String(ref).replace(/[?#].*$/, ""))))) missing.push(`${r.rel}：${r.reason}`);
  }
  if (truncated) missing.push(`共引用 ${entries.length} 个文件，超过单次核验上限 ${MAX_CANDIDATES} 个，其余 ${entries.length - MAX_CANDIDATES} 个未核验，需人工确认`);
  if (req.wantsFile) {
    if (!req.paths.length && !passed.length) missing.push("回复中未给出可核验的本地文件（artifacts/ 下的路径或 markdown 链接）");
    for (const t of req.types) {
      if (!passed.some((p) => p.ext === t)) missing.push(`缺少已核验的 .${t} 文件`);
    }
  }
  if (req.remote) missing.push("包含非本地交付（网盘/外部平台/发送），无法程序核验，需人工确认");
  if (req.deploy) missing.push("包含发布/上线/部署/接入操作：需人工核验真实入口与线上版本（附带文件读回不能代替）");
  if (req.subjective) missing.push("包含主观质量要求，无法程序核验，需人工确认");
  const seenCond = new Set();
  for (const c of req.conditions) {
    const k = `${c.label}|${c.text}`;
    if (seenCond.has(k)) continue;
    seenCond.add(k);
    missing.push(`附加要求未程序核验（${c.label}）：「${c.text}」，需人工确认`);
  }
  if (force && !req.wantsFile && !req.remote && !req.deploy) missing.push("完成声明没有可程序核验的独立证据（如 artifacts/ 下的产物），需人工核验");
  if (codeProof) {
    const labelMap = { proven: "已证实", unproven: "未证明新行为", failed: "检查失败", tainted: "测试或配置被改", unknown: "待核对" };
    const verdictLabel = labelMap[codeProof.verdict] || codeProof.verdict;
    const detail = `代码改动收据（${verdictLabel}，${codeProof.fileCount} 个文件）：${codeProof.reason}`;
    if (codeProof.verdict === "proven") {
      evidence.push(detail);
      missing.push("代码改动收据仅作为证据参考，需人工复核确认");
    } else {
      missing.push(detail);
    }
  }
  const status = !codeProof && missing.length === 0 && passed.length > 0 && !truncated ? "verified" : "pending";
  const claimNote = claim ? `；模型自述（非独立证据）：${snippet(claim, 160)}` : "";
  const summary = status === "verified"
    ? `已独立读回 ${passed.length} 个产物并核验通过`
    : `待核验：${missing.length} 项未能程序确认${passed.length ? `，${passed.length} 个产物已读回` : ""}${claimNote}`;
  return {
    id: id || `dlv-${crypto.randomBytes(5).toString("hex")}`,
    status,
    summary,
    evidence: capList(evidence, "证据"),
    missing: capList(missing, "缺口"),
    ...(codeProof ? { checks: codeProof } : {}),
    updatedAt: now.toISOString(),
    ...(turnId ? { turnId } : {}),
    ...(requestId ? { requestId } : {}),
  };
}

const CONFIRM_NOTE = "用户确认收件（用户自评）：不等于程序独立核验、已验收或发布授权";
/** Apply a real user's confirm/reject on the current pending/verified item. Returns { ok, status?, error? }. */
export function reviewDelivery(thread, { id, action }, now = new Date()) {
  const d = thread?.delivery;
  if (!d || typeof id !== "string" || !id || d.id !== id) return { ok: false, status: 409, error: "核验项已过期或不存在，请刷新后重试" };
  if (!["confirm", "reject"].includes(action)) return { ok: false, status: 400, error: "action 只能是 confirm 或 reject" };
  const status = action === "confirm" ? "confirmed" : "rejected";
  if (d.status === status && d.reviewedBy === "user" && d.independentlyVerified === false &&
      d.releaseAuthorized === false && typeof d.reviewedAt === "string" && Number.isFinite(Date.parse(d.reviewedAt))) {
    return { ok: true, replayed: true };
  }
  if (!["pending", "verified"].includes(d.status)) return { ok: false, status: 409, error: `该核验项已${d.status === "confirmed" ? "确认" : "退回"}` };
  const at = now.toISOString();
  d.status = status;
  d.updatedAt = at;
  d.reviewedAt = at;
  // A confirmation is the user's own receipt/self-assessment: never program verification, acceptance sign-off or release authority.
  const mark = { reviewedBy: "user", independentlyVerified: false, releaseAuthorized: false, reviewNote: action === "confirm" ? CONFIRM_NOTE : "用户退回" };
  Object.assign(d, mark);
  for (const t of thread.turns || []) if (t.delivery?.id === id) Object.assign(t.delivery, { status: d.status, updatedAt: at, reviewedAt: at, ...mark });
  if (d.goalId && thread.goal?.id === d.goalId && thread.goal.status === "pending_review") {
    // Backward compatible goal.status, but reviewResult says who decided it.
    thread.goal.status = action === "confirm" ? "completed" : "stopped";
    thread.goal.reviewResult = d.status;
    thread.goal.reviewNote = mark.reviewNote;
    thread.goal.updatedAt = at;
    if (action === "confirm") thread.goal.completedAt = at;
  }
  return { ok: true };
}
