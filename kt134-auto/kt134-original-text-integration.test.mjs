import test from 'node:test';
import assert from 'node:assert/strict';
import author from '../cloudflare/ai-author-v27/src/worker.js';
import {createKt134EgStage45Bridge} from './kt134-eg-stage45-live-bridge.mjs';
import {createKt134NativeOriginalReader} from './kt134-native-original-transport.mjs';
import {ORIGINAL_TEXT_PART_BYTES,reviewKt134Original} from './kt134-original-dossier-review.mjs';

const encoder=new TextEncoder();
const base='https://author.example';
const path='/kt134/original-page-review';
const env={AI_AUTHOR_ACCESS_TOKEN:'synthetic',OPENAI_API_KEY:'synthetic-test'};
const caseId='7d895a17-e947-4c61-9f31-7e887cef0117';

test('KT126 original ranges send an original above both former byte thresholds to both EG roles losslessly',async t=>{
 const text='a'.repeat(ORIGINAL_TEXT_PART_BYTES-1)+'Ж😀'+
   'Текст със запазени знаци, интервали и редове.\r\n'.repeat(54000)+'КРАЙ\n';
 const file=encoder.encode(text);
 assert.ok(file.byteLength>2_000_000);
 const size=256*1024;
 const parts=Math.ceil(file.length/size);
 const sha256=Buffer.from(await crypto.subtle.digest('SHA-256',file)).toString('hex');
 const ranges=[];
 const read=createKt134NativeOriginalReader({nativeFetch:async request=>{
  assert.equal(request.headers.get('Cookie'),'session=synthetic');
  const url=new URL(request.url);
  if(url.pathname.endsWith('/attachments'))return Response.json({items:[
   {source_id:'original',filename:'original.txt',size:file.length,parts,sha256,complete:1}
  ]});
  const first=Number(url.pathname.split('/').pop());
  const count=Number(url.searchParams.get('count'));
  ranges.push([first,count]);
  return new Response(file.subarray(first*size,(first+count)*size),{headers:{
   'Content-Type':'application/octet-stream','X-KT126-Part-Count':String(count)
  }});
 }});
 const providerInput=[];
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const {input}=JSON.parse(options.body);
  providerInput.push(input[1].content[1].text);
  return Response.json({status:'completed',output:[{content:[{
   type:'output_text',text:JSON.stringify({status:'reviewed',findings:'synthetic receipt'})
  }]}]});
 });
 const [source]=await read({
  caseId,request:new Request(base,{headers:{Cookie:'session=synthetic'}})
 });
 const bridge=createKt134EgStage45Bridge({
  workerBase:base,accessToken:env.AI_AUTHOR_ACCESS_TOKEN,
  fetchImpl:(url,options)=>author.fetch(new Request(url,options),env)
 });
 const review=await reviewKt134Original({
  document:{sourceId:source.id,filename:source.filename,bytes:await source.read()},
  reviewPage:bridge.reviewOriginalPage
 });
 assert.ok(ranges.length>1);
 assert.equal(ranges.reduce((total,[,count])=>total+count,0),parts);
 assert.ok(ranges.every(([,count])=>count<=16));
 assert.ok(review.author.length>1);
 assert.equal(review.author.length,review.reviewer.length);
 assert.deepEqual(review.author.map(x=>x.pageNumber),review.reviewer.map(x=>x.pageNumber));
 assert.ok(providerInput.every(part=>encoder.encode(part).length<=ORIGINAL_TEXT_PART_BYTES));
 assert.equal(providerInput.filter((_,i)=>i%2===0).join(''),text);
 assert.equal(providerInput.filter((_,i)=>i%2===1).join(''),text);
});

test('EG rejects oversized and malformed direct text part requests before provider access',async t=>{
 const provider=t.mock.method(globalThis,'fetch',async()=>assert.fail('provider called'));
 const headers={'Content-Type':'text/plain','Authorization':'Bearer synthetic','X-KT134-Review-Role':'author','X-KT134-Text-Part':'1'};
 const send=bytes=>author.fetch(new Request(base+path,{method:'POST',headers,body:bytes}),env);
 assert.equal((await send(new Uint8Array(ORIGINAL_TEXT_PART_BYTES+1))).status,413);
 assert.equal((await send(Uint8Array.of(0xff))).status,400);
 assert.equal(provider.mock.callCount(),0);
});

test('invalid UTF-8 in the final part stops the whole review before either role is called',async()=>{
 const bytes=new Uint8Array(ORIGINAL_TEXT_PART_BYTES+1).fill(0x61);
 bytes[bytes.length-1]=0xff;
 await assert.rejects(reviewKt134Original({
  document:{sourceId:'original',filename:'original.txt',bytes},
  reviewPage:()=>assert.fail('review called before validation')
 }),/KT134_ORIGINAL_TEXT_ENCODING_INVALID/);
});

test('workbook cells larger than a provider part retain all text in both reviews',async()=>{
 const cell='А😀'.repeat(ORIGINAL_TEXT_PART_BYTES)+'КРАЙ';
 const input=[];
 await reviewKt134Original({
  document:{sourceId:'original',filename:'original.xlsx',bytes:Uint8Array.of(1)},
  readWorkbook:()=>({SheetNames:['Лист'],Sheets:{Лист:{'!data':[[{v:cell}]]}}}),
  reviewPage:({role,page})=>{
   assert.ok(page.bytes.length<=ORIGINAL_TEXT_PART_BYTES);
   assert.equal(page.textPart,true);
   if(role==='author')input.push(new TextDecoder().decode(page.bytes));
   return {...page,role,status:'reviewed',findings:'synthetic receipt'};
  }
 });
 assert.ok(input.length>1);
 assert.equal(JSON.parse(input.join('')).rows[0].cells[0].value,cell);
});

test('existing clients can still send an unmarked text file to the original review endpoint',async t=>{
 const bytes=encoder.encode('a'.repeat(ORIGINAL_TEXT_PART_BYTES+1));
 const provider=t.mock.method(globalThis,'fetch',async (_url,options)=>{
  const {input}=JSON.parse(options.body);
  const original=input[1].content[1];
  assert.equal(original.type,'input_file');
  assert.deepEqual(Buffer.from(original.file_data.split(',')[1],'base64'),Buffer.from(bytes));
  return Response.json({status:'completed',output:[{content:[{
   type:'output_text',text:JSON.stringify({status:'reviewed',findings:'synthetic receipt'})
  }]}]});
 });
 const response=await author.fetch(new Request(base+path,{
  method:'POST',headers:{'Content-Type':'text/plain','Authorization':'Bearer synthetic',
   'X-KT134-Review-Role':'author'},body:bytes
 }),env);
 assert.equal(response.status,200);
 assert.equal(provider.mock.callCount(),1);
});

test('a same-size corrupt response from KT125 never reaches original review',async()=>{
 const reader=createKt134NativeOriginalReader({nativeFetch:async request=>{
  if(new URL(request.url).pathname.endsWith('/attachments'))return Response.json({items:[
   {source_id:'original',filename:'original.txt',size:1,parts:1,sha256:'a'.repeat(64),complete:1}
  ]});
  return new Response('b',{headers:{
   'Content-Type':'application/octet-stream','X-KT126-Part-Count':'1'
  }});
 }});
 const [source]=await reader({caseId,request:new Request(base,{headers:{Cookie:'session=synthetic'}})});
 await assert.rejects(source.read(),/KT126_ORIGINAL_CHECKSUM_MISMATCH/);
});

test('authenticated Stage4 and Stage5 stop streaming bodies that exceed the transport bound',async t=>{
 const provider=t.mock.method(globalThis,'fetch',async()=>assert.fail('provider called'));
 for(const endpoint of ['/stage4-proposal','/stage5-document']){
  let sent=0,cancelled=false;
  const body=new ReadableStream({
   pull(controller){
    sent++;
    if(sent>6){controller.close();return;}
    controller.enqueue(new Uint8Array(256*1024).fill(0x20));
   },
   cancel(){cancelled=true;}
  });
  const result=await author.fetch(new Request(base+endpoint,{
   method:'POST',headers:{Authorization:'Bearer synthetic'},body,duplex:'half'
  }),env);
  assert.equal(result.status,413);
  assert.equal(cancelled,true);
 }
 assert.equal(provider.mock.callCount(),0);
});

test('legacy KT125 original reads preserve authorization and bytes above 1 MB without range support',async()=>{
 const partSize=256*1024;
 const bytes=encoder.encode('А'.repeat(600_000)+'край');
 const parts=Math.ceil(bytes.length/partSize);
 const sha256=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
 const requests=[];
 const read=createKt134NativeOriginalReader({nativeFetch:async request=>{
  assert.equal(request.headers.get('Cookie'),'session=synthetic');
  const url=new URL(request.url);
  if(url.pathname.endsWith('/attachments'))return Response.json({items:[
   {source_id:'original',filename:'legacy.txt',size:bytes.length,parts,sha256,complete:1}
  ]});
  const first=Number(url.pathname.split('/').pop());
  requests.push([first,url.search]);
  return new Response(bytes.subarray(first*partSize,(first+1)*partSize),{
   headers:{'Content-Type':'application/octet-stream'}
  });
 }});
 const [source]=await read({
  caseId,request:new Request(base,{headers:{Cookie:'session=synthetic'}})
 });
 const actual=await source.read();
 assert.equal(actual.length,bytes.length);
 assert.deepEqual(actual,bytes);
 assert.deepEqual(requests,[[0,'?count='+parts],
  ...Array.from({length:parts},(_,i)=>[i,''])]);
});
