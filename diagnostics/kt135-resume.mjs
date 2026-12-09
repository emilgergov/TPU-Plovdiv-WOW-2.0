import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function readJson(path){
 try{return JSON.parse(await readFile(path,'utf8'));}
 catch(error){if(error.code!=='ENOENT')throw error;return null;}
}
export async function saveJson(path,value){
 const temporary=path+'.'+randomUUID()+'.tmp';
 await writeFile(temporary,JSON.stringify(value,null,2),{mode:0o600,flag:'wx'});
 await rename(temporary,path);
}
const textOf=output=>output.flatMap(item=>item.content??[])
 .filter(item=>item.type==='output_text').map(item=>item.text).join('\n').trim();

export async function openCheckpoint({root,model,commonHash,legacyRoot,originalIndex,evidenceOnly=false}){
 await mkdir(root,{recursive:true,mode:0o700});
 const file=join(root,model+'.json');
 const existing=await readJson(file);
 if(existing){
  assert.equal(existing.schema,1,'Unknown checkpoint schema');
  assert.equal(existing.commonHash,commonHash,'Frozen evidence changed');
  assert.equal(existing.model,model,'Model changed');
  return {state:existing,save:()=>saveJson(file,existing)};
 }
 const state={schema:1,model,commonHash,operations:{},events:[],receipts:{},legacyLookups:[]};
 if(legacyRoot){
  const legacy=await readJson(join(legacyRoot,model+'.json'));
  assert.ok(legacy,'Legacy model report unavailable');
  assert.equal(legacy.model,model);
  assert.equal(legacy.commonHash,commonHash,'Legacy evidence changed');
  const rows=legacy.rows??(evidenceOnly&&legacy.completed&&legacy.events
   ? legacy.completed.filter(row=>/^extraction:[0-9]+$/.test(row.id)).map(row=>({
    stage:'extraction',index:Number(row.id.split(':')[1]),model,status:'completed',text:row.text
   })) : null);
  assert.ok(Array.isArray(rows),'Unsupported saved model report');
  for(const [position,row] of rows.filter(row=>row.stage==='extraction').entries()){
   const index=row.index??position;
   const original=originalIndex[index];
   assert.ok(original&&row.model===model&&typeof row.text==='string','Legacy extraction lacks a verified source');
   if(row.status==='completed'&&row.text.trim()){
    state.operations['extraction:'+index]={status:'done',text:row.text,imported:true,source:original};
   }else if(row.status==='incomplete'&&row.error==='max_output_tokens'&&row.text.trim()){
    state.operations['extraction:'+index]={status:'ready',segments:[row.text],imported:true,source:original};
   }else throw Error('Unsupported legacy extraction result');
  }
  state.events=(legacy.events??rows).map(({text,toolTrace,...event})=>({...event,imported:true}));
  const seen=new Set();
  for(const row of rows.filter(row=>row.stage==='preliminary')){
   for(const item of row.toolTrace??[]){
    if(!item.name)continue;
    const fingerprint=digest([item.name,item.args,item.resultDigest]);
    if(seen.has(fingerprint))continue;
    seen.add(fingerprint);
    state.legacyLookups.push(item);
   }
  }
  // Old reports kept fingerprints, not API output items. A legacy tool round
  // with no final text cannot be reattached to a store:false conversation.
  state.legacyPreliminaryNeedsContinuation=!evidenceOnly&&state.legacyLookups.length>0;
  for(const row of rows.filter(row=>!evidenceOnly&&row.stage!=='extraction'&&row.status==='completed'&&!row.toolRound&&row.text?.trim())){
   assert.ok(!state.operations[row.stage],'Ambiguous legacy stage');
   assert.equal(row.model,model);
   state.operations[row.stage]={status:'done',text:row.text,imported:true};
  }
 }
 await saveJson(file,state);
 return {state,save:()=>saveJson(file,state)};
}

export async function runOperation({checkpoint,id,input,budget,send,readEvidence,beforeSend,retryUncertain=false}){
 const {state,save}=checkpoint;
 const op=state.operations[id]??={status:'ready',segments:[]};
 if(op.status==='done')return op.text;
 const inputDigest=digest(input);
 if(op.inputDigest)assert.equal(op.inputDigest,inputDigest,'Operation input changed');
 else{
  op.inputDigest=inputDigest;
  op.input=structuredClone(input);
  if(op.segments.length)op.input.push({role:'assistant',content:op.segments.join('\n\n')},
   {role:'user',content:'Продължи непълния текст. Провери липсващите факти и страници. Добави само липсващото, без да повтаряш запазения прочит.'});
 }
 if(op.status==='sending'){
  if(!retryUncertain)throw Error('Uncertain API delivery for '+id+'; reconcile billing or explicitly authorize retry');
  op.status='ready';
 }
 for(;;){
  if(op.status==='ready'){
   if(beforeSend){
    await save();
    await beforeSend();
   }
   op.status='sending';
   await save();
   const requestAt=new Date().toISOString();
   const started=performance.now();
   let response;
   try{response=await send(op.input,budget);}
   catch(error){
    state.events.push({operation:id,requestAt,status:'delivery_uncertain',usage:null,
     seconds:(performance.now()-started)/1000,error:error.name});
    await save();
    throw error;
   }
   const {http,data,requestId,seconds}=response;
   const output=data.output??[];
   state.events.push({operation:id,model:data.model??null,http,status:data.status??null,
    usage:data.usage??null,seconds,requestId,requestAt,error:data.error?.code??data.incomplete_details?.reason??null,
    prefixDigest:inputDigest});
   if(http!==200){
    // A documented rejection can be retried after the cause has been resolved.
    // 5xx stays uncertain because the service may already have run inference.
    if(http>=400&&http<500)op.status='ready';
    await save();
    throw Error(data.error?.code??('HTTP '+http));
   }
   assert.equal(data.model,state.model,'Provider returned a different model');
   op.response={status:data.status,reason:data.incomplete_details?.reason,output};
   op.status='received';
   await save();
  }
  const {status,reason,output}=op.response;
  const text=textOf(output);
  if(status==='incomplete'&&reason==='max_output_tokens'){
   if(!text||op.segments.includes(text))throw Error('Output budget reached without new text in '+id);
   op.segments.push(text);
   op.input.push({role:'assistant',content:text},
    {role:'user',content:'Продължи от края. Добави само липсващата част и запази препратките към източниците.'});
  }else if(status==='completed'){
   const calls=output.filter(item=>item.type==='function_call');
   if(!calls.length){
    assert.ok(text,'Provider returned no final text');
    op.text=[...op.segments,text].join('\n\n');
    op.status='done';
    delete op.input;
    delete op.response;
    await save();
    return op.text;
   }
   const answers=[];
   for(const call of calls){
    const args=JSON.parse(call.arguments);
    const key=digest([call.name,call.name==='read_saved'?id:null,args]);
    op.shown??=[];
    let result;
    if(op.shown.includes(key)){
     result={status:'already_in_this_transcript',receipt:key};
    }else{
     if(!Object.hasOwn(state.receipts,key)){
      result=await readEvidence(call.name,args);
      state.receipts[key]=result;
      await save();
     }else result=state.receipts[key];
     answers.push({key,item:{type:'function_call_output',call_id:call.call_id,
      output:Array.isArray(result)?result:JSON.stringify(result)}});
     continue;
    }
    answers.push({key,item:{type:'function_call_output',call_id:call.call_id,output:JSON.stringify(result)}});
   }
   const progress=answers.some(({key})=>!op.shown.includes(key));
   op.input.push(...output,...answers.map(({item})=>item));
   op.shown.push(...answers.map(({key})=>key));
   if(!progress){
    if(op.warned)throw Error('Repeated identical calls without progress in '+id);
    op.input.push({role:'user',content:'Резултатите от тези справки вече са по-горе. Използвай ги, поискай различен източник или завърши преценката.'});
   }
   op.warned=!progress;
  }else throw Error('Incomplete stage '+id+' '+(reason??status));
  delete op.response;
  op.status='ready';
  await save();
 }
}
