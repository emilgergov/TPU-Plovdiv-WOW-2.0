import {encodeFramedJson,EG_STAGE_FRAME_CONTENT_TYPE} from './kt134-json-frames.mjs';
/**
 * KT134 real EG endpoint bridge for one protected automatic case.
 * Uses EXISTING /stage4-proposal and /stage5-document endpoints in the
 * isolated EG Worker branch. KT125 server supplies the credential and
 * the complete preassembled case/source payload, never a public page.
 */
import {buildKt134CompleteStage4Request} from './kt134-complete-dossier-stage4.mjs';
import {mergeOriginalReviews} from './kt134-merge-original-reviews.mjs';
import {limitKt134Stage4Payload} from './kt134-stage4-transport-budget.mjs';
const invalid=(code)=>{const e=new Error(code);e.code=code;throw e;};
const value=x=>typeof x==='string'?x.trim():'';
const chosen=text=>value(text).match(/ИЗБРАН\s+ПАНЕЛ\s*:\s*0?(\d{1,2})\s*[—–-]?\s*([^\n]*)/iu);
const byteSize=x=>new TextEncoder().encode(JSON.stringify(x)).byteLength;
function fitStage5Request(request,maxBytes){
 if(byteSize(request)<=maxBytes)return request;
 const context=request.caseContext;
 const notice='Предоставени са извадки; липсващите части следва да се проверят в оригиналите.';
 const documents=context.documents;
 const candidate=limit=>({...request,caseContext:{...context,
  sourceTruncationNotice:notice,documents:documents.map(d=>d.text.length<=limit?d:{
   ...d,text:d.text.slice(0,limit)+'\n[… извадка …]',excerptOnly:true
  })}});
 if(!documents.length||byteSize(candidate(120))>maxBytes)invalid('EG_STAGE5_PAYLOAD_TOO_LARGE');
 let low=120,high=Math.max(...documents.map(d=>d.text.length));
 while(low<high){
  const mid=Math.ceil((low+high)/2);
  if(byteSize(candidate(mid))<=maxBytes)low=mid;
  else high=mid-1;
 }
 return candidate(low);
}
export function createKt134EgStage45Bridge({workerBase,accessToken,fetchImpl,
  stage4RequestFactory,checkpointMerge}={}){
 if(!/^https:\/\//u.test(workerBase||'')||!value(accessToken)||
    typeof fetchImpl!=='function'||(stage4RequestFactory!==undefined&&typeof stage4RequestFactory!=='function'))
   invalid('EG_BRIDGE_NOT_CONFIGURED');
 const base=workerBase.replace(/\/$/u,'');
 let active=null;
 // Keep the existing provider deadlines; retry only temporary transport or service failures.
 const requestEg=async(path,options,role)=>{
  for(let attempt=0;;attempt++){
   let response;
   try{response=await fetchImpl(base+path,options);}
   catch(error){
    const type=['TypeError','AbortError','TimeoutError'].includes(error?.name)?error.name:'Error';
    const resourceLimit=/subrequest|resource|limit exceeded/i.test(String(error?.message));
    console.warn('KT134 EG transport failure',{path,role,type,resourceLimit,attempt:attempt+1});
    if(attempt===1||resourceLimit)
     invalid('EG_TRANSPORT_INTERRUPTED');
    continue;
   }
   if(!response.ok)console.warn('KT134 EG response failure',{path,role,status:response.status,attempt:attempt+1});
   if(attempt===1||![429,502,503,504].includes(response.status))return response;
   const retryAfter=Number(response.headers.get('Retry-After'));
   await response.body?.cancel().catch(()=>{});
   await new Promise(resolve=>setTimeout(resolve,Number.isFinite(retryAfter)&&retryAfter>0?
    Math.min(8000,retryAfter*1000):500));
  }
 };

 const post=async(path,body)=>{
   const json=JSON.stringify(body);
   const bytes=new TextEncoder().encode(json);
   const framed=bytes.length>1_000_000&&
     (body.kt134AutomaticInterim===true||body.automaticReviewerIntermediate===true);
   const response=await requestEg(path,{
     method:'POST',headers:{Authorization:'Bearer '+accessToken,
      'Content-Type':framed?EG_STAGE_FRAME_CONTENT_TYPE:'application/json'},
     body:framed?await encodeFramedJson(bytes):json
   });
   const data=await response.json().catch(()=>({}));
   if(!response.ok){
     // Report the upstream failure class without exposing private dossier text,
     // authorization headers, or the provider's error message to the browser.
     const stage=path==='/stage4-proposal'?'STAGE4':'STAGE5';
     const status=Number(response.status);
     if(stage==='STAGE4'&&status===422&&data?.expertPreviewOnly===true){
       const codes=Array.isArray(data.qualityIssues)?data.qualityIssues:[];
       for(const code of ['REVIEW_UNAVAILABLE','REVIEW_UNREADABLE','INVALID_REVIEW',
        'KT134_PANEL_04_EIA_APPLICABILITY_NOT_PROVEN','KT134_FREE_GIS_IS_NOT_A_PROCEDURAL_PROPOSAL']){
         if(codes.includes(code))invalid('EG_STAGE4_'+code);
       }
       invalid('EG_STAGE4_EXPERT_REVIEW_REQUIRED');
     }
     const cls=status===413?'PAYLOAD_TOO_LARGE':
       status===400?'INVALID_CONTRACT':
       status===401||status===403?'CREDENTIAL_REJECTED':
       status===429?'RATE_LIMITED':
       status===503?'SERVICE_UNAVAILABLE':
       status===504?'UPSTREAM_TIMEOUT':
       status>=500?'UPSTREAM_FAILURE':'REJECTED';
     invalid('EG_'+stage+'_'+cls);
   }
   return data;
 };
 // When the combined raw text duplicates an oversized review transport,
 // send it to both roles in its own waves before constructing the final prompt.
 const mergeSourceTexts=async documents=>{
  const records=documents.filter(doc=>typeof doc?.text==='string'&&doc.text.trim()).map((doc,index)=>{
   const page={documentId:'KT134_EXTRACTED_SOURCE:'+index+':'+String(doc.source??''),
    pageNumber:1,status:'reviewed',findings:doc.text};
   return {filename:String(doc.fileName||doc.source||''),author:[page],reviewer:[page]};
  });
  return records.length?await mergeOriginalReviews(records,mergeReview):[];
 };
 const mergeStructured=async groups=>{
  const records=[];
  for(const [kind,rows] of Object.entries(groups)){
   if(!Array.isArray(rows))continue;
   for(const [index,row] of rows.entries()){
    const page={documentId:'KT134_STRUCTURED:'+kind+':'+index,pageNumber:1,status:'reviewed',
     findings:JSON.stringify({kind,index,evidence:row})};
    records.push({filename:kind+' #'+(index+1),author:[page],reviewer:[page]});
   }
  }
  return records.length?await mergeOriginalReviews(records,mergeReview):[];
 };
 // Stage 5's deterministic spatial checks still get every parcel ID and
 // every positive intersection. Both reviewers see the complete GIS rows
 // before the final request gets this smaller control projection.
 const mergeSpatial=async (gis,piMaster)=>{
  const {protectedZones,protectedAreas,...control}=gis||{};
  const merged=await mergeStructured({protectedZones,protectedAreas,
   piMaster:piMaster?[piMaster]:[]});
  const intersections=rows=>[...new Set((rows||[])
   .filter(row=>row?.intersects===true&&typeof row.parcelId==='string')
   .map(row=>row.parcelId))].map(parcelId=>({parcelId,intersects:true}));
  return {merged,gis:gis?{...control,protectedZones:intersections(protectedZones),
   protectedAreas:intersections(protectedAreas)}:gis};
 };
 const mergeReview=async(role,body)=>{
  const invoke=async()=>{
  const response=await requestEg('/kt134/original-page-review',{
   method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'text/plain',
    'X-KT134-Review-Role':role,'X-KT134-Text-Part':'1','X-KT134-Merge-Review':'1'},
   body:JSON.stringify(body)
  },role);
  if(!response.ok){
   if([429,502,503,504].includes(response.status))invalid('EG_ORIGINAL_MERGE_TEMPORARY_FAILURE');
   invalid('EG_ORIGINAL_MERGE_FAILED');
  }
  return response.json();
  };
  return checkpointMerge?checkpointMerge({role,body,invoke}):invoke();
 };
 return Object.freeze({
  async reviewOriginalPage({role,page}){
    const response=await requestEg('/kt134/original-page-review',{
      method:'POST',headers:{Authorization:'Bearer '+accessToken,
        'Content-Type':page.contentType||'application/pdf','X-KT134-Review-Role':role,
        ...(page.textPart?{'X-KT134-Text-Part':'1'}:{})},
      body:page.bytes
    },role);
    if(!response.ok){
     if([429,502,503,504].includes(response.status))invalid('EG_ORIGINAL_PAGE_TEMPORARY_FAILURE');
     if(response.status===401||response.status===403)invalid('EG_ORIGINAL_PAGE_CREDENTIAL_REJECTED');
     if(response.status===413)invalid('EG_ORIGINAL_PAGE_PAYLOAD_TOO_LARGE');
     invalid('EG_ORIGINAL_PAGE_REVIEW_FAILED');
    }
    const result=await response.json();
    if(result?.role!==role)invalid('EG_ORIGINAL_PAGE_ROLE_MISMATCH');
    return {...result,documentId:page.documentId,pageNumber:page.pageNumber};
  },
  async invokeAuthor({caseId,revision,subject,evidence}){
    const stage4=stage4RequestFactory
      ?await stage4RequestFactory({caseId,revision,subject,evidence})
      :buildKt134CompleteStage4Request({caseId,revision,bundle:evidence});
    if(stage4?.task!=='draft_normative_proposal'||stage4?.caseId!==caseId||
       !value(stage4.subject)||!value(stage4.scope)||!Array.isArray(stage4.parcelIds)||
       !value(stage4.requestId))invalid('EG_STAGE4_PAYLOAD_MISSING');
    let stage4WithReviews=evidence?.originalReviews
      ?{...stage4,completeCaseEvidence:{...stage4.completeCaseEvidence,originalReviews:evidence.originalReviews}}
      :stage4;
    const sourceTexts=stage4WithReviews.completeCaseEvidence?.sourceTexts||[];
    let reviews=stage4WithReviews.completeCaseEvidence?.originalReviews||[];
    const sourceRequiresWaves=sourceTexts.some(doc=>typeof doc.text==='string'&&doc.text.length>16000);
    let sourceMerged=false;
    if(!reviews.length&&stage4.kt134AutomaticInterim===true&&
       (sourceRequiresWaves||byteSize(stage4WithReviews)>96000)){
      const merged=await mergeSourceTexts(sourceTexts);
      if(merged.length){
        sourceMerged=true;
        reviews=merged;
        stage4WithReviews={...stage4WithReviews,completeCaseEvidence:{
          ...stage4WithReviews.completeCaseEvidence,originalReviews:reviews,
          sourceTexts:[],sourceTextTruncated:true,
          sourceTruncationNotice:'Извлечените текстове са прегледани поетапно. Обобщението не замества оригиналите.'
        }};
      }
    }
    const hasOriginalReviews=reviews.length>0;
    const stage4Oversize=byteSize(stage4WithReviews)>1_000_000;
    if(hasOriginalReviews&&!sourceMerged&&(stage4Oversize||sourceRequiresWaves)){
      const originalReviews=stage4Oversize?await mergeOriginalReviews(reviews,mergeReview):reviews;
      stage4WithReviews={...stage4WithReviews,completeCaseEvidence:{
       ...stage4WithReviews.completeCaseEvidence,originalReviews
      }};
      if(sourceRequiresWaves||byteSize(stage4WithReviews)>1_000_000){
        const detail=stage4WithReviews.completeCaseEvidence;
        const mergedTexts=await mergeSourceTexts(detail.sourceTexts||[]);
        if(mergedTexts.length)stage4WithReviews={...stage4WithReviews,completeCaseEvidence:{
          ...detail,originalReviews:[...originalReviews,...mergedTexts],
          sourceTexts:[],sourceTextTruncated:true,
          sourceTruncationNotice:'Извлечените текстове са прегледани поетапно. Обобщението не замества оригиналите.'
        }};
      }
    }
    if(hasOriginalReviews&&byteSize(stage4WithReviews)>1_000_000){
      const detail=stage4WithReviews.completeCaseEvidence;
      const mergedStructure=await mergeStructured({
        evidence:stage4WithReviews.evidence,documentRecords:detail.documentRecords,documents:detail.documents
      });
      if(mergedStructure.length)stage4WithReviews={...stage4WithReviews,evidence:[],completeCaseEvidence:{
        ...detail,documentRecords:[],documents:[],originalReviews:[...detail.originalReviews,...mergedStructure],
        structuredEvidenceNotice:'Структурираните доказателства са прегледани поетапно. Сверете обобщението с оригиналите.'
      }};
    }
    if(hasOriginalReviews&&byteSize(stage4WithReviews)>1_000_000){
      const detail=stage4WithReviews.completeCaseEvidence;
      const spatial=await mergeSpatial(detail.gis,detail.piMaster);
      if(spatial.merged.length)stage4WithReviews={...stage4WithReviews,completeCaseEvidence:{
        ...detail,gis:spatial.gis,piMaster:null,
        originalReviews:[...detail.originalReviews,...spatial.merged],
        spatialEvidenceNotice:'Пълните пространствени редове са прегледани поетапно. Използвайте оригиналите за проверка.'
      }};
    }
    const transport=hasOriginalReviews?stage4WithReviews:limitKt134Stage4Payload(stage4WithReviews);
    // Only this truthful, bounded evidence set was seen by EG Author/Reviewer.
    // Use it also for Stage5 provenance; never imply dropped text was examined.
    const response=await post('/stage4-proposal',transport);
    if(response.caseId!==caseId||String(response.evidenceRevision)!==String(stage4.evidenceRevision)||
       !value(response.authorDraft))invalid('EG_STAGE4_RESULT_MISMATCH');
    const authorMatch=chosen(response.authorDraft);
    const reviewedMatch=chosen(response.draft);
    if(!authorMatch&&!reviewedMatch)invalid('EG_AUTHOR_NO_ROUTE');
    const panelId=Number(authorMatch?.[1]||reviewedMatch?.[1]);
    const documentTitle=value(authorMatch?.[2]||reviewedMatch?.[2])||'Проект на административен документ';
    active={caseId,revision,stage4:transport,response,originalReviews:evidence?.originalReviews};
    return {caseId,revision,status:'draft',expertApproved:false,panelId,
       reasoning:response.authorDraft,content:response.authorDraft,documentTitle};
  },
  async invokeReviewer({caseId,revision,authorProposal}){
    const x=active;
    if(x?.caseId!==caseId||x.revision!==revision)invalid('EG_REVIEW_CASE_MISMATCH');
    const d=x.response.reviewerIntermediate;
    if(!d||!value(x.response.reviewerIntermediateProof)||d.intermediateConfirmed!==true)
      invalid('EG_REVIEWER_NOT_CONFIRMED');
    if(d.reviewedText!==x.response.draft||d.caseId!==caseId||
       Number(d.selectedPanelId)<1||Number(d.selectedPanelId)>22)
       invalid('EG_REVIEWER_WRONG_CASE_OR_ROUTE');
    const match=chosen(d.reviewedText);
    if(!match||Number(match[1])!==Number(d.selectedPanelId))
       invalid('EG_REVIEWER_ROUTE_MISMATCH');
    const raw=x.response.normativeAudit?.reviewVerdict;
    const verdict=raw==='pass'?'agree':raw==='revise'?'qualified':'disagree';
    return {caseId,revision,verdict,reasoning:d.reviewedText,
      suggestions:Array.isArray(x.response.normativeAudit?.findings)?
        x.response.normativeAudit.findings.filter(y=>typeof y==='string'):[],
      intermediateDecision:{
        confirmed:true,panelId:Number(d.selectedPanelId),
        reasoning:d.reviewedText,
        ...(Number(d.selectedPanelId)!==authorProposal.panelId?
          {correctedProposal:d.reviewedText}:{})
      }
    };
  },
  async generateStage5Draft({caseId,revision,reviewerDecision}){
    const x=active;
    if(x?.caseId!==caseId||x.revision!==revision||
       Number(x.response.reviewerIntermediate?.selectedPanelId)!==reviewerDecision.panelId)
       invalid('EG_STAGE5_REVIEW_HANDOFF_MISMATCH');
    const d=x.response.reviewerIntermediate;
    const match=chosen(d.reviewedText);
    if(!match)invalid('EG_STAGE5_PANEL_NOT_FOUND');
    const stage4=x.stage4;
    const detail=stage4.completeCaseEvidence;
    const sourceTexts=detail?.sourceTexts||[];
    const establishedFacts=(stage4.evidence||[]).filter(x=>x.status==='established');
    const stage5Request={
      task:'draft_stage5_document',requestId:stage4.requestId,
      caseId,subject:stage4.subject,scope:stage4.scope,
      parcelIds:stage4.parcelIds,evidenceRevision:stage4.evidenceRevision,
      stage4Version:Number.isInteger(stage4.stage4Version)?stage4.stage4Version:1,
      selectedPanelLine:match[0].trim(),
      selectedPanelId:reviewerDecision.panelId,
      documentTitle:value(match[2]),
      incomingReference:value(stage4.incomingReference),
      confirmedStage4Text:d.reviewedText,
      reviewerIntermediate:d,
      reviewerIntermediateProof:x.response.reviewerIntermediateProof,
      automaticReviewerIntermediate:true,expertConfirmed:false,
      projectOnly:true,qualificationRecord:x.response.qualificationRecord,
      qualificationProof:x.response.qualificationProof,
      qualificationGate:x.response.qualificationGate,
      caseContext:{
       originalReviews:stage4.completeCaseEvidence?.originalReviews,
       parcels:stage4.completeCaseEvidence?.parcels||[],
       gis:stage4.completeCaseEvidence?.gis||null,
       pdf1Ref:stage4.completeCaseEvidence?.pdf1Ref||null,
       pdf2Ref:stage4.completeCaseEvidence?.pdf2Ref||null,
       documents:sourceTexts,
       confirmedFacts:establishedFacts,
       ...(detail?.sourceTextTruncated===true?{
        sourceTruncationNotice:detail.sourceTruncationNotice||
         'Етап 4 е използвал извадки. Пълният текст е в оригиналите на преписката.'
       }:{})
      }
    };
    if(!stage5Request.documentTitle)invalid('EG_STAGE5_NO_DOCUMENT_TITLE');
    let result;
    if(stage5Request.caseContext.originalReviews?.length){
      if(byteSize(stage5Request)>1_000_000){
        const isAggregate=item=>item.author?.every(page=>page.aggregate===true)&&
          item.reviewer?.every(page=>page.aggregate===true);
        const accepted=stage5Request.caseContext.originalReviews;
        const raw=accepted.filter(item=>!isAggregate(item));
        if(raw.length)stage5Request.caseContext.originalReviews=[
          ...await mergeOriginalReviews(raw,mergeReview),...accepted.filter(isAggregate)
        ];
        if(byteSize(stage5Request)>1_000_000){
          const mergedTexts=await mergeSourceTexts(stage5Request.caseContext.documents);
          if(mergedTexts.length){
            stage5Request.caseContext.originalReviews=[...stage5Request.caseContext.originalReviews,...mergedTexts];
            stage5Request.caseContext.documents=[];
            stage5Request.caseContext.sourceTruncationNotice=
              'Извлечените текстове са прегледани поетапно. Обобщението не замества оригиналите.';
          }
        }
      }
      if(byteSize(stage5Request)>1_000_000){
        const context=stage5Request.caseContext;
        const mergedStructure=await mergeStructured({confirmedFacts:context.confirmedFacts,parcels:context.parcels});
        if(mergedStructure.length)stage5Request.caseContext={
          ...context,confirmedFacts:[],parcels:[],originalReviews:[...context.originalReviews,...mergedStructure],
          structuredEvidenceNotice:'Структурираните доказателства са прегледани поетапно. Сверете обобщението с оригиналите.'
        };
      }
      if(byteSize(stage5Request)>1_000_000){
        const context=stage5Request.caseContext;
        const spatial=await mergeSpatial(context.gis);
        if(spatial.merged.length)stage5Request.caseContext={...context,gis:spatial.gis,
          originalReviews:[...context.originalReviews,...spatial.merged],
          spatialEvidenceNotice:'Пълните пространствени редове са прегледани поетапно. Използвайте оригиналите за проверка.'
        };
      }
      result=await post('/stage5-document',stage5Request);
    }else try{
      result=await post('/stage5-document',fitStage5Request(stage5Request,96000));
    }catch(error){
      if(error.code!=='EG_STAGE5_PAYLOAD_TOO_LARGE'||byteSize(stage5Request)<=41000)throw error;
      result=await post('/stage5-document',fitStage5Request(stage5Request,41000));
    }
    if(result.caseId!==caseId||!value(result.draft)||result.projectOnly!==true||
       result.documentIssued!==false||result.automaticReviewerIntermediate!==true)
       invalid('EG_STAGE5_RESULT_MISMATCH');
    return {caseId,revision,status:'draft',expertApproved:false,
       panelId:reviewerDecision.panelId,
       documentTitle:result.reviewerProposalOnly===true?result.documentTitle:stage5Request.documentTitle,
       content:result.draft,editorialNotes:Array.isArray(result.editorialFlags)
        ?result.editorialFlags.filter(note=>typeof note==='string'):[]};
  }
 });
}

