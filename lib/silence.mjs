// A heartbeat belongs to the UI only. Never append it to a model conversation.
const interval = 180_000;
const time = value => Date.parse(value) || 0;
// Only the current attempt can own a pending delivery. A review of an
// earlier answer must never decide the outcome of a newer turn.
export function waiting(thread) {
  const run = thread?.liveRun, reply = thread?.turns?.at(-1);
  if (thread?.archived || run?.status !== 'completed' || run.deliveryCheck || reply?.role !== 'assistant') return;
  const delivery = thread.delivery;
  const review = delivery && (!delivery.requestId || delivery.requestId === run.clientRequestId) &&
    (!delivery.turnId || delivery.turnId === run.turnId || delivery.turnId === reply.id) ? delivery.status : undefined;
  if (['verified','confirmed','rejected'].includes(review)) return;
  const text = String(reply.content || '').slice(-1600);
  const promise = /正在后台|后台正在|后台运行中|在后台执行|后台施工|正在执行最终|完成后.{0,36}(?:汇报|呈报|告知|通知|验收|唤醒)|正在跑.{0,30}(?:测试|验收)/.test(text);
  const asyncReply = String(reply.id || '').startsWith('async-');
  const prior = asyncReply && thread.turns.findLast(t=>t.id===run.turnId);
  const continuing = prior && /后台|完成后/.test(prior.content) && /仍在|继续执行|正在|等待回执|尚未结束/.test(text);
  if (/已取消|已终止|执行失败|已中断|验收通过|已验收并上线/.test(text.slice(-240)) && !/继续执行|重新启动|重新提交/.test(text.slice(-240))) return;
  if (promise || continuing) return 'background';
  if (review==='pending' || /(?:施工|开发|编码|测试)(?:已)?完成.{0,30}(?:等待验收|待验收|正在验收)/.test(text) || (asyncReply && /等待验收|待验收|正在验收/.test(text))) return 'review';
}

function watch(thread, now) {
  const run = thread?.liveRun;
  if (!run || thread.archived) return;
  const key = run.hermesRunId || run.attemptId || run.clientRequestId || run.turnId || run.acceptedAt;
  const reply = Array.isArray(thread.turns) ? thread.turns.at(-1) : null;
  if (run.status === 'completed' && !run.deliveryCheck) {
    const kind = waiting(thread);
    if (!kind) return;
    const at = time(reply.createdAt) || time(run.completedAt) || now;
    return {key, async:kind, stamp:reply.id || reply.content, at,
      session:run.threadId || thread.nativeSessions?.agy, since:String(reply.id || '').startsWith('async-') ? at : time(run.acceptedAt) || at};
  }
  if (!['starting','running','inProgress'].includes(run.status) && !run.deliveryCheck) return;
  const message = Array.isArray(run.items) && run.items.findLast(item=>item?.type==='agentMessage' && typeof item.text==='string' && item.text.trim());
  const stamp = JSON.stringify([message?.id,message?.text,reply?.role==='assistant' && reply.id]);
  const start = time(run.acceptedAt) || time(run.startedAt) || time(run.submittedAt);
  const at = Math.max(start, message ? time(run.lastProgressAt) : 0, reply?.role==='assistant'?time(reply.createdAt):0);
  return {key, stamp, at:at || now};
}

function describe(run, state, now) {
  if (state.async==='review') return '本轮已结束，交付待验收';
  if (state.signal==='running' && now-state.signalAt<10000) return '主轮已结束，后台 Codex 进程仍在运行';
  if (state.signal==='exited') return '后台进程已退出，结果和验收待确认';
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
        state.timer=setTimeout(check,10000).unref();
        return;
      }
      observe(latest,id);
      if (pending.get(id)!==state) return;
      if (state.stopped) return;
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
  // A trusted local observer can report a worker exit without waiting for
  // the next reminder. Never accept process status from a browser or a reply.
  function signal(session, status, at) {
    if (!['running','exited','interrupted'].includes(status) || !session || !Number.isFinite(at)) return;
    for (const [id,state] of pending) {
      if (state.async!=='background' || state.session!==session || at<state.since || state.stopped ||
          at<=(state.signalAt || 0)) continue;
      if (status==='running') {
        state.signalAt=at;
        state.signal=status;
        continue;
      }
      const latest=lookup(id);
      observe(latest,id);
      if (pending.get(id)!==state) continue;
      state.signalAt=at;
      state.signal=status;
      if (status==='interrupted') {
        state.stopped=true;
        clearTimeout(state.timer);
      }
      state.report={id,title:String(latest.title || id).slice(0,32),at:Date.now(),
        text:state.stopped ? '后台会话已中断，未收到完成回执' : describe(latest.liveRun,state,Date.now())};
      emit(state.report);
    }
  }
  return {observe,signal,current:()=>Array.from(pending.values(),s=>s.report).filter(Boolean)};
}
