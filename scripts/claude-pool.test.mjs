import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {handlePool} from '../lib/claude-pool.mjs';

async function request({auth=true,site='same-origin',body}={}) {
  const req=Readable.from(body?[JSON.stringify(body)]:[]);
  req.method=body?'POST':'GET';
  req.headers={'content-type':'application/json','sec-fetch-site':site};
  const res={writeHead(status){this.status=status;},end(data){this.data=JSON.parse(data);}};
  await handlePool(req,res,{path:'/test',authorized:()=>auth,query:new URLSearchParams('thread=example'),
    lookup:id=>id==='example'?{nativeSessions:{claude:'owned'}}:null},async(path,payload)=>{
      res.received=payload;
      return {accounts:[],mode:'auto'};
    });
  return res;
}
test('pool requires authenticated same-origin requests and validates weights before calling scheduler',async()=>{
  for (const params of [{auth:false},{site:'cross-site'},{body:{mode:'B',weights:{B:0}}}]) {
    const res=await request(params);
    assert.ok([403,400].includes(res.status));
    assert.equal(res.received,undefined);
  }
});
test('Claude session comes from thread storage and stays out of the browser response',async()=>{
  const res=await request({body:{mode:'auto',weights:{A:1,B:3},session:'other'}});
  assert.equal(res.status,200);
  assert.deepEqual(res.received,{session:'owned',mode:'auto',weights:{A:1,B:3}});
  assert.equal(res.data.session,undefined);
});

test('AGY panel resolves only the AGY owner and keeps credentials out of the request',async()=>{
  const req=Readable.from([]);
  req.method='GET';
  req.headers={'sec-fetch-site':'same-origin'};
  const res={writeHead(status){this.status=status;},end(){}};
  let sent;
  await handlePool(req,res,{path:'agy',provider:'agy',authorized:()=>true,
    query:new URLSearchParams('thread=t'),lookup:()=>({nativeSessions:{agy:'a',claude:'c'}})},
    async(_,payload)=>{sent=payload;return {accounts:[]};});
  assert.equal(res.status,200);
  assert.deepEqual(sent,{session:'a'});
});
