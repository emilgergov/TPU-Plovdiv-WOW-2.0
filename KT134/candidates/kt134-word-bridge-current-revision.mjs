// KT134 -> existing KT125 / KT126 artifact registry. Candidate; no deployed wiring.
// Called only after trusted KT134 server-side generation, never with browser-selected bytes.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hex=bytes=>Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
async function sha(bytes){return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}
function problem(code){const e=new Error(code);e.code=code;throw e;}
async function asJson(res,code){if(!res.ok)problem(code+'_'+res.status);try{return await res.json();}catch{problem(code+'_INVALID_JSON');}}
export function createKt134WordRegistryBridge({nativeFetch,kt125Origin}) {
  if(typeof nativeFetch!=='function'||!/^https:\/\/[^/]+$/.test(kt125Origin)) throw Error('KT125_BINDING_REQUIRED');
  async function send({path,cookie,method='GET',headers={},body}){
    const h=new Headers(headers);h.set('Accept','application/json');h.set('Cookie',cookie);
    if(method==='POST') {h.set('Origin',kt125Origin);h.set('Sec-Fetch-Site','same-origin');}
    return nativeFetch(new Request(kt125Origin+path,{method,headers:h,body,redirect:'manual'}));
  }
  async function store({request,caseId,caseRevision,filename,docxBytes}){
    const cookie=request?.headers?.get('Cookie');
    const origin=request?.headers?.get('Origin');
    const publicOrigin=new URL(request.url).origin;
    if(origin!==publicOrigin) problem('KT134_REQUEST_ORIGIN_DENIED');
    if(!cookie||cookie.length>8192)problem('KT125_SESSION_REQUIRED');
    if(!uuid.test(caseId)||!Number.isSafeInteger(caseRevision)||caseRevision<0)problem('KT134_CASE_ID_OR_REVISION_INVALID');
    if(!/^[A-Za-z0-9_.-]{1,200}\.docx$/.test(filename))problem('KT134_DOCX_NAME_INVALID');
    const bytes=docxBytes instanceof Uint8Array?docxBytes:new Uint8Array(docxBytes||[]);
    if(bytes.length<100||bytes.length>900000||bytes[0]!==80||bytes[1]!==75||bytes[2]!==3||bytes[3]!==4)problem('KT134_DOCX_INVALID');
    const path=`/kt126/registry/${caseId}/artifacts`;
    const res=await send({path,cookie,method:'POST',headers:{'Content-Type':'application/octet-stream','X-Document-Name':encodeURIComponent(filename),'X-Case-Revision':String(caseRevision),'X-Document-Version':'auto'},body:bytes});
    const saved=await asJson(res,'KT125_ARTIFACT_WRITE');
    const artifact=saved.artifact;
    if(!uuid.test(artifact?.artifact_id||'')||artifact.filename!==filename||!Number.isSafeInteger(artifact.document_version)||artifact.document_version<1||artifact.case_revision!==caseRevision)problem('KT125_ARTIFACT_RECEIPT_INVALID');
    const proof=await send({path:path+'/'+artifact.artifact_id,cookie});
    if(!proof.ok)problem('KT125_ARTIFACT_READBACK_'+proof.status);
    const obtained=new Uint8Array(await proof.arrayBuffer());
    if(obtained.length!==bytes.length||await sha(obtained)!==await sha(bytes))problem('KT125_ARTIFACT_READBACK_MISMATCH');
    // An unchanged DOCX is not proof that the dossier itself is still current.
    const latest=await asJson(await send({path:`/kt126/registry/${caseId}`,cookie}), 'KT125_CASE_READBACK');
    if(latest?.record?.case_id!==caseId || !Number.isSafeInteger(latest?.record?.revision))problem('KT125_CASE_READBACK_INVALID');
    if(latest.record.revision!==caseRevision)problem('KT134_DRAFT_STALE_AFTER_CASE_UPDATE');
    return {stored:true,caseId,sourceRevision:caseRevision,verifiedCaseRevision:latest.record.revision,artifactId:artifact.artifact_id,documentVersion:artifact.document_version,sha256:await sha(bytes),downloadPath:path+'/'+artifact.artifact_id,expertApproved:false,documentIssued:false};
  }
  return {store};
}