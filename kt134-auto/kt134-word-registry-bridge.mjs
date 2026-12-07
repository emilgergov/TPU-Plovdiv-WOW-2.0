const kt134DocxUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const kt134DocxHex=bytes=>Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
async function kt134DocxSha(bytes){return kt134DocxHex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}
function kt134DocxProblem(code){const e=new Error(code);e.code=code;throw e;}
async function kt134DocxJson(res,code){if(!res.ok)kt134DocxProblem(code+'_'+res.status);try{return await res.json();}catch{kt134DocxProblem(code+'_INVALID_JSON');}}
export function createKt134WordRegistryBridge({nativeFetch, kt125Origin}) {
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
    if(origin!==publicOrigin) kt134DocxProblem('KT134_REQUEST_ORIGIN_DENIED');
    if(!cookie||cookie.length>8192)kt134DocxProblem('KT125_SESSION_REQUIRED');
    if(!kt134DocxUuid.test(caseId)||!Number.isSafeInteger(caseRevision)||caseRevision<0)kt134DocxProblem('KT134_CASE_ID_OR_REVISION_INVALID');
    if(!/^[A-Za-z0-9_.-]{1,200}\.docx$/.test(filename))kt134DocxProblem('KT134_DOCX_NAME_INVALID');
    const bytes=docxBytes instanceof Uint8Array?docxBytes:new Uint8Array(docxBytes||[]);
    if(bytes.length<100||bytes.length>900000||bytes[0]!==80||bytes[1]!==75||bytes[2]!==3||bytes[3]!==4)kt134DocxProblem('KT134_DOCX_INVALID');
    const path=`/kt126/registry/${caseId}/artifacts`;
    // Version is assigned by KT125 within its own D1 INSERT, never from a 50-row list.
    const res=await send({path,cookie,method:'POST',headers:{'Content-Type':'application/octet-stream','X-Document-Name':encodeURIComponent(filename),'X-Case-Revision':String(caseRevision),'X-Document-Version':'auto'},body:bytes});
    const saved=await kt134DocxJson(res,'KT125_ARTIFACT_WRITE');
    const artifact=saved.artifact;
    if(!kt134DocxUuid.test(artifact?.artifact_id||'')||artifact.filename!==filename||!Number.isSafeInteger(artifact.document_version)||artifact.document_version<1||artifact.case_revision!==caseRevision)kt134DocxProblem('KT125_ARTIFACT_RECEIPT_INVALID');
    const proof=await send({path:path+'/'+artifact.artifact_id,cookie});
    if(!proof.ok)kt134DocxProblem('KT125_ARTIFACT_READBACK_'+proof.status);
    const obtained=new Uint8Array(await proof.arrayBuffer());
    if(obtained.length!==bytes.length||await kt134DocxSha(obtained)!==await kt134DocxSha(bytes))kt134DocxProblem('KT125_ARTIFACT_READBACK_MISMATCH');
    // Do not call a document current when the case has advanced while it was saved.
    // Read through the SAME authenticated KT125 service, rather than trusting a receipt.
    const latest=await kt134DocxJson(await send({path:`/kt126/registry/${caseId}`,cookie}), 'KT125_CASE_READBACK');
    if(latest?.record?.case_id!==caseId || !Number.isSafeInteger(latest?.record?.revision))kt134DocxProblem('KT125_CASE_READBACK_INVALID');
    if(latest.record.revision!==caseRevision)kt134DocxProblem('KT134_DRAFT_STALE_AFTER_CASE_UPDATE');
    return {stored:true,caseId,sourceRevision:caseRevision,verifiedCaseRevision:latest.record.revision,artifactId:artifact.artifact_id,documentVersion:artifact.document_version,sha256:await kt134DocxSha(bytes),downloadPath:path+'/'+artifact.artifact_id,expertApproved:false,documentIssued:false};
  }
  return {store};
}

async function kt134WordSaveProof(secret, request, caseId, revision, docxBase64, expires) {
  const cookie = (request.headers.get("cookie") || "").split(";").map(value => value.trim()).find(value => value.startsWith("__Host-wow-local="));
  if (!cookie) kt134DocxProblem("KT125_SESSION_REQUIRED");
  const utf8 = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", utf8.encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign","verify"]);
  const payload = utf8.encode(JSON.stringify(["kt134-word-save-v1",cookie,caseId,revision,docxBase64,expires]));
  return {key,payload};
}
export async function kt134WordSaveReceipt(secret, request, caseId, revision, docxBase64) {
  const expires = Date.now()+300000;
  const {key,payload} = await kt134WordSaveProof(secret,request,caseId,revision,docxBase64,expires);
  const mac = await crypto.subtle.sign("HMAC",key,payload);
  return {expires,mac:btoa(String.fromCharCode(...new Uint8Array(mac)))};
}
export async function kt134SaveFinishedWord(request, env, nativeFetch) {
  const json = (body,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
  if (request.method!=="POST" || request.headers.get("origin")!==new URL(request.url).origin)
    return json({error:"KT134_REQUEST_ORIGIN_DENIED"},403);
  try {
    if (!env.KT134_EG_ACCESS_TOKEN) kt134DocxProblem("KT134_WORD_SAVE_NOT_CONFIGURED");
    const text = await request.text();
    if (text.length>1210000) kt134DocxProblem("KT134_DOCX_INVALID");
    const {caseId,revision,docxBase64,receipt} = JSON.parse(text);
    if (!kt134DocxUuid.test(caseId)||!Number.isSafeInteger(revision)||revision<0||
       typeof docxBase64!=="string"||docxBase64.length>1200000||
       !Number.isSafeInteger(receipt?.expires)||receipt.expires<Date.now()||
       typeof receipt.mac!=="string"||!/^[A-Za-z0-9+/]{43}=$/.test(receipt.mac))
      kt134DocxProblem("KT134_WORD_SAVE_RECEIPT_INVALID");
    const {key,payload}=await kt134WordSaveProof(env.KT134_EG_ACCESS_TOKEN,request,caseId,revision,docxBase64,receipt.expires);
    if (!await crypto.subtle.verify("HMAC",key,Uint8Array.from(atob(receipt.mac),char=>char.charCodeAt(0)),payload))
      kt134DocxProblem("KT134_WORD_SAVE_RECEIPT_INVALID");
    const bytes=Uint8Array.from(atob(docxBase64),char=>char.charCodeAt(0));
    const {store}=createKt134WordRegistryBridge({nativeFetch,kt125Origin:"https://tpu-plovdiv-kt125-local-auth.emilgergov.workers.dev"});
    const artifact=await store({request,caseId,caseRevision:revision,filename:"KT134_"+caseId+"_PROEKT.docx",docxBytes:bytes});
    return json({artifact});
  } catch(error) {
    return json({error:/^[A-Z0-9_]{4,85}$/.test(error?.code||"")?error.code:"KT134_WORD_SAVE_UNAVAILABLE"},422);
  }
}