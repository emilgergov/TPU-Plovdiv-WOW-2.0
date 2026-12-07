import assert from 'node:assert/strict';
import {CLASSIC_EG_REQUEST_BYTES,classicEvidenceSources,prepareClassicStage4} from
 '../../../vt03/kt80/integration/kt134-classic-evidence-waves.mjs';

const bytes=value=>Buffer.byteLength(JSON.stringify(value));
const spatial={rows:Array.from({length:400},(_,i)=>({id:i,notes:'Проверено '.repeat(60)}))};
const intake={document_texts:[{source:'notice.pdf',text:'Извлечен текст '.repeat(10000)}]};
const sources=classicEvidenceSources(intake,[],spatial);
assert.ok(bytes(sources)>CLASSIC_EG_REQUEST_BYTES);
assert.deepEqual(JSON.parse(sources[1].text).evidence,spatial);
const request={caseId:'test-KT103',requestId:'r-001',evidenceRevision:8,
 parcelIds:Array.from({length:120},(_,i)=>'56784.13.'+i),
 archive:{verifiedReferences:Array.from({length:45},(_,i)=>({id:'ref-'+i}))},
 evidence:[{factId:'subject',status:'established',value:'confirmed'}],
 completeCaseEvidence:{archiveName:'case.zip',sourceTextCount:1,
  sourceTexts:intake.document_texts,gis:{parcelIds:['56784.13.102'],spatial}}};
assert.equal(prepareClassicStage4(request),request);
const reviews=[{author:[{findings:'author'}],reviewer:[{findings:'reviewer'}]}];
const prepared=prepareClassicStage4(request,reviews);
assert.ok(bytes(prepared)<CLASSIC_EG_REQUEST_BYTES);
assert.deepEqual(prepared.parcelIds,request.parcelIds);
assert.deepEqual(prepared.archive,request.archive);
assert.deepEqual(prepared.evidence,request.evidence);
assert.equal(prepared.completeCaseEvidence.sourceTextCount,1);
assert.deepEqual(prepared.completeCaseEvidence.originalReviews,reviews);
assert.deepEqual(request.completeCaseEvidence.gis.spatial,spatial);
console.log('PASS: large classic evidence uses review waves and preserves exact terminal facts, parcels and legal references.');
