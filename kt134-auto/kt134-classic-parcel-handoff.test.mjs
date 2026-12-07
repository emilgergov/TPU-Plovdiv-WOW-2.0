import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {collectStageEvidence,verifyStageEvidence} from '../vt03/kt80/integration/kt95-stage-evidence-handoff.mjs';

const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
const ids=Array.from({length:6},(_,index)=>'47295.66.'+(237+index));
async function workbench(){
 const html=await read('vt03/kt80/KT134_PANEL15_VISUAL_TEST.html');
 const {window}=new JSDOM(html,{runScripts:'outside-only'});
 const doc=window.document;
 if(doc.readyState==='loading')await new Promise(resolve=>doc.addEventListener('DOMContentLoaded',resolve,{once:true}));
 const $=id=>doc.getElementById(id);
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
 state.intake={classification:{leading_candidates:[],mentioned_candidates:ids},evidence:[]};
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
