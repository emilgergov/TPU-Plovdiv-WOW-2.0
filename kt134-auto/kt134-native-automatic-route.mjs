import {openKt134OriginalReviewCheckpoint,kt134ReviewDigest} from './kt134-original-review-checkpoint.mjs';
import {createKt134WordRegistryBridge,kt134WordSaveReceipt} from './kt134-word-registry-bridge.mjs';
/**
 * KT134 — real native-KT125, case-bound, draft-only server coordinator.
 * This path has NO production D1, no browser-trusted evidence and no fake results.
 * Native KT125 must authenticate the cookie and enforce per-case ACL first.
 */
import {createKt134NativeOriginalReader,readKt134OriginalDocuments} from './kt134-native-original-transport.mjs';
import {reviewKt134Original} from './kt134-original-dossier-review.mjs';
import {createKt134NativeCaseReader} from './kt134-native-case-http.mjs';
import {decodeKt126StoredSnapshot} from './kt134-kt126-snapshot-decoder.mjs';
import {createKt134NativeCaseAuthorization} from './kt134-native-case-authorization.mjs';
import {adaptKt134NativeGis} from './kt134-native-gis-evidence.mjs';
import {createProtectedAutomaticCoordinator} from './kt134-protected-auto-coordinator.mjs';
import {createKt134EgStage45Bridge} from './kt134-eg-stage45-live-bridge.mjs';
import {createKt134NormativeMasterLoader} from './kt134-normative-master-adapter.mjs';
import {createKt134OfficialWordBuilder} from './kt134-official-word-builder.mjs';
import {encodeKt134Docx} from './kt134-docx-transport.mjs';
const s=x=>typeof x==='string'?x.trim():'';
const o=x=>x&&typeof x==='object'&&!Array.isArray(x)?x:{};
const arr=x=>Array.isArray(x)?x:[];
const err=code=>{const e=new Error(code);e.code=code;throw e};
const SHA=x=>/^[a-f0-9]{64}$/i.test(s(x));
const hash=async x=>{
 const b=new TextEncoder().encode(JSON.stringify(x));
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',b));
 return [...bytes].map(v=>v.toString(16).padStart(2,'0')).join('');
};
const signed=(digest)=>typeof digest==='string'&&SHA(digest);
function selectPayload(api){
 // Native readState wrappers; never use any browser-provided facts.
 const root=o(api);
 const body=o(root.content||root.content_json||root.payload);
 // KT126 readState wraps the saved snapshot in root.state; the snapshot
 // itself contains {state,values,globals}. Never confuse wrapper with intake.
 const snapshot=o(root.state||body.state||body);
 const state=o(snapshot.state||snapshot);
 const values=o(root.values||body.values||snapshot.values||state.values);
 const globals=o(root.globals||body.globals||snapshot.globals||state.globals);
 const record=o(root.record||root.item||root.registry||root.case);
 return {root,body,state,values,globals,record};
}
function completeDocuments({root,body,state,globals}){
 const intake=o(state.intake);
 const docCollections=[root.document_texts,body.document_texts,
  intake.document_texts,intake.sourceTexts,intake.documents,
  body.documents,globals.KT80CH2Passport?.document_texts];
 const docs=docCollections.flatMap(arr).filter(v=>{
  const x=o(v);return s(x.text||x.extractedText||x.fullText)&&
   s(x.sourceId||x.source_id||x.source||x.fileId||x.fileName||x.filename);
 }).map(v=>({
  sourceId:s(v.sourceId||v.source_id||v.fileId||v.source||v.fileName||v.filename),
  fileName:s(v.fileName||v.filename||v.source),
  text:s(v.text||v.extractedText||v.fullText),
  type:s(v.type),date:s(v.date)
 }));
 return [...new Map(docs.map(d=>[d.sourceId,d])).values()];
}
function requirePrincipal({proof,record}){
 if(proof?.source!=='KT125_NATIVE_RPC'||proof?.verified!==true||
    proof?.action!=='case.edit'||!s(proof.actorId))
   err('KT125_PRINCIPAL_AND_CASE_PERMISSION_NOT_CONFIRMED');
 // KT125 itself checks actual session status, actor identity, role grants
 // and case.edit permission. Do not trust a principal inside KT126 state.
 const owner=s(record.owner_id||record.ownerUserId);
 return {userId:proof.actorId,delegated:!!owner&&owner!==proof.actorId};
}
function confirmedSources(d,ctx){
 const {root,body,state,values,globals,record}=d;
 const autoE1=o(globals.KT134AutomaticStage1);
 const nativeCaseId=s(root.caseId||root.case_id||record.case_id||record.caseId);
 // The automatic E1 reviewer supplies intermediate evidence, not a manual
 // KT133 E2 approval. Never forge classic confirmation flags.
 const automaticE2=autoE1.completed===true &&
   autoE1.caseId===nativeCaseId &&
   autoE1.leadingDocument?.caseId===nativeCaseId &&
   autoE1.leadingDocument?.selectedBy==='EG_AUTHOR_AND_REVIEWER' &&
   autoE1.reviewerStatus==='completed' &&
   !!s(autoE1.subject)&&!!s(autoE1.scope);
 const subject=s(automaticE2?autoE1.subject:
   values.kt80SubjectText||o(state.subjectConfirmed).text);
 const scope=s(automaticE2?autoE1.scope:
   values.kt80ScopeText||o(state.scopeConfirmed).text);
 if(!subject||!scope)err('KT134_CONFIRMED_SUBJECT_SCOPE_NOT_AVAILABLE');
 if(!automaticE2&&(values.kt80SubjectConfirmation!==true||
    values.kt80ScopeConfirmation!==true))
   err('KT134_E2_CONFIRMATIONS_NOT_AVAILABLE');
 const external=s(record.external_number||root.externalNumber||o(root.number).external_number);
 const status=s(record.external_status||root.externalStatus);
 const externalConfirmed=!!external&&['confirmed','verified'].includes(status);
 const internalNumber=s(record.internal_number);
 if(!externalConfirmed&&!automaticE2)err('KT126_EXTERNAL_NUMBER_UNCONFIRMED');
 if(!externalConfirmed&&!internalNumber)err('KT126_NATIVE_INTERNAL_NUMBER_MISSING');
 const docs=completeDocuments(d);
 if(!docs.length)err('KT134_DOCUMENT_TEXTS_NOT_AVAILABLE');
 const audit=o(globals.KT80DossierAudit);
 // A review flag is an E1/E2 intermediate quality issue, not a missing
 // source. The native KT134 reviewer must assess it and suggest corrections.
 // Never silently treat an actually incomplete dossier as complete.
 if(audit.filesExpected&&audit.filesExpected!==audit.filesExtracted)
   err('KT134_DOSSIER_INCOMPLETE');
 const reviewNeeded=audit.filesNeedReview>0||audit.requiresExpertReview===true;
 const dossierReview=reviewNeeded?{
  required:true,source:'KT80DossierAudit',
  filesNeedReview:Number.isSafeInteger(audit.filesNeedReview)&&audit.filesNeedReview>0?
    audit.filesNeedReview:null,
  requiresExpertReview:audit.requiresExpertReview===true,
  status:'unresolved_intermediate_reviewer_assessment'
 }:{
  required:false,source:'KT80DossierAudit',status:'not_flagged'
 };
 const nativeGis=adaptKt134NativeGis({state,globals,documents:docs});
 const parcels=nativeGis.parcels;
 const piMaster=o(globals.KT80IPMasterDraft);
 // Do not pretend the GIS or PI MASTER was finalized merely because a
 // browser lookup produced geometry. Any missing validation is sent to
 // independent reviewer as an explicit limitation.
 const spatial=nativeGis.gis;
 const gisIssues=[
  ...nativeGis.issues,
  ...(nativeGis.mode==='spatial_review'&&piMaster.spatialValidation!==true?
     ['PI_MASTER_SPATIAL_VALIDATION_NOT_CONFIRMED']:[])
 ];
 const gisReason=nativeGis.reason+
   (gisIssues.includes('PI_MASTER_SPATIAL_VALIDATION_NOT_CONFIRMED')?
    ' ПИ MASTER все още изисква проверка.':'');
 const cId=s(root.caseId||root.case_id||record.case_id||record.caseId);
 const revision=String(record.revision??root.revision??'');
 if(!cId||!revision)err('KT134_NATIVE_CASE_REVISION_MISSING');
 return {caseId:cId,revision,subject,scope,external,externalConfirmed,
  internalNumber,automaticE2,docs,
   gisMode:nativeGis.mode,
   gis:spatial,gisSkipReason:nativeGis.mode==='contextual_skip'?nativeGis.reason:'',
   gisReviewReason:gisReason,gisEvidenceIssues:gisIssues,
   parcels,piMaster,dossierReview,record,root,body,state,values,globals};
}
function makeReceipt(caseId,type,sourceId,digest){
 if(!s(sourceId)||!signed(digest))err('KT134_UNVERIFIED_SOURCE');
 return {type,caseId,sourceId,digest,verifiedAt:'native-kt125-read'};
}
const PI_INDEX='https://emilgergov.github.io/TPU-Plovdiv-WOW-2.0/v26-test/gis-data/pi-master/browser-index/';
const cadastralIds=text=>[...new Set(s(text).match(/\b\d{5}\.\d+\.\d+\b/gu)||[])];
function agreedOriginalParcel(originalReviews){
 const agreed=new Map();
 const identifiesSite=text=>/(?:площадка(?:та)?|имот(?:ът|а)?\s+на\s+инвестиционното\s+предложение)/iu.test(text);
 for(const document of originalReviews){
  for(const page of document.author){
   if(page.status!=='reviewed')continue;
   const peer=document.reviewer.find(entry=>entry.pageNumber===page.pageNumber&&entry.status==='reviewed');
   const authorIds=cadastralIds(page.findings);
   const reviewerIds=cadastralIds(peer?.findings);
   if(identifiesSite(page.findings)&&identifiesSite(peer?.findings)&&
      authorIds.length===1&&reviewerIds.length===1&&authorIds[0]===reviewerIds[0]){
    agreed.set(authorIds[0],{fileName:document.filename,pageNumber:page.pageNumber});
   }
  }
 }
 if(agreed.size===1)return [...agreed.entries()][0];
}
async function enrichWithPiMaster(c,fetchImpl,originalReviews=[]){
 if(c.gisMode==='contextual_skip'||c.gisMode==='required')return;
 const confirmed=c.state.parcelsConfirmed;
 const recorded=arr(Array.isArray(confirmed)?confirmed:o(confirmed).parcels)
  .flatMap(row=>cadastralIds(typeof row==='string'?row:row?.identifier||row?.cadastralId||row?.cadnum||row?.id));
 const scoped=cadastralIds(c.scope);
 const primary=cadastralIds(c.scope.split(/(?:съседи|съседни|прилежащи)/iu)[0]);
 const sketchIds=[...new Set(c.docs.flatMap(doc=>[...doc.text.matchAll(
  /поземлен\s+имот\s+с\s+идентификатор\s*(?:[:№]\s*)?(?:ПИ\s*[:№]?\s*)?(\d{5}\.\d+\.\d+)\b/giu
 )].map(match=>match[1])))];
 const sketchPrimary=sketchIds.length===1&&(!scoped.length||scoped.includes(sketchIds[0]))?sketchIds:[];
 const [originalId,originalSource]=agreedOriginalParcel(originalReviews)||[];
 const originalPrimary=originalId&&(!scoped.length||scoped.includes(originalId))?[originalId]:[];
 const initialIds=recorded.length?recorded:scoped.length===1?scoped:primary.length===1?primary:sketchPrimary;
 const resolvedIds=initialIds.length?initialIds:originalPrimary;
 const reviewIds=(role)=>new Set(originalReviews.flatMap(document=>
  document[role].filter(page=>page.status==='reviewed').flatMap(page=>cadastralIds(page.findings))));
 const reviewerIds=reviewIds('reviewer');
 const agreedIds=[...reviewIds('author')].filter(id=>reviewerIds.has(id));
 const candidates=[...new Set([...scoped,...arr(c.parcels).flatMap(row=>cadastralIds(row.identifier)),...agreedIds])];
 const ids=resolvedIds.length?[...new Set([...resolvedIds,...candidates])]:candidates;
 if(!ids.length)return;
 const recordLookupIssue=(code,message)=>{
  c.gisEvidenceIssues=[...new Set([...c.gisEvidenceIssues,code])];
  c.gisReviewReason=[c.gisReviewReason,message].filter(Boolean).join(' ');
 };
 const signal=AbortSignal.timeout(12000);
 const get=async name=>{
  const response=await fetchImpl(PI_INDEX+name,{signal});
  if(!response.ok)throw Error('PI MASTER HTTP '+response.status);
  return response;
 };
 try{
  const manifest=await (await get('manifest.json')).json();
  if(manifest.schema!=='kt77-pi-master-browser-v1'||manifest.status!=='VERIFIED'){
   recordLookupIssue('PI_MASTER_INDEX_UNVERIFIED','Служебната справка не завърши: индексът не е удостоверен.');
   return;
  }
  const found=[];
  for(const prefix of new Set(ids.map(id=>id.slice(0,2)))){
   const part=arr(manifest.parts).find(x=>x.file==='pi-master-'+prefix+'.json.gz');
   if(!part||!SHA(part.sha256))continue;
   const bytes=await (await get(part.file)).arrayBuffer();
   const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
     .map(v=>v.toString(16).padStart(2,'0')).join('');
   if(digest!==part.sha256)continue;
   const rows=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
   if(!Array.isArray(rows)||rows.length!==part.records)continue;
   for(const id of ids.filter(v=>v.startsWith(prefix))){
    const matches=rows.filter(row=>row.cadnum===id);
    if(matches.length===1&&Array.isArray(matches[0].zz)&&Array.isArray(matches[0].zt))found.push(matches[0]);
   }
  }
  if(!found.length){
   recordLookupIssue('PI_MASTER_NO_VERIFIED_RESULT','Служебната справка не върна проверим запис за подадените идентификатори.');
   return;
  }
  const sourceId='PI_MASTER_VERIFIED_BROWSER_INDEX';
  const facts=(row,key)=>row[key].map(entry=>({
   parcelId:row.cadnum,sourceId,name:entry.name,code:entry.code||entry.internal_id,
   areaM2:entry.area_m2,intersects:true
  }));
  const verified=found.map(row=>row.cadnum);
  const scopeStatus=recorded.length?'expert_confirmed':scoped.length===1?'reviewed_scope':
   resolvedIds.length?'primary_parcel_only':'candidate_roles_unconfirmed';
  const incomplete=verified.length!==ids.length||ids.some(id=>!resolvedIds.includes(id))||['primary_parcel_only','candidate_roles_unconfirmed'].includes(scopeStatus);
  c.gisMode='spatial_review';
  c.gisReviewReason='Служебна справка за пресичане със ЗЗ и ЗТ по кадастрален идентификатор. Резултатът важи за проверените имоти и не установява близост или въздействие.';
  if(ids.some(id=>!resolvedIds.includes(id)))
   c.gisReviewReason+=' Проверените идентификатори са кандидати с неустановена роля. Справката не ги включва автоматично в площадката или трасетата.';
  if(!initialIds.length&&originalSource&&verified.includes(originalId))
   c.gisReviewReason+=' Площадката е разпозната при съвпадащ прочит на оригинала ('+originalSource.fileName+', стр. '+originalSource.pageNumber+').';
  c.gisEvidenceIssues=incomplete?['PI_MASTER_SCOPE_PARTIALLY_VERIFIED']:['PI_MASTER_INTERSECTION_CHECK_ONLY'];
  c.gis={sourceId,verifiedParcelIds:verified,parcelScopeStatus:scopeStatus,
   ...(!initialIds.length&&originalSource&&verified.includes(originalId)?{originalParcelSource:originalSource}:{}),
   candidateParcelIds:ids.filter(id=>!resolvedIds.includes(id)||!verified.includes(id)),
   protectedZones:found.flatMap(row=>facts(row,'zz')),
   protectedAreas:found.flatMap(row=>facts(row,'zt')),
   outsideZones:found.filter(row=>!row.zz.length).map(row=>row.cadnum),
   outsideProtectedTerritories:found.filter(row=>!row.zt.length).map(row=>row.cadnum)};
  c.piMaster={...c.piMaster,spatialValidation:!incomplete,sourceId,verifiedParcelIds:verified};
 }catch{
  recordLookupIssue('PI_MASTER_LOOKUP_FAILED','Служебната справка в ПИ MASTER е технически неуспешна. Запазени са наличните пространствени данни.');
 }
}

async function construct({response,normative,proof,fetchImpl,originalReviews}){
 const original=o(response);
 const decoded=await decodeKt126StoredSnapshot(o(original.state));
 const d=selectPayload({...original,state:decoded});
 const principal=requirePrincipal({proof,record:d.record});
 const c=confirmedSources(d);
 await enrichWithPiMaster(c,fetchImpl,originalReviews);
 const sourceDigest=await hash({caseId:c.caseId,revision:c.revision,
  docs:c.docs,record:c.record,subject:c.subject,scope:c.scope,
  dossierReview:c.dossierReview,originalReviews});
 const piDigest=await hash({caseId:c.caseId,revision:c.revision,piMaster:c.piMaster,
  parcels:c.parcels,gis:c.gis,gisMode:c.gisMode,gisSkipReason:c.gisSkipReason,
  gisReviewReason:c.gisReviewReason,gisEvidenceIssues:c.gisEvidenceIssues});
 const evidence={
  dossier:makeReceipt(c.caseId,'dossier','KT125_NATIVE_KT126_STATE',sourceDigest),
  normativeMaster:makeReceipt(c.caseId,'normative_master',normative.name,normative.sha256),
  piMaster:makeReceipt(c.caseId,'pi_master','KT125_NATIVE_PI_MASTER',piDigest)
 };
 if(c.gisMode==='required')
  evidence.gisPdf1=makeReceipt(c.caseId,'gis_pdf1',c.gis.sourceId,await hash(c.gis));
 const registryNumber=c.externalConfirmed?c.external:c.internalNumber;
 const caseRecord={
  id:c.caseId,revision:c.revision,subject:c.subject,registryNumber,
  registryConfirmed:c.externalConfirmed||!!(c.automaticE2&&c.internalNumber),status:'active',ownerUserId:principal.delegated?
    s(c.record.owner_id||c.record.ownerUserId):principal.userId,
  gisMode:c.gisMode,
  ...(c.gisMode==='contextual_skip'?{gisSkipConfirmed:true,gisSkipReason:c.gisSkipReason}:{}),
  ...(['spatial_review','contextual_review'].includes(c.gisMode)?{
    gisReviewReason:c.gisReviewReason,gisEvidenceIssues:c.gisEvidenceIssues}:{}),
 };
 const ctx={
  principal:{source:'KT125_SERVER',authenticated:true,status:'active',
    userId:principal.userId,roles:['case_editor_verified',
      ...(principal.delegated?['case_delegate']:[])],
    nativeAuthorization:proof},
  caseRecord,evidence,
  policy:{source:'KT125_SERVER',liveAutomaticEnabled:true}
 };
 const bundle={
  caseId:c.caseId,revision:c.revision,serverVerified:true,caseIsolated:true,
  receiptRefs:Object.values(evidence).map(x=>x.type+':'+x.digest),
  subject:c.subject,scope:c.scope,documents:c.docs,parcels:c.parcels,
  gis:c.gis,gisMode:c.gisMode,gisSkipReason:c.gisSkipReason,
  gisReviewReason:c.gisReviewReason,gisEvidenceIssues:c.gisEvidenceIssues,
  piMaster:c.piMaster,normativeArchive:normative,registryNumber,
  externalNumber:c.externalConfirmed?c.external:'',
  externalNumberStatus:c.externalConfirmed?'confirmed':'not_confirmed',
  pdf2Ref:s(c.body.pdf2Ref||c.state.pdf2Ref),
  // Use the chosen KT126 leading document only if it belongs to the SAME case.
  // Otherwise pass the complete dossier to EG Author/Reviewer for selection.
  leadingDocument:(()=>{
   const d=o(c.state.leadingDocument||c.globals.KT126LeadingDocument);
   const belongs=s(d.caseId||d.case_id);
   if(belongs&&belongs!==c.caseId)return {};
   const sourceId=s(d.sourceId||d.source_id);
   const fileName=s(d.fileName||d.filename||d.name);
   if(!c.docs.some(x=>(sourceId&&x.sourceId===sourceId)||
     (fileName&&x.fileName===fileName)))return {};
   return {sourceId,fileName,reasoning:s(d.reasoning||d.reason)};
  })(),
  facts:[],procedureEvidence:[],dossierReview:c.dossierReview,originalReviews
 };
 return {ctx,bundle};
}
const respond=(data,status=200)=>new Response(JSON.stringify(data),{
 status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store, private',
 'x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
export function createKt134NativeAutomaticHandler({
 nativeFetch,nativeRpc,egWorkerBase,egAccessToken,PDFDocument,readWorkbook,decodeRaster,checkpointBucket,
 fetchImpl=fetch,piMasterFetch=fetch,
 wordBuilder=createKt134OfficialWordBuilder()
}={}){
 if(typeof nativeFetch!=='function'||!s(egAccessToken)||!s(egWorkerBase)||
    typeof fetchImpl!=='function'||typeof piMasterFetch!=='function'||typeof wordBuilder!=='function')
   err('KT134_NATIVE_AUTOMATIC_NOT_CONFIGURED');
 const read=createKt134NativeCaseReader({nativeFetch});
 const wordRegistry=createKt134WordRegistryBridge({nativeFetch,
  kt125Origin:'https://tpu-plovdiv-kt125-local-auth.emilgergov.workers.dev'});
 const readOriginals=createKt134NativeOriginalReader({nativeFetch});
 const authorize=createKt134NativeCaseAuthorization({nativeRpc});
 const getNormative=createKt134NormativeMasterLoader({egWorkerBase,fetchImpl});
 return async function handle(request){
  const url=new URL(request.url);
  const streaming=url.pathname==='/kt134/automatic/draft-events';
  if(!streaming&&url.pathname!=='/kt134/automatic/draft')return null;
  if(request.method!=='POST')return respond({error:'METHOD_NOT_ALLOWED'},405);
  if(request.headers.get('origin')!==url.origin)return respond({error:'ORIGIN_REJECTED'},403);
  if(!(request.headers.get('content-type')||'').startsWith('application/json'))
   return respond({error:'JSON_REQUIRED'},415);
  let input;
  try{
   if(Number(request.headers.get('content-length')||0)>4096)
    return respond({error:'REQUEST_TOO_LARGE'},413);
   const raw=await request.text();
   if(raw.length>4096)return respond({error:'REQUEST_TOO_LARGE'},413);
   input=JSON.parse(raw);
  }catch{return respond({error:'INVALID_JSON'},400)}
  if(!input||typeof input!=='object'||Array.isArray(input)||
     Object.keys(input).some(x=>x!=='caseId')||
     !s(input.caseId))return respond({error:'CASE_ID_REQUIRED'},400);
  const caseId=input.caseId;
  const sessionToken=request.headers.get('cookie');
  if(!sessionToken)return respond({error:'KT125_LOGIN_REQUIRED'},401);
  const run=async(onProgress,onActivity=()=>{},onReviewProgress=()=>{})=>{
   let phase='NORMATIVE_MASTER', documentIndex=0, reviewLocation=null;
   let checkpoint,completedReviews=0,completedMerges=0,requestedReviews=0;
   const beforeInvoke=()=>{
    if(streaming&&requestedReviews>=8)err('KT134_ORIGINAL_WAVE_COMPLETE');
    requestedReviews++;
   };
   const activity=(code,label)=>{
    phase=code;
    onActivity(label);
   };
   try{
   activity('NORMATIVE_MASTER','Зареждане на нормативния архив');
   const normative=await getNormative();
   const eg=createKt134EgStage45Bridge({
     workerBase:egWorkerBase,accessToken:egAccessToken,
     fetchImpl,
     async checkpointMerge(input){
      if(!checkpoint)return input.invoke();
      const result=await checkpoint.merge({...input,beforeInvoke});
      completedMerges++;
      return result;
     }
   });
   let originalEvidence;
   const loadOriginalEvidence=async revision=>{
      if(!PDFDocument)return [];
      activity('ORIGINAL_STORE','Зареждане на оригиналните документи');
      if(checkpointBucket)checkpoint=await openKt134OriginalReviewCheckpoint(checkpointBucket,caseId,revision);
      const originals=await readOriginals({request,caseId});
      const originalReviews=[];
      activity('ORIGINAL_DOCUMENT','Четене на оригиналите');
      for await(const document of readKt134OriginalDocuments(originals)){
       documentIndex++;
       reviewLocation={document:documentIndex};
       activity('ORIGINAL_PREPARATION','Подготовка на оригинал № '+documentIndex);
       let identity=checkpoint?await kt134ReviewDigest(document.bytes):null;
       const reviewPage=async({role,page})=>{
        reviewLocation={document:documentIndex,page:page.pageNumber,role};
        activity('ORIGINAL_SERVICE','Оригинал № '+documentIndex+' · страница '+page.pageNumber+
         ' · '+(role==='author'?'ЕГ Автор':'рецензент'));
        const input={role,page};
        const receipt=checkpoint?await checkpoint.review({...input,identity,invoke:eg.reviewOriginalPage,
         beforeInvoke}):await eg.reviewOriginalPage(input);
        completedReviews++;
        onReviewProgress({completedReviews,
         percent:20+Math.min(19,Math.floor(20*((page.pageNumber-1)+(role==='reviewer'?1:0.5))/page.pageCount))});
        activity('ORIGINAL_PREPARATION','Подготовка на оригинал № '+documentIndex);
        return receipt;
       };
       const review=await reviewKt134Original({
        document,PDFDocument,readWorkbook,decodeRaster,reviewPage
       });
       originalReviews.push({filename:document.filename,archive:document.archive??null,...review});
       if(/\.docx$/i.test(document.filename)){
        const container={
         id:JSON.stringify([document.sourceId,document.entryIndex??null,document.filename]),
         filename:document.filename+'.zip',read:async()=>document.bytes
        };
        for await(const image of readKt134OriginalDocuments([container],{
         includeEntry:name=>name.startsWith('word/media/')
        })){
         if(checkpoint)identity=await kt134ReviewDigest(image.bytes);
         const imageReview=await reviewKt134Original({
          document:image,PDFDocument,readWorkbook,decodeRaster,reviewPage
         });
         originalReviews.push({filename:image.filename,archive:document.filename,...imageReview});
        }
       }
       reviewLocation=null;
       activity('ORIGINAL_DOCUMENT','Четене на оригиналите');
      }
      if(!originalReviews.length)err('EG_DOSSIER_EMPTY');
      return originalReviews;
   };
   const load=async()=>{
    activity('CASE_CONTEXT','Зареждане на регистрираната преписка');
    const raw=await read({request,caseId});
    const response=raw.state;
    const record=o(response.record||response.item||response.registry||response.case);
    const revision=record.revision??response.revision;
    const proof=await authorize({request,caseId,revision});
    if(!originalEvidence)originalEvidence={revision:String(revision),reviews:await loadOriginalEvidence(revision)};
    if(originalEvidence.revision!==String(revision))err('KT134_CASE_CHANGED');
    activity('EVIDENCE','Подготовка на доказателствата по преписката');
    return construct({response,normative,proof,fetchImpl:piMasterFetch,originalReviews:originalEvidence.reviews});
   };
   const coordinator=createProtectedAutomaticCoordinator({
    loadProtectedContext:async()=> (await load()).ctx,
    loadEvidenceBundle:async({preflight})=>{
      const fresh=await load();
      if(fresh.ctx.caseRecord.id!==preflight.case.caseId||
       fresh.ctx.caseRecord.revision!==preflight.case.revision||
       fresh.ctx.principal.userId!==preflight.principalId)
       err('KT134_CASE_CHANGED');
      const expected=preflight.evidence.map(x=>x.type+':'+x.digest).sort();
      if(JSON.stringify(fresh.bundle.receiptRefs.slice().sort())!==JSON.stringify(expected))
       err('KT134_CASE_EVIDENCE_CHANGED');
      if(!PDFDocument)return fresh.bundle;
      return fresh.bundle;
    },
    ...eg,
    invokeAuthor:async input=>{
     activity('AUTHOR','ЕГ Автор изготвя предложение');
     return eg.invokeAuthor(input);
    },
    buildDraftWord:async input=>{
     activity('WORD','Подготовка на Word проекта');
     return wordBuilder(input);
    },onProgress
   });
   const output=await coordinator.prepareDraft({authenticatedSession:'NATIVE_KT125_ACL',
    caseId});
   if(output.status!=='draft_ready')return respond({
     status:output.status,caseId,author:output.author||null,
     reviewer:output.reviewer||null,expertApproved:false,
     requiresExpertConfirmation:true},422);
   const docxBase64=encodeKt134Docx(output.docx);
   const wordSaveReceipt=streaming?await kt134WordSaveReceipt(
    egAccessToken,request,output.caseId,Number(output.revision),docxBase64):null;
   const artifact=streaming?null:await wordRegistry.store({request,caseId:output.caseId,
    caseRevision:Number(output.revision),filename:`KT134_${output.caseId}_PROEKT.docx`,
    docxBytes:output.docx});
   return respond({status:'draft_ready',caseId:output.caseId,
    revision:output.revision,registryNumber:output.registryNumber,
    subject:output.subject,author:output.author,reviewer:output.reviewer,
    intermediateDecision:output.intermediateDecision,stage5:output.stage5,
    docxBase64,artifact,wordSaveReceipt,
    expertApproved:false,requiresExpertConfirmation:true,finalDecision:null});
  }catch(error){
   const code=/^[A-Z0-9_]{4,85}$/.test(error?.code||'')?
     error.code:'KT134_'+phase+'_UNAVAILABLE';
   if(streaming&&checkpoint&&['KT134_ORIGINAL_WAVE_COMPLETE','KT134_ORIGINAL_CHECKPOINT_CHANGED',
      'EG_TRANSPORT_INTERRUPTED','EG_ORIGINAL_PAGE_TEMPORARY_FAILURE','EG_ORIGINAL_MERGE_TEMPORARY_FAILURE'].includes(code))
    return respond({status:'review_continues',completedReviews:completedReviews+completedMerges,reason:code},202);
   const status=code==='KT125_LOGIN_REQUIRED'?401:
    ['KT125_CASE_ACCESS_DENIED','KT125_CASE_EDIT_ACCESS_NOT_VERIFIED'].includes(code)?403:422;
   const kind=['TypeError','RangeError','SyntaxError','AbortError','TimeoutError'].includes(error?.name)?error.name:undefined;
   if(phase.startsWith('ORIGINAL_'))console.warn('KT134 original review stopped',{
    code,phase,kind,reviewLocation
   });
   return respond({error:code,phase,...(reviewLocation?{reviewLocation}:{})},status);
  }
  };
  if(!streaming)return run(()=>{});
  // NDJSON stream is scoped to the exact same protected native-KT125
  // request and uses the same coordinator as the legacy atomic endpoint.
  const encoder=new TextEncoder();
  const stream=new ReadableStream({
   start(controller){
    let closed=false;
    const send=event=>{
     if(closed)return;
     controller.enqueue(encoder.encode(JSON.stringify(event)+'\n'));
    };
    run(({stage,percent,label})=>send({type:'progress',stage,percent,label}),
     label=>send({type:'activity',label}),progress=>send({type:'original-progress',...progress}))
     .then(async response=>{
      const data=await response.json();
      send({type:'result',status:response.status,data});
     })
     .catch(()=>send({type:'result',status:422,data:{error:'KT134_PROTECTED_DRAFT_UNAVAILABLE'}}))
     .finally(()=>{closed=true;controller.close()});
   }
  });
  return new Response(stream,{status:200,headers:{
   'content-type':'application/x-ndjson; charset=utf-8',
   'cache-control':'no-store, private',
   'x-content-type-options':'nosniff','referrer-policy':'no-referrer'
  }});
 };
}

