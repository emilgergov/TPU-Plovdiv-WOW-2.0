// Integration regression, extracted from current KT134 worker: EG Stage4 -> reviewer/author -> Stage5 -> Word.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'KT134_TEST_CANDIDATE.js','utf8');
const section=(begin,end)=>{let a=src.indexOf(begin),b=src.indexOf(end,a);assert(a>=0&&b>a,begin);return src.slice(a,b)};
const sandbox={Object,JSON,Number,Array,String,Boolean,Uint8Array,TextEncoder,__name:x=>x,
value:x=>typeof x==='string'?x.trim():'',invalid:x=>{throw new Error(x)},chosen:s=>String(s||'').match(/ИЗБРАН\s+ПАНЕЛ\s*:\s*0?(\d{1,2})\s*[—–-]?\s*([^\n]*)/iu),
byteSize:x=>Buffer.byteLength(JSON.stringify(x)),limitKt134Stage4Payload:x=>x,fitStage5Request:x=>x,
has:x=>typeof x==='string'&&x.trim().length>0,requireAction:(a,n)=>assert.equal(typeof a[n],'function'),
prepareProtectedAutomaticCase:ctx=>({case:{caseId:ctx.caseRecord.id,revision:ctx.caseRecord.revision,registryNumber:ctx.caseRecord.registryNumber},subject:ctx.caseRecord.subject,principalId:ctx.principal.userId,evidence:[ctx.evidence.dossier,ctx.evidence.normativeMaster,ctx.evidence.piMaster],gis:{mode:ctx.caseRecord.gisMode}}),
receiptRefsMatch:()=>{},requireProposal:x=>x,error2:c=>{throw Error(c)},assertSameCaseRevision:(a,b)=>{if(a.case.revision!==b.revision)throw Error('REVISION_CHANGED')},
assertDraftNotApproval:x=>x,recipientFromDocuments:()=>null,own:(a,k)=>Object.prototype.hasOwnProperty.call(a,k)};
vm.runInNewContext(section('function createKt134EgStage45Bridge({','__name(createKt134EgStage45Bridge, "createKt134EgStage45Bridge");')+';globalThis.bridgeFactory=createKt134EgStage45Bridge;',sandbox);
vm.runInNewContext(section('function createProtectedAutomaticCoordinator(adapters) {','__name(createProtectedAutomaticCoordinator, "createProtectedAutomaticCoordinator");')+';globalThis.coordinatorFactory=createProtectedAutomaticCoordinator;',sandbox);
const caseId='KT134-TEST-001',rev=4,authorText='ИЗБРАН ПАНЕЛ: 17 — Отговор по жалба\nАвторски мотиви от факти по преписката.';
const stage4={task:'draft_normative_proposal',caseId,evidenceRevision:rev,requestId:'request1',subject:'Жалба',scope:'Процедура по казус',parcelIds:['70528.158.21'],completeCaseEvidence:{sourceTexts:[{source:'doc1',text:'Факти'}]}};
const ctx=()=>({caseRecord:{id:caseId,revision:rev,registryNumber:'ОВОС-TEST-1',subject:'Жалба',gisMode:'contextual_skip'},principal:{userId:'expert-1'},evidence:{dossier:{type:'dossier',sourceId:'d',digest:'1'},normativeMaster:{type:'law',sourceId:'n',digest:'2'},piMaster:{type:'pi',sourceId:'p',digest:'3'}}});
async function scenario(mode){
let calls=[],wordCalls=0;
const response={caseId,evidenceRevision:rev,authorDraft:authorText,draft:authorText};
const handoff={caseId,evidenceRevision:rev,reviewedText:authorText,selectedPanelId:17,intermediateConfirmed:false,expertApproved:false,proposalOnly:true,mode:'KT134_AUTHOR_DRAFT_ONLY'};
if(mode==='author'){response.authorIntermediate=handoff;response.authorIntermediateProof='mock-signed-author';}
else {response.reviewerIntermediate={...handoff,mode:'KT134_REVIEWER_INTERMEDIATE',intermediateConfirmed:true};response.reviewerIntermediateProof='mock-signed-reviewer';}
const bridge=sandbox.bridgeFactory({workerBase:'https://test.workers.dev',accessToken:'NOT-REAL',stage4RequestFactory:async()=>stage4,fetchImpl:async(url,request)=>{
const body=JSON.parse(request.body);calls.push({url,body});
return {ok:true,status:200,json:async()=>url.endsWith('stage4-proposal')?response:{caseId,draft:'Завършен мотивиран проект за жалба',projectOnly:true,documentIssued:false,automaticAuthorDraft:mode==='author',automaticReviewerIntermediate:mode==='reviewer'}};
}});
const coordinator=sandbox.coordinatorFactory({
loadProtectedContext:async()=>ctx(),loadEvidenceBundle:async()=>({caseId,revision:rev,serverVerified:true,caseIsolated:true,receiptRefs:[],documents:[{text:'Жалба'}]}),
invokeAuthor:bridge.invokeAuthor,invokeReviewer:bridge.invokeReviewer,generateStage5Draft:bridge.generateStage5Draft,
buildDraftWord:async d=>{wordCalls++;assert.equal(d.content,'Завършен мотивиран проект за жалба');return new Uint8Array(200)},onProgress:()=>{}});
const result=await coordinator.prepareDraft({authenticatedSession:'mock-session',caseId});
assert.equal(result.status,'draft_ready');assert.equal(result.expertApproved,false);assert.equal(result.finalDecision,null);assert.equal(wordCalls,1);assert.equal(result.docx.length,200);
const sent=calls.find(c=>c.url.endsWith('stage5-document')).body;
assert.equal(sent.automaticAuthorDraft===true,mode==='author');
assert.equal(result.intermediateDecision.actor,mode==='author'?'EG_AUTHOR':'EG_REVIEWER');
return {mode,status:result.status,review:result.reviewer.status,stage5Calls:calls.length-1,wordCalls};
}
(async()=>console.log(JSON.stringify([await scenario('reviewer'),await scenario('author')],null,2)))().catch(e=>{console.error(e);process.exitCode=1;});
