import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,unzipSync} from 'fflate';
import {createDraftWordAdapter} from './kt134-auto-word-adapter.mjs';

// Only a synthetic document. KT120 is the existing, read-only approved template.
test('real Word ZIP retains the approved institutional header, footer and logo',async()=>{
 const fflate={zipSync,unzipSync};
 globalThis.window={fflate};
 const word=createDraftWordAdapter({fflate,templateWindow:globalThis.window});
 const bytes=await word.buildDraft({
  caseId:'EG-TEST-000001',status:'draft',panelId:17,
  documentTitle:'Отговор по жалба',
  content:'Относно: „Разглеждане на възражение“ в ПИ 12345\nУведомяваме Ви, че на основание чл. 31, ал. 1 се предлага мотивиран проект.\nВъзражението се разглежда в пределите на приложимия ред.'
 });
 assert.equal(bytes[0],80);assert.equal(bytes[1],75);
 const pack=unzipSync(bytes);
 for(const path of ['word/document.xml','word/header1.xml','word/footer1.xml',
   'word/media/crest.png','word/media/eco.png','word/styles.xml','word/_rels/document.xml.rels']){
  assert.ok(pack[path]&&pack[path].length>0,'Missing institutional DOCX part: '+path);
 }
 const xml=new TextDecoder().decode(pack['word/document.xml']);
 const header=new TextDecoder().decode(pack['word/header1.xml']);
 const footer=new TextDecoder().decode(pack['word/footer1.xml']);
 assert.match(header,/Регионална инспекция по околната среда и водите/u);
 assert.match(footer,/4000, гр. Пловдив/u);
 assert.match(xml,/ОТГОВОР ПО ЖАЛБА/u);
 assert.match(xml,/Разглеждане на възражение/u);
 assert.equal((xml.match(/Електронен подпис:/gu)||[]).length,2);
 assert.equal((xml.match(/w:firstLine="567"/gu)||[]).length,3);
 assert.doesNotMatch(xml,/\{\{(?:SUBJECT|DOCUMENT_TITLE|BODY_ANCHOR)\}\}/u);
 assert.match(xml,/<w:b\/>/u);assert.match(xml,/<w:i\/>/u);
});

test('large classic intake crosses the existing Stage4 proxy in waves before Word generation',async t=>{
 const {classicEvidenceSources,reviewClassicEvidence}=await import('../vt03/kt80/integration/kt134-classic-evidence-waves.mjs');
 const {default:worker}=await import('../cloudflare/ai-author-v27/src/worker.js');
 const extracted=Array.from({length:64},(_,i)=>({
  source:'Документ '+i,text:'Ж😀 абзац\n'.repeat(1400)+'КРАЙ '+i
 }));
 const observations=[{factId:'F1',sourceId:'Документ 63',value:'структуриран факт'}];
 const documents=classicEvidenceSources({document_texts:extracted},observations);
 assert.equal(documents.length,65);
 assert.deepEqual(JSON.parse(documents.at(-1).text).evidence,observations[0]);
 assert.ok(Buffer.byteLength(JSON.stringify(documents))>1_000_000);
 const delivered={author:new Map(),reviewer:new Map()};
 t.mock.method(globalThis,'fetch',async (_url,options)=>{
  const {input}=JSON.parse(options.body);
  const review=JSON.parse(input[1].content[1].text);
  for(const entry of review.entries){
   const parts=delivered[activeRole];
   parts.set(entry.index,(parts.get(entry.index)||'')+entry.text);
  }
  return Response.json({status:'completed',output:[{content:[{
   type:'output_text',text:JSON.stringify({status:'reviewed',findings:'Синтетичен преглед'})
  }]}]});
 });
 const caseId='7d895a17-e947-4c61-9f31-7e887cef0117',evidenceRevision=7;
 let activeRole;
 const calls=new Set();
 const result=await reviewClassicEvidence({
  documents,caseContext:{caseId,evidenceRevision},current:()=>true,newRequestId:()=>crypto.randomUUID(),
  send:async packet=>{
   // Simulate the existing KT125 request ceiling and per-operation identity.
   assert.equal(packet.caseId,caseId);
   assert.equal(packet.evidenceRevision,evidenceRevision);
   assert.ok(!calls.has(packet.requestId));
   calls.add(packet.requestId);
   const body=JSON.stringify(packet);
   assert.ok(Buffer.byteLength(body)<85000);
   activeRole=packet.role;
   return worker.fetch(new Request('https://author.example/stage4-proposal',{
    method:'POST',headers:{Authorization:'Bearer synthetic'},body
   }),{OPENAI_API_KEY:'synthetic',AI_AUTHOR_ACCESS_TOKEN:'synthetic'});
  }
 });
 for(const role of Object.values(delivered))assert.deepEqual([...role.values()],documents.map(d=>d.text));
 assert.ok(calls.size>2);
 const fflate={zipSync,unzipSync};
 const word=createDraftWordAdapter({fflate,templateWindow:{fflate}});
 const doc=await word.buildDraft({caseId,status:'draft',panelId:17,
  documentTitle:'Отговор по жалба',content:'Относно: преглед\n'+result[0].reviewer[0].findings});
 const xml=new TextDecoder().decode(unzipSync(doc)['word/document.xml']);
 assert.match(xml,/Прегледани текстове: 65/u);
});
