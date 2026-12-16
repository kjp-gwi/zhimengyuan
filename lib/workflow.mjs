// Degraded fallback only: routing is owned by the Hermes orchestrator (hermes-orchestrator.service).
const WORKFLOW_RULES = [
  { pattern: /前端|frontend|ui|界面|组件|css|html|页面|样式|布局|react|vue|svelte/i, role: "frontend", providers: ["claude", "agy"] },
  { pattern: /后端|backend|api|接口|服务|数据库|sql|migration|server/i, role: "backend", providers: ["codex", "claude"] },
  { pattern: /代码|code|实现|编写|开发|function|class|模块|逻辑/i, role: "coding", providers: ["codex"] },
  { pattern: /测试|test|单元测试|e2e|集成测试|qa/i, role: "testing", providers: ["codex", "claude"] },
  { pattern: /审查|review|检查|校验|优化|重构|refactor/i, role: "review", providers: ["claude", "agy"] },
  { pattern: /文档|doc|readme|说明|注释|comment/i, role: "docs", providers: ["agy", "claude"] },
  { pattern: /部署|deploy|ci|cd|docker|运维|devops/i, role: "devops", providers: ["codex", "claude"] },
  { pattern: /设计|design|架构|方案|规划|plan/i, role: "planning", providers: ["claude", "agy"] },
];

const ROLE_LABELS = {
  frontend: "前端开发",
  backend: "后端开发",
  coding: "代码编写",
  testing: "测试",
  review: "代码审查",
  docs: "文档编写",
  devops: "部署运维",
  planning: "方案设计",
};

const SIMPLE_QA_PREFIX_RE = /^(什么是|什么叫|如何|怎么|怎样|为什么|请问|解释|介绍一下|对比一下|区别|翻译|总结一下|帮我解释|能不能|可以吗|是不是|是否|what\s+is|how\s+to|why\s+|explain\s+)/i;
const COMPLEX_EXEC_RE = /(实现|编写|开发|修复|重构|部署|改造|搭建|迁移|创建|新建|集成|优化|排查|调试|测试|拆分|工作流|多阶段|端到端|implement|build|refactor|deploy|migrate|fix\s+bug)/i;

const CONDITIONAL_GOAL_MARKER_RE = /(?:如果|若|当|一旦|请在)[^\n。！？!?]{0,24}\[GOAL_DONE\]/i;

/** Extracts structured goal verdict JSON (`{"goal_done": true|false, "evidence": "..."}`) if present. */
export function parseGoalVerdict(replyText) {
  const text = String(replyText || "");
  if (!text.trim()) return { done: false, structured: false, evidence: "" };
  const matches = [...text.matchAll(/\{[^{}]*"goal_done"\s*:\s*(true|false)[^{}]*\}/gi)];
  if (matches.length) {
    const last = matches[matches.length - 1][0];
    try {
      const obj = JSON.parse(last);
      if (typeof obj.goal_done === "boolean") {
        return {
          done: obj.goal_done,
          structured: true,
          evidence: String(obj.evidence || "").trim().slice(0, 500),
        };
      }
    } catch { /* fall through */ }
  }
  return { done: false, structured: false, evidence: "" };
}

export function isGoalCompletedReply(replyText) {
  const text = String(replyText || "");
  if (!text.trim()) return false;
  const verdict = parseGoalVerdict(text);
  if (verdict.structured) return verdict.done;
  if (/\[GOAL_DONE\]/i.test(text)) {
    // Reject echoed prompt instructions ("若目标已完全闭环，请输出 [GOAL_DONE]").
    const stripped = text.replace(CONDITIONAL_GOAL_MARKER_RE, "");
    if (/\[GOAL_DONE\]/i.test(stripped)) return true;
  }
  const positiveRe = /目标已达成|已全部完成并验证/;
  const negationRe = /(?:未|尚未|没有|并未|并非|不是|不能|无法|还没|仍未|暂未|不满足|尚未达到|未达到|远未|如果|若|当)/;
  const clauses = text.split(/[\r\n。！？!?；;]+/);
  const suffixNegationRe = /(?:但|但是|然而|不过|其实|实际)?[^。]*?(?:未|尚未|没有|并未|并非|不是|无法|还没|仍未|暂未|失败|吗|么)/;
  for (const clause of clauses) {
    const match = positiveRe.exec(clause);
    if (!match) continue;
    const prefix = clause.slice(0, match.index);
    const suffix = clause.slice(match.index + match[0].length);
    if (!negationRe.test(prefix) && !suffixNegationRe.test(suffix)) return true;
  }
  return false;
}

/** A model's completion claim (structured verdict, [GOAL_DONE] or prose). A claim is never delivery evidence by itself. */
export function detectCompletionClaim(replyText) {
  const verdict = parseGoalVerdict(replyText);
  // An echoed prompt template ("<简短验证证据>") is not a claim.
  if (verdict.structured && /^<[^>]*>$/.test(verdict.evidence)) return { claimed: false, evidence: "" };
  const claimed = verdict.structured ? verdict.done : isGoalCompletedReply(replyText);
  return { claimed, evidence: verdict.evidence };
}

export function isSimpleQA(taskDescription) {
  const text = String(taskDescription || "").trim();
  if (!text || text.length > 180) return false;
  if (COMPLEX_EXEC_RE.test(text)) return false;
  if (SIMPLE_QA_PREFIX_RE.test(text)) return true;
  if (/[?？]\s*$/.test(text) && text.length <= 120) return true;
  return false;
}

const CODE_PRODUCING_ROLES = new Set(["coding", "frontend", "backend"]);

export function analyzeTask(taskDescription, providersList = []) {
  if (isSimpleQA(taskDescription)) {
    const pm = providersList.find((p) => p.id === "agy") || providersList.find((p) => p.id === "claude") || providersList[0];
    const pid = pm?.id || "agy";
    return [{
      id: "step-1",
      order: 1,
      role: "direct_qa",
      label: "直接问答",
      providerId: pid,
      providerName: pm?.name || pid,
      modelId: pm?.defaultModel || "unknown",
      status: "pending",
    }];
  }

  const matched = [];
  for (const rule of WORKFLOW_RULES) {
    if (rule.pattern.test(taskDescription)) {
      matched.push({ role: rule.role, label: ROLE_LABELS[rule.role], suggestedProviders: rule.providers });
    }
  }
  if (matched.length === 0) matched.push({ role: "coding", label: ROLE_LABELS.coding, suggestedProviders: ["codex"] });
  const hasCodeRole = matched.some((m) => CODE_PRODUCING_ROLES.has(m.role));
  if (hasCodeRole && !matched.some((m) => m.role === "review")) {
    matched.push({ role: "review", label: ROLE_LABELS.review, suggestedProviders: ["claude", "agy"] });
  }

  return matched.map((m, i) => {
    const pid = m.suggestedProviders[0];
    const pm = providersList.find((p) => p.id === pid) || providersList[0];
    return {
      id: `step-${i + 1}`,
      order: i + 1,
      role: m.role,
      label: m.label,
      providerId: pid,
      providerName: pm?.name || pid,
      modelId: pm?.defaultModel || "unknown",
      status: "pending",
    };
  });
}
