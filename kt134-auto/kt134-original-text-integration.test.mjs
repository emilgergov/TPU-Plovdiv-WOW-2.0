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
  assert.equal(url.search,'');
  const count=Number(request.headers.get('X-KT126-Read-Count'));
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
  requests.push([first,request.headers.get('X-KT126-Read-Count')]);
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
 assert.deepEqual(requests,[[0,String(parts)],
  ...Array.from({length:parts},(_,i)=>[i,null])]);
});

test('automatic Stage4 and Stage5 use the bounded EG merge endpoint for over 1 MB of receipts',async t=>{
 const set=Array.from({length:78},(_,i)=>{
  const page={documentId:'D'+i,pageNumber:1,status:'reviewed'};
  return {filename:'document-'+i+'.txt',author:[{...page,findings:'А'.repeat(3600)}],
   reviewer:[{...page,findings:'Р'.repeat(3600)}]};
 });
 const wireBytes=value=>encoder.encode(JSON.stringify(value)).length;
 assert.ok(wireBytes(set)>1_000_000);
 const extracts=Array.from({length:50},(_,i)=>({source:'extract-'+i,text:'Е'.repeat(10200)+' край '+i}));
 assert.ok(wireBytes(extracts)>1_000_000);
 const structured=Array.from({length:104},(_,i)=>({factId:'F'+i,status:'established',
  value:'Н'.repeat(5100)+' край '+i}));
 assert.ok(wireBytes(structured)>1_000_000);
 const spatial=Array.from({length:60},(_,i)=>({parcelId:'12345.1.'+i,intersects:i===0,
  notes:'Г'.repeat(8800)+' край '+i}));
 assert.ok(wireBytes(spatial)>1_000_000);
 const gis={sourceId:'PI_MASTER_VERIFIED_BROWSER_INDEX',verifiedParcelIds:['12345.1.0','12345.1.1'],
  outsideZones:['12345.1.1'],protectedZones:spatial};
 let activeRole;
 const ordinal={author:new Map(),reviewer:new Map()};
 t.mock.method(globalThis,'fetch',async (_url,options)=>{
  const input=JSON.parse(options.body).input;
  const merge=input[1].content[1].text;
  assert.ok(encoder.encode(merge).length<=ORIGINAL_TEXT_PART_BYTES);
  const x=JSON.parse(merge);
  const role=activeRole;
  for(const entry of x.entries){
   const parts=ordinal[role];
   parts.set(entry.documentId,(parts.get(entry.documentId)||'')+entry.findings);
  }
  return Response.json({status:'completed',output:[{content:[{
   type:'output_text',text:JSON.stringify({status:'reviewed',findings:'Обобщение '+role})
  }]}]});
 });
 const out=[];
 const reviewedText='ИЗБРАН ПАНЕЛ: 19 — Произнасяне по възражение';
 const bridge=createKt134EgStage45Bridge({
  workerBase:base,accessToken:env.AI_AUTHOR_ACCESS_TOKEN,
  stage4RequestFactory:()=>({task:'draft_normative_proposal',caseId,subject:'Искане',
   scope:'Предмет на проверката',parcelIds:[],requestId:'synthetic',evidenceRevision:3,evidence:structured,completeCaseEvidence:{sourceTexts:extracts,gis}}),
  fetchImpl:async(url,options)=>{
   if(url.endsWith(path)){
    activeRole=options.headers['X-KT134-Review-Role'];
    return author.fetch(new Request(url,options),env);
   }
   const payload=JSON.parse(options.body);
   assert.ok(wireBytes(payload)<1_000_000);
   out.push(payload);
   if(url.endsWith('/stage4-proposal'))return Response.json({
    caseId,evidenceRevision:3,authorDraft:reviewedText,draft:reviewedText,
    reviewerIntermediate:{caseId,intermediateConfirmed:true,reviewedText,selectedPanelId:19},
    reviewerIntermediateProof:'signed-review'
   });
   return Response.json({caseId,draft:'Относно: Тестов проект\nМотиви по синтетичната преписка.',projectOnly:true,
    documentIssued:false,automaticReviewerIntermediate:true});
  }
 });
 const proposal=await bridge.invokeAuthor({caseId,revision:3,evidence:{originalReviews:set}});
 const review=await bridge.invokeReviewer({caseId,revision:3,authorProposal:proposal});
 const result=await bridge.generateStage5Draft({caseId,revision:3,reviewerDecision:review.intermediateDecision});
 assert.equal(result.expertApproved,false);
 assert.equal(out[1].reviewerIntermediateProof,'signed-review');
 assert.deepEqual(out[1].caseContext.gis.verifiedParcelIds,gis.verifiedParcelIds);
 assert.deepEqual(out[1].caseContext.gis.outsideZones,gis.outsideZones);
 assert.deepEqual(out[1].caseContext.gis.protectedZones,[{parcelId:'12345.1.0',intersects:true}]);
 const {zipSync,unzipSync}=await import('fflate');
 const {createDraftWordAdapter}=await import('./kt134-auto-word-adapter.mjs');
 const fflate={zipSync,unzipSync};
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 globalThis.window={fflate};
 t.after(()=>{
  if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);
  else delete globalThis.window;
 });
 const word=createDraftWordAdapter({fflate,templateWindow:globalThis.window});
 const doc=await word.buildDraft(result);
 assert.match(new TextDecoder().decode(unzipSync(doc)['word/document.xml']),/Тестов проект/u);
 for(const role of ['author','reviewer']){
  assert.equal(ordinal[role].size,set.length+extracts.length+structured.length+spatial.length);
  for(const [index,entry] of spatial.entries())
   assert.deepEqual(JSON.parse(ordinal[role].get('KT134_STRUCTURED:protectedZones:'+index)),
    {kind:'protectedZones',index,evidence:entry});
  for(const [index,entry] of extracts.entries())
   assert.equal(ordinal[role].get('KT134_EXTRACTED_SOURCE:'+index+':'+entry.source),entry.text);
  for(const [index,entry] of structured.entries())
   assert.deepEqual(JSON.parse(ordinal[role].get('KT134_STRUCTURED:evidence:'+index)),
    {kind:'evidence',index,evidence:entry});
  for(const { [role]:[page] } of set)assert.equal(ordinal[role].get(page.documentId),page.findings);
  assert.match(out[0].completeCaseEvidence.originalReviews[0][role][0].findings,/78 порции/);
  const receipt=out[0].completeCaseEvidence.originalReviews[0][role][0].coverage;
  assert.equal(receipt.pages,set.length);
  assert.ok(receipt.batches>1&&receipt.sections>=set.length);
  assert.match(receipt.sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(out[1].caseContext.originalReviews[0][role][0].coverage,receipt);
 }
});

test('authenticated EG terminal frames carry data above 1 MB without relaxing ordinary requests',async t=>{
 const {encodeFramedJson,decodeFramedJson,EG_STAGE_FRAME_CONTENT_TYPE}=await import('./kt134-json-frames.mjs');
 const provider=t.mock.method(globalThis,'fetch',async()=>assert.fail('provider called on malformed stage request'));
 const terminal={task:'draft_normative_proposal',kt134AutomaticInterim:true,caseId,
  completeCaseEvidence:{originalReviews:[{author:[{findings:'А😀'.repeat(200000)}]}]}};
 const encoded=encoder.encode(JSON.stringify(terminal));
 assert.ok(encoded.length>1_000_000);
 const frames=await encodeFramedJson(encoded);
 const make=(body,type,authorization='Bearer synthetic')=>new Request(base+'/stage4-proposal',{
  method:'POST',headers:{Authorization:authorization,'Content-Type':type},body
 });
 assert.deepEqual((await decodeFramedJson(make(frames,EG_STAGE_FRAME_CONTENT_TYPE))).payload,terminal);
 assert.equal((await author.fetch(make(frames,EG_STAGE_FRAME_CONTENT_TYPE,'Bearer invalid'),env)).status,401);
 // Valid frames reach the normal contract check, which rejects this request's missing evidence keys.
 assert.equal((await author.fetch(make(frames,EG_STAGE_FRAME_CONTENT_TYPE),env)).status,400);
 assert.equal((await author.fetch(make(encoded,'application/json'),env)).status,413);
 assert.equal((await author.fetch(make(frames.slice(0,frames.size-1),EG_STAGE_FRAME_CONTENT_TYPE),env)).status,400);
 assert.equal(provider.mock.callCount(),0);
});

test('classic Stage4 count does not reject legal hints or parcels before archive verification',async t=>{
 const provider=t.mock.method(globalThis,'fetch',async()=>assert.fail('provider called with unverifiable archive'));
 const payload={
  task:'draft_normative_proposal',documentType:'PROJECT_NOT_ACT',caseId,requestId:'synthetic-many',
  evidenceRevision:5,subject:'Предмет',scope:'Обхват',
  evidence:[],parcelIds:Array.from({length:121},(_,i)=>'12345.1.'+i),
  archive:{sha256:'invalid',verifiedReferences:Array.from({length:51},(_,i)=>({id:'ref-'+i}))},
  constraints:{expertApprovalRequired:true,neverIssueAct:true}
 };
 const result=await author.fetch(new Request(base+'/stage4-proposal',{
  method:'POST',headers:{Authorization:'Bearer synthetic','Content-Type':'application/json'},
  body:JSON.stringify(payload)
 }),env);
 assert.equal(result.status,503);
 assert.deepEqual((await result.json()).qualityIssues,['ARCHIVE_FULL_TEXT_UNAVAILABLE']);
 assert.equal(provider.mock.callCount(),0);
});
