import test from 'node:test';
import assert from 'node:assert/strict';
import {createKt134NativeOriginalTransport,createKt134NativeOriginalReader,fetchKt126OriginalWithRetry} from './kt134-native-original-transport.mjs';
const ID='7d895a17-e947-4c61-9f31-7e887cef0117';
const BASE='https://tpu-plovdiv-kt134-test.emilgergov.workers.dev';
function req(stage,body,contentType){
 return new Request(BASE+'/kt134/new-case/original/'+ID+'/'+stage,{
  method:'POST',headers:{origin:BASE,cookie:'kt125_session=synthetic',
   ...(contentType?{'content-type':contentType}:{})},
  ...(body===undefined?{}:{body})
 });
}
const receipt=()=>new Response(JSON.stringify({sourceId:'SOURCE-ONE',ok:true}),{
 headers:{'content-type':'application/json'}});
test('metadata sent to the original KT126 storage with same session',async()=>{
 let calls=0;const send=createKt134NativeOriginalTransport({nativeFetch:async r=>{
  calls++;assert.equal(new URL(r.url).pathname,'/kt126/registry/'+ID+'/source/start');
  assert.equal(r.headers.get('cookie'),'kt125_session=synthetic');
  assert.equal((await r.json()).filename,'dossier.zip');return receipt()
 }});
 const metadata={filename:'dossier.zip',size:100,sha256:'a'.repeat(64)};
 const result=await send(req('start',JSON.stringify(metadata),'application/json'));
 assert.equal(calls,1);assert.equal(result.caseId,ID);
 assert.equal(result.storedInKT134,false);
});
test('binary chunks never written to a parallel store',async()=>{
 const bytes=Uint8Array.from([1,2,3,4,5]);let calls=0;
 const send=createKt134NativeOriginalTransport({nativeFetch:async r=>{
  calls++;assert.equal(new URL(r.url).pathname,'/kt126/registry/'+ID+'/source/part/0');
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()),bytes);return receipt()
 }});
 const result=await send(req('part/0',bytes,'application/octet-stream'));
 assert.equal(calls,1);assert.equal(result.source,'KT126_NATIVE_ORIGINAL_STORE');
});
test('unauthorized and malformed requests are rejected without native mutation',async()=>{
 let calls=0;const send=createKt134NativeOriginalTransport({nativeFetch:async()=>{calls++;return receipt()}});
 await assert.rejects(send(req('start',JSON.stringify({filename:'file.zip'}),'application/json')),/KT134_ORIGINAL_METADATA_INVALID/);
 await assert.rejects(send(new Request(BASE+'/kt134/new-case/original/'+ID+'/start',{method:'POST',headers:{origin:BASE},body:'{}'})),/KT125_LOGIN_REQUIRED/);
 assert.equal(calls,0);
});

test('reads large stored files by the deployed KT125 header contract with no missing parts',async()=>{
 const partSize=256*1024;
 const bytes=Uint8Array.from({length:partSize*64+13},(_,i)=>(i+i/partSize)%251);
 const parts=Math.ceil(bytes.length/partSize);
 const sha256=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
 const calls=[];
 const read=createKt134NativeOriginalReader({nativeFetch:async request=>{
  assert.equal(request.headers.get('Cookie'),'session=synthetic');
  const url=new URL(request.url);
  assert.equal(url.search,'');
  if(url.pathname.endsWith('/attachments'))return Response.json({items:[
   {source_id:'original',filename:'original.zip',size:bytes.length,parts,sha256,complete:1}
  ]});
  const first=Number(url.pathname.split('/').at(-1));
  const count=Number(request.headers.get('X-KT126-Read-Count'));
  assert.ok(count>=1&&count<=16);
  calls.push([first,count]);
  if(calls.length===2)return new Response(null,{status:503});
  return new Response(bytes.subarray(first*partSize,(first+count)*partSize),{
   headers:{'Content-Type':'application/octet-stream','X-KT126-Part-Count':String(count)}
  });
 }});
 const [source]=await read({request:new Request('https://kt134.example',{
  headers:{Cookie:'session=synthetic'}
 }),caseId:ID});
 assert.deepEqual(await source.read(),bytes);
 assert.deepEqual(calls,[[0,16],[16,16],[16,16],[32,16],[48,16],[64,1]]);
});

test('classic original GET retry leaves permission failures intact',async()=>{
 let requests=0;
 const refused=await fetchKt126OriginalWithRetry(async request=>{
  requests++;
  assert.equal(request.method,'GET');
  assert.equal(request.headers.get('Cookie'),'session=synthetic');
  return new Response(null,{status:requests===1?502:403});
 },()=>new Request('https://kt133.example/kt126/registry/'+ID+'/source/part/0',{
  headers:{Cookie:'session=synthetic'}
 }));
 assert.equal(refused.status,403);
 assert.equal(requests,2);
});
