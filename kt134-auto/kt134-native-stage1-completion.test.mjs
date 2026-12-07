import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeKt126StoredSnapshot,encodeKt126StoredSnapshot} from './kt134-kt126-snapshot-decoder.mjs';
import {createKt134NativeStage1Completion} from './kt134-native-stage1-completion.mjs';
const CASE='7d895a17-e947-4c61-9f31-7e887cef0117';
const HASH='a'.repeat(64);
const ORIGIN='https://tpu-plovdiv-kt134-test.emilgergov.workers.dev';
const intake={
 archive_name:'synthetic.zip',
 files:[{name:'01_notification.pdf'},{name:'02_prior_letter.pdf'},{name:'03_objection.pdf'}],
 document_texts:[
  {source:'01_notification.pdf',text:'Известие за първоначално инвестиционно предложение.'},
  {source:'02_prior_letter.pdf',text:'Предходно писмо по чл. 2, ал. 2.'},
  {source:'03_objection.pdf',text:'Актуално възражение срещу предходно писмо по преписката.'}
 ]};
const req=(x={})=>new Request(ORIGIN+'/kt134/new-case/complete-stage1',{
 method:'POST',headers:{origin:ORIGIN,cookie:'kt125_session=synthetic',
 'content-type':'application/json'},
 body:JSON.stringify({caseId:CASE,sha256:HASH,intake,...x})});
const json=x=>new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}});
const response=()=>json({caseId:CASE,stage:1,status:'stage1_documentary_proposal',
 author:{leadingDocumentId:'03_objection.pdf'},reviewer:{leadingDocumentId:'03_objection.pdf'},
 reviewerStatus:'completed',selected:{
  leadingDocumentId:'03_objection.pdf',rationale:'Текущо възражение след предходното писмо.',
  subject:'Разглеждане на възражение',scope:'Преразглеждане на последното писмо',
  currentRequest:'Иска промяна на предходен извод'}});
test('real native case ACL, original digest and shared case state are required',async()=>{
 let saved;
 const nativeFetch=async request=>{
  const path=new URL(request.url).pathname;
  if(path==='/kt126/registry/'+CASE&&request.method==='GET')
   return json({record:{case_id:CASE,revision:1,internal_number:'EG-2026-000016'},state:{}});
  if(path==='/kt126/registry/'+CASE+'/source')return json({file:{complete:1,sha256:HASH}});
  if(path==='/kt126/registry/'+CASE+'/state'){
   saved=await request.json();
   assert.equal(saved.revision,1);
   return json({record:{case_id:CASE,revision:2,internal_number:'EG-2026-000016'}});
  }
  throw Error('Unexpected native path: '+path);
 };
 let sent;
 const egFetch=async(_,init)=>{sent=JSON.parse(init.body);return response()};
 const run=createKt134NativeStage1Completion({nativeFetch,egFetch,egAccessToken:'synthetic'});
 const x=await run({request:req()});
 assert.equal(x.status,'stage1_completed');
 assert.equal(x.stage,2);
 assert.equal(x.internalNumber,'EG-2026-000016');
 assert.equal(sent.documents.length,3);
 assert.equal(saved.state.state.leadingDocument.sourceId,'03_objection.pdf');
 assert.equal(saved.state.globals.KT80WorkflowState.intake.document_texts.length,3);
 assert.equal(saved.state.globals.KT134AutomaticStage1.completed,true);
 assert.equal(saved.state.values.kt80SubjectConfirmation,false);
 assert.equal(saved.state.values.kt80ScopeConfirmation,false);
 assert.equal(saved.state.globals.KT134AutomaticStage1.reviewerStatus,'completed');
});
test('bad original digest blocks EG and state mutation',async()=>{
 let egCalls=0,saveCalls=0;
 const nativeFetch=async request=>{
  const p=new URL(request.url).pathname;
  if(p.endsWith('/source'))return json({file:{complete:1,sha256:'b'.repeat(64)}});
  if(request.method==='POST'){saveCalls++;return json({})}
  return json({record:{case_id:CASE,revision:1,internal_number:'EG-2026-000016'},state:{}});
 };
 const run=createKt134NativeStage1Completion({
  nativeFetch,egFetch:async()=>{egCalls++;return response()},egAccessToken:'synthetic'});
 await assert.rejects(run({request:req()}),/KT134_STAGE1_ORIGINAL_DIGEST_MISMATCH/);
 assert.equal(egCalls,0);assert.equal(saveCalls,0);
});
test('reviewer must choose a real document, never a fake leader',async()=>{
 let writes=0;
 const nativeFetch=async request=>{
  if(new URL(request.url).pathname.endsWith('/source'))return json({file:{complete:1,sha256:HASH}});
  if(request.method==='POST')writes++;
  return json({record:{case_id:CASE,revision:1,internal_number:'EG-2026-000016'},state:{}});
 };
 const wrong=json({caseId:CASE,status:'stage1_documentary_proposal',
  selected:{leadingDocumentId:'invented.pdf',rationale:'Invented',subject:'Subject',scope:'Scope'}});
 const run=createKt134NativeStage1Completion({nativeFetch,
  egFetch:async()=>wrong,egAccessToken:'synthetic'});
 await assert.rejects(run({request:req()}),/KT134_STAGE1_LEADING_DOCUMENT_UNVERIFIED/);
 assert.equal(writes,0);
});

test('large E1 inputs reach both roles in bounded waves and stay complete in KT126 state',async()=>{
 const {createKt134Stage1LeadingHandler}=await import('../cloudflare/ai-author-v27/src/kt134-stage1-leading.mjs');
 const document_texts=Array.from({length:61},(_,i)=>({
  source:'Документ-'+i+'.txt',
  text:'Ж🙂 '.repeat(i===60?19000:700)+' край '+i
 }));
 const largeIntake={...intake,document_texts,files:document_texts.map(d=>({name:d.source}))};
 assert.ok(Buffer.byteLength(JSON.stringify(largeIntake))>180000);
 const prior=await encodeKt126StoredSnapshot({
  state:{intake:{priorEvidence:'доказателство'.repeat(16000)}},
  globals:{registeredCaseValue:'запазен регистър'}
 });
 assert.equal(prior.format,'KT126-GZIP-1');
 const delivered={author:new Map(),reviewer:new Map()};
 const waveCounts=[];
 const handler=createKt134Stage1LeadingHandler({fetchImpl:async(_url,options)=>{
  const {input}=JSON.parse(options.body);
  const role=input[0].content.startsWith('Ти си EG Автор')?'author':'reviewer';
  const context=JSON.parse(input[1].content);
  for(const d of context.documents){
   const parts=delivered[role];
   parts.set(d.id,(parts.get(d.id)||'')+d.text);
  }
  const last=context.documents.at(-1);
  // Only the reviewer retains its running choice in the next wave.
  const choice=role==='reviewer'&&context.previous?context.previous.leadingDocumentId:last.id;
  const message={caseId:CASE,leadingDocumentId:choice,subject:'Предмет',scope:'Обхват',
   rationale:'Мотиви',currentRequest:'Искане'};
  return json({output:[{content:[{type:'output_text',text:JSON.stringify(message)}]}]});
 }});
 let saved;
 const nativeFetch=async request=>{
  assert.equal(request.headers.get('Cookie'),'kt125_session=synthetic');
  const pathname=new URL(request.url).pathname;
  if(pathname.endsWith('/source'))return json({file:{complete:1,sha256:HASH}});
  if(pathname.endsWith('/state')){
   saved=await request.json();
   return json({record:{case_id:CASE,revision:2,internal_number:'EG-2026-000016'}});
  }
  return json({record:{case_id:CASE,revision:1,internal_number:'EG-2026-000016'},state:prior});
 };
 const complete=createKt134NativeStage1Completion({
  nativeFetch,egAccessToken:'synthetic',
  egFetch:async(url,init)=>{
   assert.ok(Buffer.byteLength(init.body)<=98000);
   waveCounts.push(JSON.parse(init.body).documents.length);
   return handler(new Request(url,init),{OPENAI_API_KEY:'synthetic-api-key',AI_AUTHOR_ACCESS_TOKEN:'synthetic'});
  }
 });
 const result=await complete({request:req({intake:largeIntake})});
 assert.equal(result.status,'stage1_completed');
 assert.equal(result.expertApproved,false);
 assert.equal(saved.revision,1);
 assert.ok(waveCounts.length>1);
 for(const role of Object.values(delivered))assert.deepEqual([...role],document_texts.map(d=>[d.source,d.text]));
 assert.equal(saved.state.format,'KT126-GZIP-1');
 assert.ok(Buffer.byteLength(JSON.stringify(saved))<900000);
 const restored=await decodeKt126StoredSnapshot(saved.state);
 assert.deepEqual(restored.state.intake.document_texts,document_texts);
 assert.deepEqual(restored.state.intake.files,largeIntake.files);
 assert.equal(restored.globals.registeredCaseValue,'запазен регистър');
});

test('EG rejects a forged E1 continuation before asking either role',async()=>{
 const {createKt134Stage1LeadingHandler}=await import('../cloudflare/ai-author-v27/src/kt134-stage1-leading.mjs');
 const handle=createKt134Stage1LeadingHandler({fetchImpl:()=>assert.fail('provider called')});
 const body={caseId:CASE,stage:1,projectOnly:true,archiveSha256:HASH,evidenceRevision:1,
  documents:[{id:'current',fileName:'current.txt',text:'Актуален текст'}],
  previous:{caseId:CASE,leadingDocumentId:'invented',subject:'Предмет',scope:'Обхват',
   rationale:'Мотиви',currentRequest:'Искане'},previousProof:'a'.repeat(64)};
 const result=await handle(new Request('https://eg.example/kt134/stage1-leading',{
  method:'POST',headers:{Authorization:'Bearer synthetic'},body:JSON.stringify(body)
 }),{OPENAI_API_KEY:'synthetic-api-key',AI_AUTHOR_ACCESS_TOKEN:'synthetic'});
 assert.equal(result.status,422);
 assert.equal((await result.json()).error,'INVALID_E1_PREVIOUS_CONTEXT');
});
