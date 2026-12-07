import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {gzipSync} from 'node:zlib';
import {collectStageEvidence,verifyStageEvidence} from '../vt03/kt80/integration/kt95-stage-evidence-handoff.mjs';

const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
const tick=()=>new Promise(setImmediate);
const caseId='11111111-1111-4111-8111-111111111111';
const caseStatus=url=>url==='/kt134/case-status?caseId='+caseId;
const caseVersion=()=>Response.json({caseId,revision:37});
const proposal=()=>Response.json({decision:'REQUIRED',reason:'Предложение за ГИС проверка.',
 spatialVerification:'NOT_PERFORMED'});

const ids=Array.from({length:6},(_,index)=>'47295.66.'+(237+index));
async function workbench(){
 const html=await read('vt03/kt80/KT83_VT02_P1_P6_VISUAL_TEST.html');
 const {window}=new JSDOM(html,{runScripts:'outside-only'});
 const doc=window.document;
 if(doc.readyState==='loading')await new Promise(resolve=>doc.addEventListener('DOMContentLoaded',resolve,{once:true}));
 const $=id=>doc.getElementById(id);
 window.KT126Registry={current:()=>({case_id:caseId,revision:36})};
 window.fetch=async url=>caseStatus(url)?caseVersion():proposal();

 window.KT80KT53={validate:()=>({ok:true,scope:$('kt80ScopeText').value,expertConfirmed:true})};
 window.KT80DashboardOpenStage=step=>doc.dispatchEvent(new window.CustomEvent('kt80:stage-open',{detail:{step}}));
 for(const asset of [
  'vt03/v26-test/v26-parcel-editor.js',
  'vt03/kt80/KT83_WORKFLOW_CASE_V591.js',
  'vt03/kt80/KT82_NORMATIVE_GATE_V585.js',
  'vt03/kt80/KT82_STAGE3_CONSOLIDATED_V600.js',
  'vt03/kt80/KT82_A_EVIDENCE_INVALIDATION_V602.js',
  'KT134/integration/KT134_SPATIAL_GATE_CONSISTENCY.js',
  'vt03/kt80/integration/kt83-p2-automatic-pdf1.js'
 ])window.eval(await read(asset));
 const state=window.KT80WorkflowState;
 const stage2=(subject,scope)=>{
  $('kt80SubjectText').value=subject;
  $('kt80ScopeText').value=scope;
  $('kt80SubjectConfirmation').checked=true;
  $('kt80ScopeConfirmation').checked=true;
  $('kt80ToParcels').click();
 };
 return {window,doc,$,state,stage2};
}

test('confirmed six-site scope opens GIS once, gates PDF1 on six verified results, and retains Stage 4/5 evidence',async t=>{
 const {window,doc,$,state,stage2}=await workbench();
 t.after(()=>window.close());
 state.intake={classification:{leading_candidates:[],mentioned_candidates:ids},
  evidence:ids.flatMap(id=>[{id,role:'mentioned'},{id,role:'neighbour'}])};
 const cadastre=[];
 let pdfCalls=0;
 const geom={type:'Polygon',coordinates:[[[24.6,42.1],[24.61,42.1],[24.61,42.11],[24.6,42.1]]]};
 const zones=Array.from({length:32},()=>({geometry:geom}));
 window.KT80FreeGIS={getMap:()=>({zones})};
 $('kt80FindParcels').addEventListener('click',()=>{
  const parsed=window.V26ParcelEditor.normalize($('kt80ParcelInput').value);
  cadastre.push([...parsed.ids]);
  window.KT80FreeGISResults={ids:[...parsed.ids],results:parsed.ids.map((id,index)=>({
   input:id,status:'Намерен',geojson:{features:[{geometry:geom}]},
   verified_zone_intersections:index===0?['BG0000001']:[],intersection_verified_outside:index!==0
  }))};
  window.KT80PIMaster={getResult:()=>({ids:[...parsed.ids],items:parsed.ids.map(()=>({
   status:'FOUND',profile:{zz:[],zt:[]}
  }))})};
 });
 let pdfOK=false;
 window.KT80PDF1Bridge={async makePDF(){
  pdfCalls++;
  const current=window.KT83P2Automatic.current();
  assert.ok(window.KT83P2SpatialGate.check(current).ok);
  pdfOK=true;
  doc.dispatchEvent(new window.CustomEvent('kt82:pdf1-completed',{detail:{
   ...current,source:current.live,bytes:1024
  }}));
 }};
 stage2('Инвестиционно предложение в поземлени имоти',ids.join(', '));
 assert.deepEqual([...state.subjectConfirmed.parcelIds],ids);
 $('kt80ParcelInput').value='';
 state.subjectConfirmed.parcelIds=[];
 await tick();
 $('kt82GateChoice').value='REQUIRED';
 $('kt82GateConfirm').click();
 assert.deepEqual(cadastre,[ids]);
 assert.equal(pdfCalls,1);
 window.KT83NormativeBridge={getEvidence:()=>({ids,spatialClass:'MIXED',pdfOK})};
 const stage4=collectStageEvidence(window);
 assert.deepEqual(stage4.parcelIds,ids);
 assert.equal(stage4.observations.find(x=>x.factId==='pdf1_created').value,'true');
 assert.ok(verifyStageEvidence(stage4,window),'Stage 5 receives the same case-bound evidence');
 await new Promise(resolve=>window.setTimeout(resolve,300));
 assert.equal(cadastre.length,1);
});

test('mentioned, former and neighbouring parcels do not eliminate the context workflow',async t=>{
 const {window,$,state,stage2}=await workbench();
 t.after(()=>window.close());
 state.intake={classification:{leading_candidates:[],mentioned_candidates:ids},
  evidence:[{id:ids[0],role:'former'},{id:ids[1],role:'neighbour'}]};
 let started=0;
 $('kt80FindParcels').addEventListener('click',()=>started++);
 stage2('Преглед на местоположението','Справка за предишен '+ids[0]+' и съседен '+ids[1]);
 await tick();
 $('kt82GateChoice').value='REQUIRED';
 $('kt82GateConfirm').click();
 assert.equal($('kt80ParcelInput').value,'');
 assert.equal(window.KT80Stage3Result.status,'LOCATION_GAP');
 assert.equal(started,0);
});

test('archive handoff respects a manually selected valid parcel',async t=>{
 const {window,$,state}=await workbench();
 t.after(()=>window.close());
 state.intake={classification:{leading_candidates:[ids[0]]}};
 state.subjectConfirmed={text:ids.join(', '),scope:'Обхват',expertConfirmed:true,scopeConfirmed:true};
 $('kt80ParcelInput').value='47295.66.245';
 window.KT80HandoffConfirmedParcels();
 assert.equal($('kt80ParcelInput').value,'47295.66.245');
 assert.deepEqual([...state.subjectConfirmed.parcelIds],['47295.66.245']);
});

test('actual classic entry shows elapsed EG activity, preserves the expert override and reports technical failure',async t=>{
 const {window,doc,$,state,stage2}=await workbench();
 t.after(()=>window.close());
 let deliver,called=false,clock=0;
 Object.defineProperty(window.performance,'now',{value:()=>clock});
 window.fetch=async(url,options)=>{
  if(caseStatus(url))return caseVersion();
  called=true;
  assert.equal(url,'/kt126/author/scope-improve');
  assert.equal(options.credentials,'same-origin');
  assert.equal(doc.querySelector('.kt134-gate-activity').hidden,false);
  assert.deepEqual(JSON.parse(options.body).parcelIds,ids);
  assert.equal(JSON.parse(options.body).caseId,caseId);
  assert.equal(options.headers['X-KT126-Case'],caseId);
  assert.equal(options.headers['X-KT126-Revision'],'37');
  return new Promise(resolve=>{deliver=resolve;});
 };
 stage2('Инвестиционно предложение',ids.join(', '));
 await tick();
 assert.ok(called);
 assert.equal($('kt82GateConfirm').disabled,true);
 assert.match(doc.querySelector('.kt134-gate-activity').textContent,/ЕГ Авторът анализира предмета и обхвата/u);
 assert.equal(doc.querySelector('.kt134-gate-activity time').textContent,'00:00');
 clock=1000;
 await new Promise(resolve=>window.setTimeout(resolve,1100));
 assert.equal(doc.querySelector('.kt134-gate-activity time').textContent,'00:01');
 $('kt82GateChoice').value='NOT_REQUIRED';
 $('kt82GateChoice').dispatchEvent(new window.Event('change'));
 deliver(Response.json({decision:'REQUIRED',reason:'Относим пространствен въпрос.',spatialVerification:'NOT_PERFORMED'}));
 await tick();
 assert.equal(doc.querySelector('.kt134-gate-activity').hidden,true);
 assert.equal($('kt82GateChoice').value,'NOT_REQUIRED');
 assert.match($('kt82GateReason').textContent,/Относим пространствен въпрос/u);
 $('kt82GateConfirm').click();
 assert.equal(state.step,4);
 assert.equal(state.normativeGate.expertOverride,true);
 window.fetch=async url=>caseStatus(url)?caseVersion():Response.json({}, {status:504});
 stage2('Инвестиционно предложение',ids.join(', '));
 await tick();
 assert.match($('kt82GateReason').textContent,/не върна отговор/u);
 assert.equal($('kt82GateConfirm').disabled,false);
});

test('EG orientation returns only advisory reasons and never asserts spatial findings',async t=>{
 const {default:worker}=await import('../cloudflare/ai-author-v27/src/worker.js');
 t.mock.method(globalThis,'fetch',async (_url,opts)=>{
  const data=JSON.parse(opts.body);
  assert.match(data.input[0].content,/Не приемай, че има или няма пресичане/u);
  return Response.json({output:[{content:[{type:'output_text',text:'{"basis":"DOCUMENTARY_ONLY","intersection":"does not intersect"}'}]}]});
 });
 const response=await worker.fetch(new Request('https://eg.invalid/scope-improve',{method:'POST',
  headers:{Authorization:'Bearer synthetic','Content-Type':'application/json'},
  body:JSON.stringify({task:'kt134_spatial_orientation',caseId,subject:'Предмет',scope:'Обхват',parcelIds:ids})
 }),{OPENAI_API_KEY:'synthetic',AI_AUTHOR_ACCESS_TOKEN:'synthetic'});
 assert.equal(response.status,200);
 const data=await response.json();
 assert.equal(data.spatialVerification,'NOT_PERFORMED');
 assert.equal(data.expertAcceptanceRequired,true);
 assert.doesNotMatch(JSON.stringify(data),/does not intersect/u);
});

test('EG retries a revision race only when the latest archived confirmation still matches',async t=>{
 const {window,stage2,$}=await workbench();
 t.after(()=>window.close());
 const revisions=[];
 const subject='Инвестиционно предложение',scope=ids.join(', ');
 let savedScope=scope;
 Object.assign(window,{Response,Blob,DecompressionStream});
 window.fetch=async (url,options)=>{
  if(caseStatus(url))return caseVersion();
  if(url==='/kt126/registry/'+caseId){
   const state={format:'KT126-1',values:{kt80ParcelInput:ids.join('; ')},
    state:{subjectConfirmed:{text:subject,scope:savedScope,scopeConfirmed:true,expertConfirmed:true}}};
   return Response.json({record:{case_id:caseId,revision:38},
    state:{format:'KT126-GZIP-1',payload:gzipSync(JSON.stringify(state)).toString('base64')}});
  }
  assert.equal(JSON.parse(options.body).caseId,options.headers['X-KT126-Case']);
  revisions.push(options.headers['X-KT126-Revision']);
  return revisions.at(-1)==='37'?Response.json({
   error:'Преписката е променена по време на анализа. Закъснелият резултат не се прилага.'
  },{status:409}):proposal();
 };
 stage2(subject,scope);
 while($('kt82GateConfirm').disabled)await tick();
 assert.deepEqual(revisions,['37','38']);
 assert.match($('kt82GateProposal').textContent,/ЕГ предлага/u);
 revisions.length=0;savedScope='Различен обхват от по-нова редакция';
 stage2(subject,scope);
 while($('kt82GateConfirm').disabled)await tick();
 assert.deepEqual(revisions,['37']);
 assert.match($('kt82GateReason').textContent,/Преписката е променена/u);
 assert.equal($('kt82GateConfirm').disabled,false);
});
