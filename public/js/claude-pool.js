import {api} from './api.js';

export function openAccountPool(thread, selected) {
  let provider=selected==='agy'?'agy':'claude';
  const panel=document.createElement('dialog');
  panel.className='claude-pool';
  panel.setAttribute('aria-labelledby','pool-title');
  panel.innerHTML=`
    <form aria-labelledby="pool-title">
      <header><strong id="pool-title">账号调度</strong><button type="button" name="close" aria-label="关闭">×</button></header>
      <div class="pool-providers" role="group" aria-label="选择执行器">
        <button type="button" data-provider="claude">Claude</button>
        <button type="button" data-provider="agy">AGY</button>
      </div>
      <p role="status">正在读取账号状态…</p>
      <section></section>
      <footer><button type="button" name="refresh">刷新</button><button type="submit" disabled>保存设置</button></footer>
    </form>`;
  document.body.append(panel);
  const form=panel.querySelector('form'), notice=panel.querySelector('p'), body=panel.querySelector('section');
  const submit=panel.querySelector('[type=submit]'), refresh=form.elements.refresh;
  const tabs=[...panel.querySelectorAll('[data-provider]')];
  let generation=0;
  for (const tab of tabs) tab.onclick=()=>{
    if (provider===tab.dataset.provider) return;
    provider=tab.dataset.provider;
    body.replaceChildren();
    void update();
  };
  const names={five_hour:'5 小时',seven_day:'每周',seven_day_opus:'Opus 周',seven_day_sonnet:'Sonnet 周'};
  function add(parent,tag,text) {
    const el=document.createElement(tag);
    el.textContent=text;
    parent.append(el);
    return el;
  }
  function render(data) {
    body.replaceChildren();
    const label=add(body,'label','新对话使用');
    label.htmlFor='pool-mode';
    const mode=add(body,'select','');
    mode.id='pool-mode'; mode.name='mode';
    mode.add(new Option('自动分配','auto'));
    for (const account of data.accounts) {
      const {id,ready,running,limits,weight}=account;
      const option=new Option('指定账号 '+id,id);
      option.disabled=!ready;
      mode.add(option);
      const row=add(body,'article','');
      const status={available:'可用',verification:'需 Google 验证',cooldown:'暂停分配',unknown:'状态待确认'}[account.status] || (ready?'已登录':'未登录');
      add(row,'strong',`账号 ${id} · ${status} · ${running} 个运行中`);
      const weightLabel=add(row,'label','权重');
      weightLabel.htmlFor='pool-weight-'+id;
      const input=add(row,'input','');
      Object.assign(input,{type:'number',id:weightLabel.htmlFor,min:'1',max:'10',required:true,value:String(weight)});
      input.dataset.account=id;
      input.name='weight-'+id;
      if (!Object.keys(limits).length && ready) add(row,'small','暂无额度数据，等待 CLI 回报');
      if (!ready && provider==='agy') add(row,'small',`研究院终端登录或验证：agy-auth ${id}`);
      if (!ready && provider==='claude') add(row,'small','请在执行端完成官方登录');
      for (const [kind,item] of Object.entries(limits)) {
        const reset=item.reset?new Date(item.reset*1000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+' 重置':'重置时间未知';
        add(row,'small',`${names[kind]||kind} · ${item.blocked?'受限':item.left==null?'余量未知':'剩余 '+item.left+'%'} · ${reset}`);
      }
    }
    mode.value=data.mode;
    const labelName=provider==='agy'?'AGY':'Claude';
    add(body,'small',`设置对所有新 ${labelName} 对话生效。自动分配会参考可用额度、运行数量和权重（1–10）。已有会话继续使用原账号。`);
    notice.textContent=data.owner?'当前对话绑定账号 '+data.owner:`当前对话尚未绑定 ${labelName} 账号`;
    submit.disabled=false;
  }
  async function update(save=false) {
    const request=++generation;
    const path='/api/'+provider+'-pool?thread='+encodeURIComponent(thread||'');
    for (const tab of tabs) {
      tab.setAttribute('aria-pressed',String(tab.dataset.provider===provider));
      tab.disabled=save;
    }
    refresh.disabled=submit.disabled=true;
    const options={signal:AbortSignal.timeout(20000)};
    if (save) {
      const weights=Object.fromEntries([...body.querySelectorAll('input')].map(i=>[i.dataset.account,i.valueAsNumber]));
      Object.assign(options,{method:'POST',body:JSON.stringify({mode:body.querySelector('#pool-mode').value,weights})});
    }
    notice.textContent=save?'正在保存…':'正在读取账号状态…';
    try {
      const data=await api(path,options);
      if (generation!==request || !panel.open) return;
      render(data);
      if (save) notice.textContent='已保存 · '+notice.textContent;
    } catch (error) {if (generation!==request) return; notice.textContent=error.status?error.message:'连接中断，请刷新核对';}
    finally {if (generation===request) {refresh.disabled=false;for (const tab of tabs) tab.disabled=false;}}
  }
  form.onsubmit=e=>{e.preventDefault();if(!submit.disabled) void update(true);};
  form.elements.close.onclick=()=>panel.close();
  refresh.onclick=()=>update();
  panel.onclose=()=>panel.remove();
  panel.showModal();
  void update();
}
