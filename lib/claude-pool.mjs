import net from 'node:net';
import {checkSameOrigin} from './garden-routes.mjs';
import {sendJson} from './http-utils.mjs';

function exchange(path, payload) {
  return new Promise((resolve,reject)=>{
    const socket = net.createConnection(path);
    let data = '';
    socket.setEncoding('utf8');
    socket.setTimeout(17000,()=>socket.destroy(new Error('timeout')));
    socket.once('error',reject);
    socket.once('connect',()=>socket.write(JSON.stringify(payload)+'\n'));
    socket.on('data',chunk=>{
      data += chunk;
      if (data.length>32768) return socket.destroy(new Error('oversize'));
      if (!data.includes('\n')) return;
      try { resolve(JSON.parse(data)); } catch (err) { reject(err); }
      socket.destroy();
    });
    socket.once('close',()=>reject(new Error('closed')));
  });
}

export async function handlePool(req,res,{path,authorized,publicBaseUrl,lookup,query,provider='claude'},call=exchange) {
  const fail=(status,error)=>{req.resume();return sendJson(res,status,{error});};
  if (!path) return fail(404,'未配置账号调度');
  if (!authorized(req)||checkSameOrigin(req,{publicBaseUrl})) return fail(403,'需要本人认证和同源访问');
  const id=query.get('thread');
  const session=id ? lookup(id)?.nativeSessions?.[provider] : null;
  const payload={session:session||null};
  if (req.method==='POST') {
    if (!/^application\/json(;|$)/i.test(req.headers['content-type']||'')) return fail(415,'需要 JSON');
    let raw='';
    req.setEncoding('utf8');
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      raw+=chunk;
      if (raw.length>1024) return fail(413,'请求过大');
    }
    let body;
    try {body=JSON.parse(raw);} catch {return fail(400,'JSON 格式错误');}
    const {mode,weights}=body||{};
    if (!weights || typeof weights!=='object' || Array.isArray(weights) ||
        !Object.keys(weights).length || Object.keys(weights).length>12 ||
        !Object.entries(weights).every(([k,n])=>/^[A-Z][A-Z0-9]{0,7}$/.test(k)&&Number.isInteger(n)&&n>=1&&n<=10) ||
        (mode!=='auto' && !(typeof mode==='string' && Object.hasOwn(weights,mode)))) return fail(400,'请选择有效账号和权重');
    Object.assign(payload,{mode,weights});
  } else if (req.method!=='GET') return fail(405,'不支持该操作');
  try {
    const result=await call(path,payload);
    if (result.error) return fail(409,'账号不可用，请刷新后检查登录状态');
    return sendJson(res,200,result);
  } catch {return fail(503,'暂时无法确认调度状态，请刷新核对');}
}
