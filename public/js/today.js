import {classifyThreadStatus, STATUS_LABELS} from "./thread-status.js";
import {runProgress} from "./task-controls.js";
import {canTry, trialDraft, trialUses} from "./trials.js";
import { getLocale, t } from "./i18n.js";
// The workday panel creates drafts only. Sending remains in the ordinary composer.
export function initToday({api,selectThread,threadId,insertDraft,closeMenu,openInsights,prepareOpen,trialContext,showSource}){
  const dlg=document.getElementById("workday"), root=dlg.querySelector(".wd-body");
  const msg=dlg.querySelector("[role=status]");
  let data,loading=false,section="now",origin,refreshTimer,handoff;
  const el=(tag,s,cls)=>{
    const n=document.createElement(tag);
    if(s!=null)n.textContent=s;
    if(cls)n.className=cls;
    return n;
  };
  const button=(name,fn,cls="")=>{
    const b=el("button",name,cls);b.type="button";b.onclick=fn;return b;
  };
  const stamp=t=>t?new Date(t).toLocaleString(getLocale(),{timeZone:"Asia/Shanghai",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false}):"未知";
  const flag=v=>v===true?"正常":v===false?"异常":"未知或过期";
  const tUI=t;
  const label={running:"执行中",unknown:"待核对",review:"待决定",paused:"暂停",closed:"已结束跟踪",waiting:"等外部",idle:"无执行",verified:"已核验",confirmed:"已收件",pending:"待验收",rejected:"已退回"};
  const modes={command:"指令",continuous:"持续",proactive:"主动",managed:"托管"};
  const literal=(tag,s)=>{
    const n=el(tag,s);n.dataset.i18nIgnore='';return n;
  };
  function card(title,details,warn=false,parent=root,userData=false){
    const c=el("article",null,"wd-card"+(warn?" wd-warning":""));
    const heading=el("h4");heading.append((userData?literal:el)("span",title));c.append(heading);
    if(details)c.append((userData?literal:el)("p",details));parent.append(c);return c;
  }
  function append(s){dlg.close();insertDraft(s);}
  function visit(id){dlg.close();selectThread(id);}
  function field(form,tag,id,title,value,options,literalOptions=false){
    const wrap=el("div"),l=el("label",title),n=el(tag);l.htmlFor=n.id="wd-"+id;n.name=id;
    if(options)for(const [v,t] of options){const option=new Option(t,v);if(literalOptions)option.dataset.i18nIgnore="";n.add(option);}
    if(value!=null)n.value=value;
    wrap.append(l,n);form.append(wrap);return n;
  }
  async function fetchPage(payload,automatic=false){
    if(loading)return;
    loading=true;
    if(!automatic)root.inert=true;
    if(!data)msg.textContent="";
    try{
      data=await api("/api/today",payload?{method:"POST",headers:{"Content-Type":"application/json","X-Workday":"1"},
        body:JSON.stringify({...payload,rev:data.rev})}:{});
      if(payload?.action==="save")section="track";
      const scroll=root.scrollTop;
      render();
      if(automatic)root.scrollTop=scroll;
      if(!automatic)msg.textContent=(payload?"已保存 · ":"更新于 ")+stamp(data.at)+" · 北京时间";
      else if(msg.textContent.includes(t("请刷新核对")))msg.textContent="已恢复更新 · "+stamp(data.at)+" · 北京时间";
    }catch(e){
      msg.textContent=e.message+"。如结果未知，请刷新核对。";
    }finally{
      loading=false;root.inert=false;
      if(payload?.action==="schedule" && dlg.open)root.querySelector(".wd-schedule button[type=submit]")?.focus();
    }
  }
  let decisionLimit=3;
  function showAll(){
    const {stats,outcomes,focus,threads,jobs}=data;
    const head=el("div",null,"wd-counts");
    const waiting=jobs.filter(j=>j.state==="waiting");
    for(const [n,s,go] of [[focus.length,"决策提示","now"],[stats.active,"执行中","now"],[waiting.length,"等外部","track"],[jobs.filter(j=>j.overdue).length,"到期跟踪","track"]]){
      const b=button(s,()=>{section=go;render()});b.prepend(el("strong",n));head.append(b);
    }
    root.append(head);
    const alerts=jobs.filter(j=>j.state!=="closed"&&(j.alerts.length || j.overdue));
    for(const j of alerts)card(j.title,[...new Set([...(j.overdue?["已到最晚行动时间"]:[]),...j.alerts])].join(" · "),true,root,true).append(button("查看跟踪",()=>{section="track";render()}));
    if(data.operationalAlerts?.length){
      const c=card("运行环境需核对",null,true);
      const list=el("ul");
      for(const line of data.operationalAlerts)list.append(el("li",line));
      c.append(list,button("查看三实例",()=>{section="ops";render()}));
    }
    if(data.ideas.length){
      card("有 "+data.ideas.length+" 组工作可能在重复","排除重试、引用和必要确认后，再决定是否值得复用。").append(button("以后不要让我重复处理",()=>{section="ideas";render();}));
    }
    root.append(el("h3","交付与决策"));
    if(focus.length>=5){
      card("待拍板已达 "+focus.length+" 件（建议上限 5 件）","注意力是当前瓶颈：建议先清理已有交付与决策，再派发新的后台任务。",true,root,true);
    }
    root.append(el("p","最近交付中，机器核验 "+outcomes.machineVerified+" 项，仅人工收件 "+outcomes.manualOnly+" 项。发布和业务完成需按原系统取证。"));
    if(!focus.length)root.append(el("p","当前未归档对话暂无待决定提示。"));
    const decisions=el("div");
    root.append(decisions);
    let shown=0;
    function appendDecisions(){
      for(const a of focus.slice(shown,decisionLimit)){
        card(a.title,a.reason,false,decisions,true).append(button("打开原对话",()=>visit(a.threadId)));
        shown++;
      }
    }
    appendDecisions();
    if(shown<focus.length){
      const more=button("查看更多决策",()=>{
        const start=shown;
        decisionLimit+=10;
        appendDecisions();
        if(shown===focus.length) more.remove();
        decisions.children[start]?.querySelector("button")?.focus();
      });
      root.append(more);
    }
    root.append(el("h3","执行与异常"));
    const active=threads.filter(x=>["running","unknown","paused"].includes(x.state));
    for(const t of active)card(t.title,null,t.state==="unknown",root,true).append(el("p",label[t.state]),button("查看原任务",()=>visit(t.id)));
    if(!active.length)root.append(el("p","没有检测到执行中、暂停或结果未知的对话。"));
    const ledger=data.ledger||{byProvider:{},dueReview:[],dueCount:0};
    root.append(el("h3","结局账本与个人考卷"));
    const provLines=Object.entries(ledger.byProvider||{}).map(([p,s])=>p+"：已记 "+s.total+" 件，返工率 "+s.reworkRate+"%");
    const lCard=card("14 天结局账本",provLines.length?provLines.join(" · "):"尚无已登记结局；交付满 14 天后可在此记录仍成立、已返工或已回退。");
    lCard.append(button("导出个人考卷 JSON",async()=>{
      try{
        const exam=await api("/api/exam/export");
        const blob=new Blob([JSON.stringify(exam,null,2)],{type:"application/json"});
        const a=document.createElement("a");a.href=URL.createObjectURL(blob);
        a.download="zhimengyuan-exam-"+new Date().toISOString().slice(0,10)+".json";a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),1000);
        msg.textContent="已导出个人考卷（共 "+exam.count+" 题）";
      }catch(e){msg.textContent=e.message||"导出失败";}
    }));
    for(const item of (ledger.dueReview||[]).slice(0,5)){
      const dc=card(item.title,"已交付 "+item.ageDays+" 天 · "+(item.provider||"unknown")+(item.summary?" · "+item.summary:""),false,root,true);
      const mark=(status,lbl)=>button(lbl,async()=>{
        try{
          await api("/api/threads/"+encodeURIComponent(item.threadId)+"/outcome",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({deliveryId:item.deliveryId,status})});
          fetchPage();
        }catch(e){msg.textContent=e.message||"登记失败";}
      });
      dc.append(mark("held","仍成立"),mark("reworked","已返工"),mark("reverted","已回退"),button("打开原对话",()=>visit(item.threadId)));
    }
  }
  function edit(j){
    root.replaceChildren(el("h3",j?"编辑跟踪":"跟踪一件工作"));root.lastChild.id="wd-edit";
    const f=el("form",null,"wd-form");f.setAttribute("aria-labelledby","wd-edit");
    const t=field(f,"select","thread","关联对话",j?.id||threadId()||data.threads[0]?.id,data.threads.map(t=>[t.id,t.title]),true);
    t.disabled=!!j;t.required=true;
    const mode=field(f,"select","mode","跟踪方式",j?.mode||"continuous",Object.entries(modes));
    const hint=el("p");f.append(hint);
    mode.onchange=()=>{hint.textContent={command:"只在你点核对时检查。",continuous:"定时读取原任务进度，继续执行由原对话的目标功能控制。",proactive:"同步检查任务进度、系统异常和硬期限。",managed:"在主动检查基础上，需处理时自动备好核对草稿。不会提交、催办或代签。"}[mode.value];};
    mode.onchange();
    const owner=field(f,"input","owner","责任人（仅个人备注）",j?.owner||"本人");owner.required=true;owner.maxLength=36;
    const next=field(f,"input","next","下一步要核对什么",j?.next||"");next.required=true;next.maxLength=180;
    const wait=field(f,"select","wait","当前依赖",j?.waiting?"yes":"no",[["no","内部推进"],["yes","等待外部回应"]]);
    const interval=field(f,"select","minutes","检查间隔",String(j?.minutes||60),[5,15,60,240,1440].map(n=>[n,n+" 分钟"]));
    const due=field(f,"input","due","最晚行动时间（北京时间，可选）");due.type="datetime-local";
    if(j?.due)due.value=new Date(j.due+28800000).toISOString().slice(0,16);
    const save=el("button","保存跟踪","wd-primary");save.type="submit";
    f.append(save,button("取消",render));root.append(f);
    f.onsubmit=e=>{e.preventDefault();fetchPage({action:"save",id:t.value,mode:mode.value,next:next.value,owner:owner.value,waiting:wait.value==="yes",minutes:Number(interval.value),due:due.value?Date.parse(due.value+"+08:00"):null});};
    root.scrollTop=0;next.focus();
  }
  function showDesk(){
    const {threads,workspace}=trialContext();
    if(!workspace) return root.append(el("p","请先选择工作区。"));
    const scope=threads.filter(t=>t.workspaceId===workspace && !t.archived);
    const waiting=t=>t.queuedTurns?.length || t.queueBlockReason || t.liveRun?.waitingForSlot;
    const verify=t=>["unknown","interrupted","failed","paused","waiting"].includes(classifyThreadStatus(t));
    const views=[["需接手",verify],["在排队",waiting],["待验收",t=>["review","rejected"].includes(classifyThreadStatus(t))],
      ["当前对话",t=>t.id===threadId()],["全部",()=>true]];
    const key="desk:"+location.pathname+":"+workspace;
    let saved;
    try{saved=localStorage.getItem(key);}catch{/* Filtering still works with browser storage disabled. */}
    const filter=field(root,"select","desk","本工作区 · 查看现场",views.some(([v])=>v===saved)?saved:views[0][0],
      views.map(([v,test])=>[v,v+" · "+scope.filter(test).length]));
    const wsMeta=(data?.workspaces||[]).find(w=>w.id===workspace)||{id:workspace,checkCommand:"",verifyRedGreen:true};
    const cfg=el("details");
    cfg.append(el("summary",wsMeta.checkCommand?"代码检查命令：已配置":"代码检查命令：未配置（点此设置）"));
    const cfgForm=el("form",null,"wd-form");
    const cmdIn=field(cfgForm,"input","check-cmd","检查命令（留空则不自动跑检查）",wsMeta.checkCommand);
    cmdIn.placeholder="例如：npm test";cmdIn.maxLength=300;
    const rgWrap=el("div"),rgIn=el("input"),rgLab=el("label"," 启用旧代码红绿对照（较慢但可证实新测试）");
    rgIn.type="checkbox";rgIn.checked=wsMeta.verifyRedGreen!==false;rgLab.prepend(rgIn);rgWrap.append(rgLab);cfgForm.append(rgWrap);
    const saveCmd=el("button","保存检查命令","wd-primary");saveCmd.type="submit";cfgForm.append(saveCmd);
    cfgForm.append(button("投影固定决定到 AGENTS.md",async()=>{
      try{
        const res=await api("/api/decisions/project",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({workspaceId:workspace,targets:["AGENTS.md"]})});
        msg.textContent="已投影 "+res.count+" 条有效固定决定到 AGENTS.md";
      }catch(e){msg.textContent=e.message||"投影失败";}
    }));
    cfgForm.onsubmit=async e=>{
      e.preventDefault();saveCmd.disabled=true;
      try{
        const res=await api("/api/workspaces/"+encodeURIComponent(workspace)+"/check-command",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({checkCommand:cmdIn.value,verifyRedGreen:rgIn.checked})});
        wsMeta.checkCommand=res.workspace?.checkCommand||"";wsMeta.verifyRedGreen=res.workspace?.verifyRedGreen!==false;
        cfg.querySelector("summary").textContent=wsMeta.checkCommand?"代码检查命令：已配置":"代码检查命令：未配置（点此设置）";
        msg.textContent=wsMeta.checkCommand?"已保存工作区检查命令":"已清空工作区检查命令";
      }catch(err){msg.textContent=err.message||"保存失败";}finally{saveCmd.disabled=false;}
    };
    cfg.append(cfgForm);root.append(cfg);
    const list=el("div");
    root.append(el("p","按打开时的状态显示，查看不会重派任务。不同对话可能修改同一文件，请先核对范围。"),list);
    const renderList=()=>{
      const rows=scope.filter(views.find(([v])=>v===filter.value)[1]);
      list.replaceChildren();
      if(!rows.length)list.append(el("p","此视图暂无对话。"));
      let shown=0;
      const more=button("查看更多",appendRows);
      function appendRows(){
        for(const t of rows.slice(shown,shown+10)){
          const run=t.liveRun, delivery=t.delivery, queue=t.queuedTurns||[];
          const reason=t.queueBlockReason || (run?.waitingForSlot?"等待可用执行器":run ? runProgress(t).label : "");
          const current=classifyThreadStatus(t);
          const c=card(t.title,[STATUS_LABELS[current],reason!==STATUS_LABELS[current] && reason,stamp(t.updatedAt)].filter(Boolean).join(" · "),verify(t),list,true);
          if(current==="unknown") c.append(el("p","先在原对话核对原任务，确认外部结果前不要重发。"));
          const last=run?.stages?.findLast(s=>s.status==="completed");
          if(last)c.append(literal("p","最后完成的阶段 · "+last.label));
          if(run?.attemptId)c.append(literal("p","尝试编号 · "+run.attemptId));
          if(delivery){
            const proofTag=delivery.checks?["代码收据",({proven:"已证实",unproven:"未证明",failed:"检查失败",tainted:"⚠ 测试或配置被改",unknown:"待核对"})[delivery.checks.verdict]||delivery.checks.verdict,delivery.checks.fileCount+" 个文件"].join(" · "):"";
            c.append(literal("p",["最近交付",label[delivery.status]||"待核对",proofTag,delivery.summary,...(delivery.missing||[])].filter(Boolean).join(" · ")));
          }
          if(queue.length){
            const chain=el("details");
            chain.append(el("summary","查看等待顺序 · "+queue.length+" 条"));
            queue.forEach((q,i)=>chain.append(literal("p",(i+1)+". "+(q.steerUncertain?"引导结果待核对":i?"等第 "+i+" 条结束":reason||"等待领取")+" · "+String(q.content||"").slice(0,100))));
            c.append(chain);
          }
          c.append(button("回到现场",()=>visit(t.id)));
          if(delivery?.turnId)c.append(button("定位交付",()=>showSource(t.id,delivery.turnId)));
          if(t.id===threadId())c.append(button("查看代码变更",()=>{dlg.close();document.getElementById("header-diff-btn").click();}));
          shown++;
        }
        if(shown<rows.length)list.append(more); else more.remove();
      }
      appendRows();
    };
    filter.onchange=()=>{
      try{localStorage.setItem(key,filter.value);}catch{msg.textContent="视图仅在本次打开期间生效。";}
      renderList();
    };
    renderList();
  }
  function showTrack(){
    root.append(button("＋ 添加跟踪",()=>edit(null),"wd-primary"),el("p","跟踪只读原任务和已授权汇总。暂停跟踪不会停止原任务。结果未知时先对账。"));
    for(const j of data.jobs){
      const act=action=>fetchPage({action,id:j.id});
      const c=card(j.title,null,j.overdue,root,true);
      c.querySelector("h4").append(el("span"," · "+label[j.state]));
      const details=el("p");details.append(el("span",modes[j.mode]+" · "),literal("span",j.owner+" · "+j.next));c.append(details);
      c.append(el("p","上次 "+stamp(j.last)+" · 下次 "+(j.checkAt?stamp(j.checkAt):"不自动检查")+(j.due?" · 最晚 "+stamp(j.due):"")));
      if(j.alerts.length&&j.state!=="closed")c.append(literal("p",j.alerts.join(" · ")));
      c.append(button("原对话",()=>visit(j.id)));
      if(j.state==="closed")continue;
      const unknown=j.originalUnknown||j.state==="unknown"||(j.state==="paused"&&j.beforePause==="unknown");
      if(j.originalHeld)c.append(el("p","原任务暂停或取消。此处仅能结束跟踪，不会恢复原任务。"));
      if(j.originalUnknown)c.append(el("p","原任务结果未知，先从原系统核对，禁止重复提交。"));
      if(j.state==="paused"&&!unknown&&!j.originalHeld)c.append(button("恢复跟踪",()=>act("resume")));
      if(j.state!=="paused")c.append(button("暂停跟踪",()=>act("pause")));
      if(!unknown && !j.originalHeld && j.state!=="paused")c.append(button("立即核对",()=>act("check")),button("编辑",()=>edit(j)));
      if(j.draft)c.append(button("核对草稿",()=>{dlg.close();selectThread(j.id);if(threadId()===j.id)insertDraft(j.draft);}));
      {
        const box=el("details"),f=el("form");box.append(el("summary",unknown?"登记对账并结束跟踪":"结束跟踪"));
        const name="note"+data.jobs.indexOf(j);
        const note=field(f,"input",name,"请记录核对依据，勿填敏感信息");note.required=true;note.maxLength=180;
        const b=el("button","仅结束跟踪");b.type="submit";f.append(b);
        f.onsubmit=e=>{e.preventDefault();fetchPage({id:j.id,action:unknown?"reconcile":"close",note:note.value});};
        box.append(f);c.append(box);
      }
    }
    const log=el("details");log.append(el("summary","最近跟踪记录"));
    const titles=new Map(data.jobs.map(j=>[j.id,j.title]));
    for(const item of data.log)log.append(literal("p",[stamp(item.at),titles.get(item.id),({save:"保存",check:"检查",close:"结束",pause:"暂停",resume:"恢复",reconcile:"已登记对账"})[item.action],label[item.note]||item.note].filter(Boolean).join(" · ")));
    root.append(log);
  }
  function showOps(){
    const f=data.facts;
    root.append(el("p","每两分钟独立采集。采集时间 "+stamp(f.at)+"。超过十二分钟的节点标记为未知。"));
    const h=f.hermes,a=f.audit;
    card("Hermes 编排器",h?"v"+h.version+" · 执行 "+h.live+" 项 · 优先分配保留额度 "+h.reserve+"%":"无近期回执",!h);
    card("全栈巡检 · "+flag(a?.ok),a?[stamp(a.at),"版本差异 "+a.drift+" 项",...a.failed].join(" · "):"暂无当日有效结果",!a?.ok||a?.drift);
    const m=f.monitor;
    const health=card("个人助手与自动恢复",stamp(m?.at),!m||!m.gateway||!m.ownership||m.failed||m.pending||m.issues);
    if(m){
      const list=el("ul");
      for(const line of ["网关与心跳 · "+flag(m.gateway),"数据库属主 · "+flag(m.ownership),
        "启用的定时任务 · "+m.jobs+" · 异常 "+m.failed,"巡检异常项 · "+m.issues]){
        list.append(el("li",line));
      }
      health.append(list);
      if(m.pending)health.append(el("p","执行器正在等待恢复核验"));
    }else health.append(el("p","暂无近期巡检回执"));
    for(const n of f.nodes){
      const c=card(n.name+" · "+flag(n.ok),["WebUI "+(n.version||"未知"),stamp(n.at)].filter(Boolean).join(" · "),!n.ok||!n.backup);
      c.append(el("p","最近快照 "+stamp(n.backupAt)+" · "+flag(n.backup)));
      const details=el("details");details.append(el("summary","服务与版本"));
      for(const s of n.services)details.append(el("p",s.id+" · "+flag(s.ok)));
      details.append(el("p","服务端摘要 "+(n.build||"未知")));c.append(details);
    }
  }
  const choiceName={accept:"采纳",reject:"否决",withdraw:"撤销决定"};
  function decision(item,c){
    const latest=data.decisions.find(x=>x.id===item.id);
    if(latest)c.append(literal("p",tUI("上次")+tUI(choiceName[latest.choice])+" · "+latest.note));
    const box=el("details"),form=el("form");box.append(el("summary","记录决定"));
    const note=field(form,"input",item.id,"依据或反例（请勿填敏感信息）");
    note.required=true;note.maxLength=180;
    for(const [choice,title] of Object.entries(choiceName)){
      if(latest?.choice===choice||(!latest&&choice==="withdraw"))continue;
      const b=button(title,()=>{if(form.reportValidity())fetchPage({action:"decide",id:item.id,fingerprint:item.fingerprint,choice,note:note.value});});
      form.append(b);
    }
    form.onsubmit=e=>e.preventDefault();box.append(form);c.append(box);
  }
  function showTrial(item,c) {
    if (!trialContext) return;
    const decision = data.decisions.find(d => d.id === item.id);
    if (decision?.choice !== "accept") return;
    const {threads, workspace, empty} = trialContext();
    if (!canTry(item, decision, threads, workspace)) {
      c.append(el("p","采纳记录缺少当前版本或同工作区样本，请重新核对。"));
      return;
    }
    c.append(el("p","采纳仅记决定，试用草稿须自行发送。只读回放不会修改共享技能。"));
    const draft = button("起草一次试用",()=>{
      const current = trialContext();
      if (!current.empty || current.workspace !== workspace || !canTry(item,decision,current.threads,workspace)) {
        msg.textContent="请在同工作区打开空白输入框，移除附件与引用后再试。";
        return;
      }
      append(trialDraft(decision));
    });
    if (!empty) c.append(el("p","请在同工作区打开空白输入框，移除附件与引用后再试。"));
    draft.disabled = !empty;
    const uses=trialUses(decision,threads,workspace);
    if (uses.filter(u=>u.status==="rejected").length>=2){
      const box=el("details");
      box.append(el("summary","本版已有多次退回，展开复查后再试"),draft);
      c.append(box);
    }else c.append(draft);
  }
  function showUses(row,c){
    if (row.choice !== "accept" || !row.fingerprint || !row.threadIds?.length || !trialContext) return;
    const {threads, workspace} = trialContext();
    const uses = trialUses(row, threads, workspace);
    const status = {verified:"产物核验通过",confirmed:"仅人工收件",rejected:"已退回",pending:"交付待核验",
      interrupted:"人工或执行中断，不计成败",unknown:"结果待核对"};
    const count=status=>uses.filter(u=>u.status===status).length;
    c.append(el("p","版本 " + row.fingerprint + " · 采用 " + uses.length + " · 核验通过 " + count("verified") +
      " · 退回 " + count("rejected") + " · 中断 " + count("interrupted")));
    if (!uses.length) c.append(el("p","已加载消息中未找到原样发送的试用草稿"));
    for (const u of uses) {
      c.append(el("p","已试用 · " + (status[u.status] || status.unknown)));
      const trace=el("details");
      trace.append(el("summary","核对依据"),literal("p",[u.requestId,u.turnId,u.answerId,u.deliveryId].filter(Boolean).join(" · ")),
        button("试用原文",()=>showSource(u.threadId,u.turnId)));
      if(u.answerId)trace.append(button("交付原文",()=>showSource(u.threadId,u.answerId)));
      c.append(trace);
    }
  }
  function showIdeas(){
    root.append(el("h3","以后不要让我重复处理"),el("p","先判断能否删掉这一步，再考虑交接、模板、脚本和技能。这里的决定只作记录。"));
    if(!data.ideas.length)card("暂未找到足够的重复证据","从当前对话开始，找一个能去掉的步骤。").append(button("起草改进提案",()=>append("只读复盘这次工作。先排除重试、引用和必要确认。比较取消、交接、模板、脚本和技能。只给出一个候选，附反例、退路和停止条件，证据不够就说明缺口，不改文件。")));
    for(const item of data.ideas){
      const c=card(item.title,item.evidence+"。"+item.trial,false,root,true);
      c.append(literal("p",item.against+item.stop));
      c.append(button("起草改进提案",()=>append("工作台识别到一组重复信号。"+item.evidence+"。只用当前对话中有依据的事实。按取消、交接、模板、脚本和技能的顺序选择一项。请写反例、授权边界、两条回放和停用条件。缺证先列问题，不改文件或外发。")));
      for(const [i,id] of item.threadIds.entries())c.append(button("样本 "+(i+1),()=>visit(id)));
      decision(item,c);
      showTrial(item,c);
    }
    if(data.advice){
      const a=card(data.advice.title,data.advice.reason+"。"+data.advice.action,false,root,true);
      if(data.advice.threadId)a.append(button("查看依据",()=>visit(data.advice.threadId)));
    }
    const prev=new Map();for(const x of data.decisions)if(!prev.has(x.id))prev.set(x.id,x);
    const chosen=data.studies.findIndex(x=>prev.get(x.id)?.choice==="accept");
    const pick=chosen<0?data.advised:chosen;
    root.append(el("h3","本周试一件事"),literal("p",data.week+" 起 · "+(chosen<0?"建议优先":"本周已选")+"「"+data.studies[pick].area+"」。每周只选一项，最多用 30 分钟。"));
    const select=field(root,"select","area","研究方向",String(pick),data.studies.map((s,i)=>[String(i),s.area]),true);
    const study=el("div");root.append(study);
    select.onchange=()=>{
      study.replaceChildren();const item=data.studies[Number(select.value)];
      const c=card(item.title,item.evidence,false,study,true);
      for(const line of ["试一试 · "+item.trial,"反证 · "+item.against,"何时停 · "+item.stop])c.append(literal("p",line));
      c.append(button("生成研究草稿",()=>append("仅做一轮只读研究，不转派、不外发、不自动继续。问题是「"+item.title+"」\n"+data.week+" 当周观察，"+item.evidence+"\n"+item.trial+"\n反证方向是"+item.against+"\n"+item.stop+"\n给出一项结论、来源和日期、未知项及 30 分钟以内的验证。不要把假设写成事实。")));
      decision(item,c);
    };select.onchange();
    root.append(el("p","草稿追加到当前对话，不会自动发送。发送前请检查所在会话、模型与原草稿。"));
    if(data.examples.length){
      root.append(el("h3","已做过的试验"));
      for(const e of data.examples)card(e.title,e.body,false,root,true);
    }
    root.append(el("h3","我的决定"));
    if(!data.decisions.length)root.append(el("p","暂无个人决定。"));
    root.append(el("p","仅核对当前工作区已加载的消息。引用、修改后的草稿和重复回执不计入。产物核验仅说明交付记录，仍需判断试用是否有用。"));
    for(const row of data.decisions.slice(0,24))showUses(row,card(tUI(choiceName[row.choice])+" · "+row.title,stamp(row.at)+" · "+row.note+"\n"+row.evidence,false,root,true));
  }
  function showSchedule(){
    const form=el("form",null,"wd-schedule");
    const help=el("p","按北京时间，每个时段首次打开执梦园时弹出一次。手机和电脑共用设置。");
    help.id="wd-schedule-help";
    form.append(help);
    const controls=data.schedule.map(({enabled,start,end},i)=>{
      const line=el("fieldset"),legend=el("legend",i?"晚间提醒":"早间提醒");
      const toggle=el("input"),label=el("label");
      toggle.type="checkbox";toggle.checked=enabled;
      toggle.setAttribute("role","switch");
      label.htmlFor=toggle.id="wd-slot-"+i;
      label.append(legend.textContent);
      legend.className="visually-hidden";
      const head=el("div",null,"wd-period");
      head.append(toggle,label);
      const pair=el("div",null,"wd-time-pair");
      const inputs=[start,end].map((value,k)=>{
        const n=field(pair,"input","time-"+i+"-"+k,k?"结束时间":"开始时间");
        n.type="time";n.value=value;n.required=true;
        n.setAttribute("aria-describedby","wd-schedule-help wd-schedule-error");
        return n;
      });
      line.append(legend,head,pair);
      form.append(line);
      const [from,to]=inputs;
      const sync=()=>{
        for(const n of inputs)n.disabled=!toggle.checked;
        pair.classList.toggle("is-off",!toggle.checked);
        pair.querySelectorAll("label")[1].textContent=from.value && to.value && to.value<from.value?"结束时间（次日）":"结束时间";
      };
      toggle.onchange=from.oninput=to.oninput=sync;sync();
      return {toggle,from,to,sync};
    });
    const error=el("p");error.id="wd-schedule-error";error.setAttribute("role","alert");
    const actions=el("div",null,"wd-schedule-actions");
    const save=el("button","保存设置","wd-primary");save.type="submit";
    const clearError=()=>{
      error.textContent="";
      for(const input of form.querySelectorAll("[aria-invalid]"))input.removeAttribute("aria-invalid");
    };
    const reset=button("恢复默认",()=>{
      clearError();
      controls.forEach(({toggle,from,to,sync},i)=>{
        const slot=data.defaultSchedule[i];
        toggle.checked=slot.enabled;from.value=slot.start;to.value=slot.end;sync();
      });
      msg.textContent="已填入默认时间，保存后生效。";
    });
    actions.append(save,reset);
    form.append(error,actions,el("p","关闭两个时段后，只能手动打开「今日工作」。"));
    root.append(form);
    form.oninput=()=>{clearError();msg.textContent="设置已修改，请保存。";};
    form.onsubmit=e=>{
      e.preventDefault();
      const schedule=controls.map(({toggle,from,to},i)=>{
        if(!toggle.checked && (!from.value || !to.value || from.value===to.value))
          return {...data.schedule[i],enabled:false};
        return {enabled:toggle.checked,start:from.value,end:to.value};
      });
      const fail=(input,text)=>{
        error.textContent=text;
        input.setAttribute("aria-invalid","true");input.focus();
      };
      const same=schedule.findIndex(x=>x.enabled && x.start===x.end);
      if(same!==-1)return fail(controls[same].to,"开始和结束时间不能相同。");
      const [a,b]=schedule;
      const includes=({start,end},t)=>start<end ? start<=t && t<end : t>=start || t<end;
      if(a.enabled && b.enabled && (includes(a,b.start) || includes(b,a.start)))
        return fail(controls[1].from,"两个时段不能重叠。");
      fetchPage({action:"schedule",schedule});
    };
  }
  const pages={now:["今天",showAll],...(trialContext?{desk:["接手",showDesk]}:{}),track:["跟踪",showTrack],ideas:["改进",showIdeas],ops:["三实例",showOps]};
  const settings=dlg.querySelector('header [data-key="schedule"]');
  function render(){
    root.replaceChildren();root.scrollTop=0;
    for(const b of dlg.querySelectorAll("button[data-key]"))b.setAttribute("aria-pressed",String(b.dataset.key===section));
    if(section==="schedule")showSchedule();
    else pages[section][1]();
  }
  function selectSection(key){
    if(data && loading)return;
    section=key;
    if(data)render();
  }
  settings.onclick=()=>{if(section!=="schedule")selectSection("schedule");};
  for(const [key,[title]] of Object.entries(pages)){
    const b=button(title,()=>selectSection(key));
    b.dataset.key=key;dlg.querySelector("nav").append(b);
  }
  let opened=false;
  function open(ev){
    if(dlg.open)return;origin=(ev && prepareOpen?.()) || ev?.currentTarget || document.activeElement;section="now";decisionLimit=3;root.replaceChildren();data=null;
    dlg.showModal();opened=true;fetchPage();
    startRefresh();
  }
  function startRefresh(){
    refreshTimer=setInterval(()=>{
      if(document.hidden || loading || !data)return;
      if(section==="now" || section==="ops")fetchPage(null,true);
      else if(Date.now()-data.at>720000)msg.textContent="页面已打开超过十二分钟，请保存输入后刷新核对。";
    },60000);
  }
  dlg.addEventListener("close",()=>{
    clearInterval(refreshTimer);
    if(handoff){const next=handoff;handoff=null;next();return;}
    (origin?.id==="workday-mobile"?document.getElementById("mobile-header-more-btn"):origin)?.focus();
  });
  document.getElementById("insights-open-btn").onclick=()=>{
    if(!dlg.open || handoff)return;
    // Wait for the native close event before replacing the modal in the top layer.
    handoff=()=>openInsights(document.getElementById("workday-open"),()=>{
      dlg.showModal();startRefresh();
      document.getElementById("insights-open-btn").focus({preventScroll:true});
    });
    dlg.close();
  };
  document.getElementById("workday-open").onclick=open;
  document.getElementById("workday-mobile").onclick=e=>{closeMenu();open(e);};
  dlg.querySelector(".wd-close").onclick=()=>dlg.close();
  dlg.querySelector(".wd-refresh").onclick=()=>fetchPage();
  // Only a visible launch can request a reminder. No clock tick, query string,
  // background refresh, or return to an existing tab can reopen it.
  async function onArrival(){
    if(document.hidden || opened)return;
    let receipt;
    try {
      receipt=await api("/api/today",{method:"POST",headers:{"Content-Type":"application/json","X-Workday":"1"},
        body:JSON.stringify({action:"arrival"})});
    } catch {return;} // Never block manual access if the reminder could not be claimed.
    if(receipt?.open===true && !opened && !document.hidden && !document.querySelector("dialog[open]"))open();
  }
  if(document.hidden)document.addEventListener("visibilitychange",onArrival,{once:true});
  else void onArrival();
}
