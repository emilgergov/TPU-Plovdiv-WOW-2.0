import {partitionReviewText} from './kt134-partition-review-text.mjs';

const bytes=value=>new TextEncoder().encode(JSON.stringify(value)).length;

export function classicEvidenceSources(intake,observations){
 const extracted=Array.isArray(intake?.document_texts)?intake.document_texts:[];
 const records=[];
 for(const [kind,rows] of Object.entries({
  observations,documentRecords:intake?.dossier_documents,pageTexts:intake?.page_text_index,
  attachments:intake?.files,classification:intake?.classification?[intake.classification]:[]
 })){
  if(!Array.isArray(rows))continue;
  for(const [index,evidence] of rows.entries()){
   records.push({source:'KT134_STRUCTURED:'+kind+':'+index,
    text:JSON.stringify({kind,index,evidence})});
  }
 }
 return [...extracted,...records];
}


// Keep every wave below the existing protected proxy / EG request budgets.
// The browser retains original texts and independently accumulates both roles.
export async function reviewClassicEvidence({documents,caseContext,send,current,newRequestId}){
 const roles=['author','reviewer'];
 const result={filename:'Поетапен преглед на оригиналните текстове',archive:null};
 for(const role of roles){
  let previous='',entries=[];
  let requestId=newRequestId();
  const base={...caseContext,task:'kt134_classic_evidence_part',role};
  async function flush(){
   if(!current())throw new Error('Доказателственият пакет е променен.');
   const packet={...base,requestId,previous,entries};
   const response=await send(packet);
   if(!current())throw new Error('Доказателственият пакет е променен.');
   if(!response.ok)throw new Error('Неуспешен поетапен преглед на документите.');
   const receipt=await response.json();
   if(receipt.caseId!==base.caseId||receipt.requestId!==packet.requestId||
      receipt.evidenceRevision!==base.evidenceRevision||receipt.role!==role||
      receipt.status!=='reviewed'||typeof receipt.findings!=='string'||
      !receipt.findings.trim()||bytes(receipt.findings)>4096)
    throw new Error('Получен е непълен резултат от поетапния преглед.');
   previous=receipt.findings;
   requestId=newRequestId();
   entries=[];
  }
  for(const [index,document] of documents.entries()){
   const source=document?.source;
   const text=document?.text;
   if(typeof source!=='string'||!source||typeof text!=='string')
    throw new Error('Документ без идентификатор или извлечен текст.');
   let section=0;
   for(const part of text?partitionReviewText(text):['']){
    const entry={source,index,section:++section,text:part};
    if(entries.length&&bytes({...base,requestId,previous,entries:[...entries,entry]})>16384)await flush();
    if(bytes({...base,requestId,previous,entries:[entry]})>16384)
     throw new Error('Идентификаторът на документа надхвърля техническия капацитет на порцията.');
    entries.push(entry);
   }
  }
  if(entries.length)await flush();
  result[role]=[{documentId:'KT134_CLASSIC_TEXT_MERGE',pageNumber:1,aggregate:true,
   status:'reviewed',findings:'Прегледани текстове: '+documents.length+
    '. Обобщението подлежи на сверка с оригиналите.\n'+previous}];
 }
 return [result];
}
