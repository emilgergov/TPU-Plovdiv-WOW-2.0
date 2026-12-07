import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareSecondaryEvidence} from '../cloudflare/ai-author-v27/src/kt134-secondary-evidence.mjs';

const encoder=new TextEncoder();
const digest=async body=>Buffer.from(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(body)))).toString('hex');
test('secondary requests retain every short source and record without review calls',async()=>{
 const sourceTexts=Array.from({length:25},(_,i)=>({source:'source-'+i,text:'доказателство '+i}));
 const records=Array.from({length:24},(_,i)=>({sourceId:'record-'+i}));
 const result=await prepareSecondaryEvidence(sourceTexts,records,()=>assert.fail('unnecessary review'));
 assert.deepEqual(result,{sourceTexts,documentRecords:records});
});

test('both secondary roles receive full oversized evidence with attributable coverage',async()=>{
 const sourceTexts=Array.from({length:32},(_,i)=>({source:'source-'+i,text:'Ж😀'.repeat(1400)+'КРАЙ-'+i}));
 const records=Array.from({length:24},(_,i)=>({sourceId:'record-'+i,note:'Приложение '+i}));
 const delivered={author:new Map(),reviewer:new Map()};
 const result=await prepareSecondaryEvidence(sourceTexts,records,async(role,body)=>{
  assert.ok(encoder.encode(JSON.stringify(body)).length<=16384);
  for(const entry of body.entries){
   const evidence=delivered[role];
   evidence.set(entry.documentId,(evidence.get(entry.documentId)||'')+entry.findings);
  }
  return {role,status:'reviewed',findings:'Синтетичен преглед '+role,inputSha256:await digest(body)};
 });
 assert.deepEqual(result.sourceTexts,[]);
 assert.deepEqual(result.documentRecords,[]);
 for(const role of ['author','reviewer']){
  for(const [kind,rows] of Object.entries({sourceTexts,documentRecords:records})){
   for(const [index,evidence] of rows.entries()){
    const data=delivered[role].get('KT134_SECONDARY:'+kind+':'+index);
    assert.deepEqual(JSON.parse(data).evidence,evidence);
   }
  }
  assert.equal(result.reviewed[0][role][0].coverage.pages,56);
  assert.match(result.reviewed[0][role][0].coverage.sha256,/^[a-f0-9]{64}$/);
 }
});

test('secondary processing fails when EG cannot attest the original bytes',async()=>{
 await assert.rejects(prepareSecondaryEvidence([{source:'last',text:'А'.repeat(40000)}],[],
  async(role)=>({role,status:'reviewed',findings:'Непотвърдено',inputSha256:'0'.repeat(64)})),
 /EG_ORIGINAL_MERGE_INCOMPLETE/);
});
