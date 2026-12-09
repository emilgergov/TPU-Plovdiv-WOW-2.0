import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {professionalTasks,runProfessionalStages} from './kt135-professional.mjs';
import {digest,openCheckpoint,readJson,runOperation} from './kt135-resume.mjs';

const source=process.env.KT135_SAVED_REPORT;
const model='gpt-6.2-sol';
for(const mechanism of ['classic','automatic']){
 test(mechanism+' preserves evidence and resumes a genuine incomplete project',{skip:!source},async()=>{
  const common=await readJson(join(source,'common-input.json'));
  const root=await mkdtemp(join(tmpdir(),'kt135-professional-'));
  try{
   const options={root,model,commonHash:digest(common),legacyRoot:source,
    originalIndex:common.originalIndex,evidenceOnly:true};
   let checkpoint=await openCheckpoint(options);
   assert.ok(common.originalIndex.length>0);
   assert.deepEqual(Object.keys(checkpoint.state.operations),common.originalIndex.map((_,i)=>'extraction:'+i));
   assert.ok(checkpoint.state.events.every(event=>event.imported));
   const requests=[];
   let partial=false;
   let permitCompletion=false;
   const reply=(status,text)=>({
    http:200,seconds:0,data:{status,model,usage:{input_tokens:1,output_tokens:1},
     ...(status==='incomplete'?{incomplete_details:{reason:'max_output_tokens'}}:{}),
     output:[{content:[{type:'output_text',text}]}]}
   });
   const ask=(id,stage,extra,visible)=>runOperation({
    checkpoint,id,budget:64,input:[{role:'system',content:professionalTasks[stage]??stage},...extra],
    send:async input=>{
     requests.push(id);
     if(id!=='document')return reply('completed','Симулирана самостоятелна преценка');
     assert.ok(visible('author'));
     assert.match(JSON.stringify(input),/Съдържателно несъответствие/);
     if(!partial){partial=true;return reply('incomplete','Действително получен начален текст');}
     if(!permitCompletion)return {http:429,seconds:0,data:{error:{code:'simulated_interruption'}}};
     assert.match(JSON.stringify(input),/Действително получен начален текст/);
     return reply('completed','Действително получено продължение');
    }
   });
   const review=async(stage,visible)=>{
    if(stage==='preliminary'){
     assert.ok(visible('extraction:0'));
     for(const key of ['author','subject','qualification','comparison'])assert.equal(visible(key),false);
     await ask(stage,stage,[],visible);
     return null;
    }
    assert.ok(visible('author'));
    return {status:'review_unavailable',issue:'Съдържателно несъответствие'};
   };
   await assert.rejects(runProfessionalStages({mechanism,ask,review}),/simulated_interruption/);
   checkpoint=await openCheckpoint(options);
   assert.equal(checkpoint.state.operations.document.text,undefined);
   assert.deepEqual(checkpoint.state.operations.document.segments,['Действително получен начален текст']);
   permitCompletion=true;
   const next=requests.length;
   await runProfessionalStages({mechanism,ask,review});
   assert.deepEqual(requests.slice(next),['document']);
   assert.equal(checkpoint.state.operations.document.text,
    'Действително получен начален текст\n\nДействително получено продължение');
  }finally{await rm(root,{recursive:true,force:true});}
 });
}

test('expert selection is applied only after independent review and produces a distinct document',async()=>{
 const order=[];
 for(const mechanism of ['classic','automatic']){
  await runProfessionalStages({mechanism,expertPanel:9,
   ask:async(id,stage,extra,visible)=>{
    order.push(id);
    if(stage==='author')assert.equal(visible('preliminary'),false);
    if(stage==='reassessment')assert.equal(JSON.parse(extra[0].content).expertPanel,9);
    if(stage==='document'){
     assert.equal(visible('reassessment:9'),true);
     assert.equal(visible('reassessment:4'),false);
     assert.equal(visible('document'),false);
    }
   },
   review:async(id,visible)=>{
    order.push(id);
    if(id==='preliminary')assert.equal(visible('author'),false);
    if(id==='comparison')assert.equal(visible('author'),true);
   }
  });
 }
 const one=['subject','qualification','author','preliminary','comparison','reassessment:9','document:9'];
 assert.deepEqual(order,[...one,...one]);
});
