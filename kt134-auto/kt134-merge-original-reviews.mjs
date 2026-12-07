import {ORIGINAL_TEXT_PART_BYTES} from './kt134-original-dossier-review.mjs';

const encoder=new TextEncoder();
const payloadBytes=value=>encoder.encode(JSON.stringify(value)).length;
const roles=['author','reviewer'];
const summaryBytes=4096;
function fail(code){throw Object.assign(new Error(code),{code});}

// Summaries are analytical aids. Each input remains independently attributable
// to the stored original and no summary is promoted to an established fact.
export async function mergeOriginalReviews(originals,merge){
 const states=Object.fromEntries(roles.map(role=>[role,{summary:'',entries:[],count:0}]));
 async function flush(role){
  const state=states[role];
  if(!state.entries.length)return;
  const body={previous:state.summary,entries:state.entries};
  const result=await merge(role,body);
  if(result?.role!==role||result.status!=='reviewed'||typeof result.findings!=='string'||
     !result.findings.trim()||payloadBytes(result.findings)>summaryBytes)
   fail('EG_ORIGINAL_MERGE_INCOMPLETE');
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
    let findings='',section=1;
    const queue=async()=>{
     const item={...reference,section:section++,findings};
     const candidate={previous:state.summary,entries:[...state.entries,item]};
     if(payloadBytes(candidate)>ORIGINAL_TEXT_PART_BYTES)await flush(role);
     if(payloadBytes({previous:state.summary,entries:[item]})>ORIGINAL_TEXT_PART_BYTES)
      fail('EG_ORIGINAL_MERGE_METADATA_TOO_LARGE');
     state.entries.push(item);
    };
    let bytes=0;
    for(const point of part.findings){
     const pointBytes=encoder.encode(JSON.stringify(point)).length-2;
     if(bytes+pointBytes>summaryBytes){await queue();findings='';bytes=0;}
     findings+=point;
     bytes+=pointBytes;
    }
    await queue();
    state.count++;
   }
  }
 }
 for(const role of roles)await flush(role);
 const merged={filename:'Обобщен преглед на оригиналите',archive:null};
 for(const role of roles){
  const {summary,count}=states[role];
  if(!count)fail('EG_ORIGINAL_MERGE_COVERAGE_INVALID');
  merged[role]=[{documentId:'KT134_ORIGINAL_REVIEW_MERGE',pageNumber:1,status:'reviewed',aggregate:true,
   findings:'Поетапен преглед на '+count+' порции. Констатациите подлежат на сверка с оригиналите.\n'+summary}];
 }
 return [merged];
}
