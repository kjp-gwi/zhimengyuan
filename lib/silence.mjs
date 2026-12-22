// A heartbeat belongs to the UI only. Never append it to a model conversation.
const interval = 180_000;
const time = value => Date.parse(value) || 0;
function watch(thread, now) {
  const run = thread?.liveRun;
  if (!run || thread.archived) return;
  const key = run.hermesRunId || run.attemptId || run.clientRequestId || run.turnId || run.acceptedAt;
  const reply = Array.isArray(thread.turns) ? thread.turns.at(-1) : null;
  if (run.status === 'completed' && !run.deliveryCheck) {
    // AGY can close a turn before a promised async reply. This is evidence of
    // a pending report only, never proof that an external process is alive.
    if (run.provider !== 'agy' || reply?.role !== 'assistant') return;
    const text = String(reply.content || '').slice(-400);
    if (!/正在后台|后台正在|后台运行中|正在执行最终|完成后.{0,20}(?:汇报|呈报|告知|通知|验收)|正在跑.{0,30}(?:测试|验收)/.test(text)) return;
    const at = time(reply.createdAt) || time(run.completedAt) || now;
    if (now-at >= 900_000) return;
    return {key, async:true, stamp:reply.id || text, at};
  }
  if (!['starting','running','inProgress'].includes(run.status) && !run.deliveryCheck) return;
  const message = Array.isArray(run.items) && run.items.findLast(item=>item?.type==='agentMessage' && typeof item.text==='string' && item.text.trim());
  const stamp = JSON.stringify([message?.id,message?.text,reply?.role==='assistant' && reply.id]);
  const start = time(run.acceptedAt) || time(run.startedAt) || time(run.submittedAt);
  const at = Math.max(start, message ? time(run.lastProgressAt) : 0, reply?.role==='assistant'?time(reply.createdAt):0);
  return {key, stamp, at:at || now};
}

function describe(run, state, now) {
  if (state.async) return '本轮已结束，后台结果待确认';
  if (run.stopRequestedAt) return '已请求停止，正在等执行器确认';
  if (run.deliveryCheck) return '正在核验交付结果';
  if (run.connectionError || run.outcomeUnknown) return '连接异常，执行状态待确认';
  if (run.waitingForSlot || run.stages?.at(-1)?.phase==='queued') return '还在排队';
  if (run.status==='starting') return '仍在等待启动完成';
  const recent = now-time(run.lastProgressAt) < interval;
  if (!recent && now-time(run.checkedAt) >= interval) return '未收到执行器新状态，可能已中断';
  const activity = {commandExecution:'执行命令',fileChange:'修改文件',webSearch:'搜索资料',
    mcpToolCall:'调用工具',toolCall:'调用工具',plan:'更新计划'}[run.items?.at(-1)?.type];
  return (recent ? '近期有执行记录' : '执行器显示运行中，暂无新步骤') +
    (activity ? '，最近一步是'+activity : '');
}

export function createReports(lookup, emit) {
  const pending = new Map();
  function observe(thread, id=thread?.id) {
    const now = Date.now(), old = pending.get(id), state = watch(thread,now);
    if (state && old && state.key===old.key && state.stamp===old.stamp && state.async===old.async) return;
    if (old) {
      clearTimeout(old.timer);
      pending.delete(id);
      if (old.report) emit({id,clear:true});
    }
    if (!state) return;
    if (old || state.at>now) state.at=now;
    const check = () => {
      if (pending.get(id)!==state) return;
      let latest;
      try {
        latest = lookup(id);
      } catch (error) {
        console.warn('[task.report] read failed',error.code || error.name);
        pending.delete(id);
        emit({id,clear:true});
        return;
      }
      observe(latest,id);
      if (pending.get(id)!==state) return;
      const when = Date.now();
      const minutes = Math.floor((when-state.at)/60000);
      if (minutes>=3) {
        state.report = {id,title:String(latest.title || id).slice(0,32),at:when,
          text:minutes+' 分钟没有新回复 · '+describe(latest.liveRun,state,when)};
        emit(state.report);
      }
      state.timer=setTimeout(check,minutes>=3 ? interval : state.at+interval-when).unref();
    };
    pending.set(id,state);
    state.timer=setTimeout(check,Math.max(0,state.at+interval-now)).unref();
  }
  return {observe,current:()=>Array.from(pending.values(),s=>s.report).filter(Boolean)};
}
