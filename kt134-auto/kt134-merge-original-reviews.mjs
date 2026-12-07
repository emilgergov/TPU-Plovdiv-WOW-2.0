export {partitionReviewText} from '../vt03/kt80/integration/kt134-partition-review-text.mjs';
import {partitionReviewText} from '../vt03/kt80/integration/kt134-partition-review-text.mjs';
import {ORIGINAL_TEXT_PART_BYTES} from './kt134-original-dossier-review.mjs';

const encoder=new TextEncoder();
const payloadBytes=value=>encoder.encode(JSON.stringify(value)).length;
const digest=async value=>Array.from(new Uint8Array(
 await crypto.subtle.digest('SHA-256',encoder.encode(value))),
 byte=>byte.toString(16).padStart(2,'0')).join('');
const roles=['author','reviewer'];
function fail(code){throw Object.assign(new Error(code),{code});}

// Summaries are analytical aids. Each input remains independently attributable
// to the stored original and no summary is promoted to an established fact.
export async function mergeOriginalReviews(originals,merge){
 const states=Object.fromEntries(roles.map(role=>[role,{summary:'',sealed:[],entries:[],count:0,batches:0,sections:0,chain:''}]));
 async function flush(role){
  const state=states[role];
  if(!state.entries.length)return;
  const body={previous:state.summary,entries:state.entries};
  const expected=await digest(JSON.stringify(body));
  const result=await merge(role,body);
  const reason=result?.inputSha256!==expected?'receipt_digest':
   result.role!==role?'receipt_role':result.status!=='reviewed'?'receipt_status':
   typeof result.findings!=='string'||!result.findings.trim()?'empty_findings':null;
  if(reason){
   console.warn('KT134 original merge rejected',{role,batch:state.batches+1,reason});
   fail('EG_ORIGINAL_MERGE_INCOMPLETE');
  }
  state.chain=await digest(JSON.stringify([role,state.chain,expected]));
  state.batches++;
  state.sections+=state.entries.length;
  state.summary=result.findings;
  state.entries=[];
 }
 const seen=new Set();
 for(const record of originals){
  const {author,reviewer}=record;
  if(!Array.isArray(author)||!author.length||!Array.isArray(reviewer)||reviewer.length!==author.length)
   fail('EG_ORIGINAL_MERGE_COVERAGE_INVALID');
  for(const [index,entry] of author.entries()){
   const second=reviewer[index];
   if(!entry||!second||typeof entry.documentId!=='string'||!entry.documentId||entry.documentId!==second.documentId||
      entry.pageNumber!==index+1||second.pageNumber!==entry.pageNumber)
    fail('EG_ORIGINAL_MERGE_COVERAGE_INVALID');
   const identity=JSON.stringify([entry.documentId,entry.pageNumber]);
   if(seen.has(identity))fail('EG_ORIGINAL_MERGE_COVERAGE_INVALID');
   seen.add(identity);
   for(const role of roles){
    const part=record[role][index];
    if(!['reviewed','unreadable'].includes(part.status)||typeof part.findings!=='string'||!part.findings.trim())
     fail('EG_ORIGINAL_MERGE_COVERAGE_INVALID');
    const state=states[role];
    const reference={filename:record.filename,archive:record.archive,documentId:part.documentId,
     pageNumber:part.pageNumber,status:part.status};
    // Partition a single exceptionally long review too. Splitting by code
    // point preserves Unicode and the JSON budget also includes escaping.
    let section=1;
    for(const findings of partitionReviewText(part.findings)){
     const item={...reference,section:section++,findings};
     const candidate={previous:state.summary,entries:[...state.entries,item]};
     if(payloadBytes(candidate)>ORIGINAL_TEXT_PART_BYTES)await flush(role);
     if(state.summary&&payloadBytes({previous:state.summary,entries:[item]})>ORIGINAL_TEXT_PART_BYTES){
      // A long but valid response is retained as a separate review segment.
      // Carrying it forward would crowd out input that has not been reviewed.
      state.sealed.push(state.summary);
      state.summary='';
     }
     if(payloadBytes({previous:state.summary,entries:[item]})>ORIGINAL_TEXT_PART_BYTES)
      fail('EG_ORIGINAL_MERGE_METADATA_TOO_LARGE');
     state.entries.push(item);
    }
    state.count++;
   }
  }
 }
 for(const role of roles)await flush(role);
 const merged={filename:'Обобщен преглед на оригиналите',archive:null};
 for(const role of roles){
  const {summary,sealed,count,batches,sections,chain}=states[role];
  if(!count)fail('EG_ORIGINAL_MERGE_COVERAGE_INVALID');
  merged[role]=[{documentId:'KT134_ORIGINAL_REVIEW_MERGE',pageNumber:1,status:'reviewed',aggregate:true,coverage:{pages:count,sections,batches,sha256:chain},
   findings:'Поетапен преглед на '+count+' порции. Констатациите подлежат на сверка с оригиналите.\n'+[...sealed,summary].filter(Boolean).join('\n\n')}];
 }
 return [merged];
}
