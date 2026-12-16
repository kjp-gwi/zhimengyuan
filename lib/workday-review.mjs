// The week starts on Monday, UTC+8. Generated choices are recomputed on write.
import {createHash} from "node:crypto";
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0,20);
const DAY=86400000;
function monday(now){
  const t=new Date(now+8*3600000);
  return new Date(+t-((t.getUTCDay()+6)%7)*DAY).toISOString().slice(0,10);
}
export function review(insight,facts,now){
  const week=monday(now);
  const ideas=insight.patterns.filter(p=>p.kind!=="necessary" && p.count>=2).slice(0,5).map(p=>({
    id:"idea-"+hash([p.kind,[...p.threadIds].sort()]),title:p.label,
    evidence:"未归档对话 · "+p.count+(p.kind==="cross_repeat"?" 个对话相似":" 次信号")+"，请排除重试和引用",
    threadIds:p.threadIds.slice(0,3),trial:p.suggestion,
    against:"若每次都要重新判断权限、责任或客户条件，保留人工复核。",
    stop:"回放一条成功样本和一条失败样本。漏掉一条证据、增加返工或越权就停用。"
  }));
  const o=facts.office;
  const {failed,pending,interventions,handoffs,threads}=insight.stats;
  const rows=[
    ["经营","哪些待判断线索值得你今天花时间？",
      !o||o.inbox==null?"缺少执事收件依据，请在原站核对。":"执事待判断 "+o.inbox+" 条，待回读 "+o.unknown+" 条。数量不能证明需求。",
      "在原站只取最近三条，分别找下一位行动人、明确请求和日期。优先核对未知回执。",
      "若只是自动通知或已经回复，线索量会高估需求。","三条都没有明确下一步就停止跟进，不催办。"],
    ["产品","能否把验收要求做成一张可复用的交付卡？",
      "工作台待验收 "+pending+" 项，失败 "+failed+" 项。只代表当前状态。",
      "找一件通过和一件退回的同类交付，仅用目标、证据、收件人三栏回放。",
      "真实障碍可能是权限或输入缺失。","三栏无法解释差异，就放弃模板，先补原始依据。"],
    ["市场","已有交付中，哪项值得验证外部需求？",
      "工作台机器核验 "+insight.outcomes.machineVerified+" 项，人工收件不代表市场需求。",
      "在授权范围内找两次独立的同类请求。只写一段匿名价值主张和一个需求验证问题。",
      "内部重复要求可能来自同一个人，不能算独立需求。","没有独立请求或无使用授权就停止。禁止发布客户材料。"],
    ["成长","哪一次介入可以从明天的日程中去掉？",
      threads+" 个对话里估算介入 "+interventions+" 次，模型切换 "+handoffs+" 次。次数不能换算为工时。",
      "抽两次介入，区分必要判断与追问进度。为后者试写一条可自行核验的完成条件。",
      "高频纠偏可能是有价值的主动探索。","若会丢失判断、增加核对时间或需要新权限，就保留原步骤。"]
  ];
  const studies=rows.map(([area,title,evidence,trial,against,stop],i)=>({
    id:"week-"+week+"-"+i,area,title,evidence,trial,against,stop
  }));
  const advised=o && (o.unknown || o.inbox) ? 0 : failed || pending ? 1 : ideas.length ? 3 : 2;
  const advice=insight.opportunities[0];
  for(const item of [...ideas,...studies])item.fingerprint=hash(item);
  return {week,ideas,studies,advised,advice:advice&&{...advice}};
}

export function decide(w,b,options,at,requireOk){
  const option=[...options.ideas,...options.studies].find(x=>x.id===b.id);
  requireOk(option && option.fingerprint===b.fingerprint,"依据已变化，请刷新后再决定",409);
  const note=typeof b.note==="string"?b.note.trim():"";
  requireOk(["accept","reject","withdraw"].includes(b.choice) && note && note.length<=180,"请记录决定和依据");
  const last=w.decisions.find(x=>x.id===b.id);
  requireOk(last?.choice!==b.choice && (b.choice!=="withdraw"||last),"已记录相同决定或暂无决定",409);
  if(option.area && b.choice==="accept"){
    const seen=new Set();
    for(const row of w.decisions){
      if(!row.id.startsWith("week-"+options.week) || seen.has(row.id))continue;
      seen.add(row.id);
      requireOk(row.choice!=="accept","本周已选一项，请先撤销原决定",409);
    }
  }
  const {id,title,evidence,area,trial,against,stop}=option;
  w.decisions=[{id,title,area,evidence,trial,against,stop,note,choice:b.choice,at},...w.decisions].slice(0,200);
  w.rev++;
}
