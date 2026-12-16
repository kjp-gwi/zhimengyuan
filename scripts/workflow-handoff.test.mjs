import assert from "node:assert/strict";
import { test } from "node:test";
import { looksLikeLargeTask, planWorthSuggesting, buildWorkflowHandoffTask } from "../lib/workflow-handoff.mjs";

test("small chat is not a large task", () => {
  assert.equal(looksLikeLargeTask("你好"), false);
  assert.equal(looksLikeLargeTask("帮我解释一下这个报错是什么意思，谢谢"), false);
  assert.equal(looksLikeLargeTask("把 README 里的错别字改一下，然后提交"), false);
});

test("numbered list / long text / sequencing words count as large", () => {
  assert.equal(looksLikeLargeTask("请完成：\n1. 设计数据库表\n2. 写后端接口\n3. 写前端页面\n4. 补测试"), true);
  assert.equal(looksLikeLargeTask("x".repeat(400)), true);
  assert.equal(looksLikeLargeTask("先调研三个开源方案的优缺点，然后挑一个最合适的写原型，接着补上单元测试和集成测试，最后整理成文档发给我看看效果"), true);
});

test("plan worth suggesting", () => {
  assert.equal(planWorthSuggesting([]), false);
  assert.equal(planWorthSuggesting([{ providerId: "codex" }]), false);
  assert.equal(planWorthSuggesting([{ providerId: "codex" }, { providerId: "codex" }]), false);
  assert.equal(planWorthSuggesting([{ providerId: "codex" }, { providerId: "claude" }]), true);
  assert.equal(planWorthSuggesting([{ providerId: "codex" }, { providerId: "codex" }, { providerId: "codex" }]), true);
});

test("handoff task carries note + recent user/assistant turns, skips system, truncates", () => {
  const thread = { title: "改登录页", turns: [
    { role: "user", content: "旧消息" },
    { role: "system", content: "切换摘要" },
    { role: "assistant", provider: "codex", model: "gpt", content: "a".repeat(2000) },
    { role: "user", content: "再加个验证码" },
  ] };
  const task = buildWorkflowHandoffTask(thread, "顺便补测试", { maxTurns: 2 });
  assert.match(task, /^顺便补测试/);
  assert.match(task, /「改登录页」/);
  assert.match(task, /最近 2 条/);
  assert.match(task, /\[codex\/gpt\]/);
  assert.match(task, /已截断/);
  assert.match(task, /再加个验证码/);
  assert.doesNotMatch(task, /旧消息|切换摘要/);
  assert.match(buildWorkflowHandoffTask(thread, ""), /^请接手并完成/);
  assert.ok(buildWorkflowHandoffTask({ turns: [{ role: "user", content: "z".repeat(50000) }] }, "", { perTurn: 100000, total: 1000 }).length < 1300);
});
