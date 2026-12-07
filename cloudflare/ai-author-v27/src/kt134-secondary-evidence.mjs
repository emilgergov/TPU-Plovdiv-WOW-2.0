import {mergeOriginalReviews} from '../../../kt134-auto/kt134-merge-original-reviews.mjs';

const encoder=new TextEncoder();
// Reserve room in the secondary prompt for the draft, exact legal texts
// and semantic controls. Larger material gets independently reviewed.
const directEvidenceBytes=64*1024;
export async function prepareSecondaryEvidence(sourceTexts,documentRecords,merge){
 if(encoder.encode(JSON.stringify({sourceTexts,documentRecords})).length<=directEvidenceBytes)
  return {sourceTexts,documentRecords};
 const records=[];
 for(const [kind,rows] of Object.entries({sourceTexts,documentRecords})){
  for(const [index,evidence] of rows.entries()){
   const source=evidence.source||evidence.sourceId||evidence.fileName||evidence.file||evidence.sourcePath||kind;
   const page={documentId:'KT134_SECONDARY:'+kind+':'+index,pageNumber:1,status:'reviewed',
    findings:JSON.stringify({kind,index,source,evidence})};
   records.push({filename:String(source),author:[page],reviewer:[page]});
  }
 }
 const reviewed=await mergeOriginalReviews(records,merge);
 return {sourceTexts:[],documentRecords:[],reviewed};
}
