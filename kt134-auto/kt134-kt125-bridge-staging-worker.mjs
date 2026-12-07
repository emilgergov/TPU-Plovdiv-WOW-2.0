import {kt134SaveFinishedWord} from './kt134-word-registry-bridge.mjs';
import bmp from 'bmp-js';
import tiff from 'utif';
import {encode as encodePng} from 'fast-png';
import {Buffer} from 'node:buffer';
import {PDFDocument} from 'pdf-lib';
import {read as readWorkbook} from 'xlsx';
import {cinematicAccountBackdrop, panorama} from './kt134-cinematic-account.mjs';
import cinematicPortalUI from './KT134_CINEMATIC_PORTAL_PREVIEW.html';
/**
 * KT134 isolated test. Native service binding only, no production D1 binding.
 * Preserve prior synthetic preview and storage smoke endpoints untouched.
 */
import existing from './kt134-staging-preview-worker.mjs';
import {createKt134NativeAuthProxy} from './kt134-kt125-native-auth-proxy.mjs';
import {createKt134NativeCaseReader} from './kt134-native-case-http.mjs';
import {createKt134NativeCaseList} from './kt134-native-case-list.mjs';
import {createKt134NativeAutomaticHandler} from './kt134-native-automatic-route.mjs';
import {createKt134NativeCaseRegistration} from './kt134-native-new-case-registration.mjs';
import {createKt134NativeOriginalTransport,fetchKt126OriginalWithRetry} from './kt134-native-original-transport.mjs';
import visualDashboardUI from './KT134_CINEMATIC_DASHBOARD_PREVIEW.html';
import visualAutoUI from './KT134_CINEMATIC_AUTOMATIC_PREVIEW.html';
import autoUI from './KT134_PROTECTED_INTEGRATION_UI.html';
import dashboardUI from './KT134_EMBEDDED_DASHBOARD.html';
import approvedE1Reader from './kt134-e1-approved-reader-text.mjs';
import {createKt134NativeStage1Completion} from './kt134-native-stage1-completion.mjs';
const nativeOrigin='https://tpu-plovdiv-kt125-local-auth.emilgergov.workers.dev';
const json=(body,status=200)=>new Response(JSON.stringify(body),{
 status,headers:{'content-type':'application/json; charset=utf-8',
 'cache-control':'no-store','x-content-type-options':'nosniff',
 'x-frame-options':'DENY','referrer-policy':'no-referrer'}
});
const classicOrigin='https://kt133-tpu-plovdiv-kt125-local-auth.emilgergov.workers.dev';
const classicModulePath=/^\/module(?:\/|$)/;
const classicVisualPath=/^\/__kt133_(?:approved_visuals\.(?:css|js)|institutional_word\.mjs)$/;
const classicAuthorPath=/^\/kt126\/author(?:\/(?:author|subject-improve|scope-improve|stage4-proposal|stage4-expert-decision|stage5-document))?$/;
const classicRegistryClientPath='/kt126/client.js';
const classicRegistryPath=/^\/kt126\/registry(?:\/|$)/;
function classicLocalTarget(value,base,previewQuery){
 const target=new URL(value,base);
 if(![classicOrigin,nativeOrigin].includes(target.origin))return null;
 const {pathname,search,hash}=target;
 if(pathname==='/auth/login')return '/auth/login'+previewQuery;
 if(pathname==='/auth/logout')return '/auth/logout'+previewQuery;
 if(pathname==='/member')return '/kt134/profile'+previewQuery;
 if(pathname==='/'||pathname==='/module'||pathname==='/module/')
  return '/kt134/dashboard'+previewQuery;
 if(classicModulePath.test(pathname)||classicVisualPath.test(pathname)||pathname===classicRegistryClientPath||classicRegistryPath.test(pathname)||classicAuthorPath.test(pathname))
  return pathname+search+hash;
 return null;
}
async function serveClassic(request,url,env,previewQuery){
 const read=request.method==='GET'||request.method==='HEAD';
 const authorRequest=classicAuthorPath.test(url.pathname);
 if(authorRequest?request.method!=='POST':(!read&&(!classicRegistryPath.test(url.pathname)||
    !['POST','PUT','PATCH','DELETE'].includes(request.method))))
  return json({error:'METHOD_NOT_ALLOWED'},405);
 if(!read&&(request.headers.get('Origin')!==url.origin||
    request.headers.get('Sec-Fetch-Site')==='cross-site'))
  return json({error:'ORIGIN_REJECTED'},403);
 if(!env.KT133_CLASSIC?.fetch)return json({error:'KT133_CLASSIC_NOT_CONFIGURED'},503);
 const cookie=request.headers.get('Cookie')||'';
 const sessions=cookie.split(';').map(part=>part.trim())
  .filter(part=>part.startsWith('__Host-wow-local='));
 if(cookie.length>8000||sessions.length!==1){
  if(authorRequest||classicRegistryPath.test(url.pathname))return json({error:'KT125_LOGIN_REQUIRED'},401);
  return Response.redirect(new URL('/auth/login'+previewQuery,url),303);
 }
 const headers=new Headers();
 const allowedHeaders=['Accept','Content-Type','Range','If-Match','If-None-Match'];
 // KT125 verifies these against the case, the authenticated actor and the
 // current registry revision. Preserve them on the classic author hop.
 if(authorRequest)allowedHeaders.push('X-KT126-Case','X-KT126-Revision');
 if(!read&&classicRegistryPath.test(url.pathname))
  allowedHeaders.push('X-Document-Name','X-Case-Revision','X-Document-Version');
 for(const name of allowedHeaders){
  const value=request.headers.get(name);
  if(value!==null)headers.set(name,value);
 }
 headers.set('Cookie',sessions[0]);
 if(!read){
  headers.set('Origin',classicOrigin);
  headers.set('Referer',classicOrigin+'/module/');
 }
 const target=classicOrigin+url.pathname+url.search;
 let upstream;
 try{
  const makeRequest=()=>new Request(target,{
   method:request.method,headers,body:read?undefined:request.body,redirect:'manual'
  });
  const fetchClassic=env.KT133_CLASSIC.fetch.bind(env.KT133_CLASSIC);
  const originalRead=request.method==='GET'&&
   /^\/kt126\/registry\/[a-f0-9-]{36}\/(?:attachments|source(?:\/[a-f0-9-]{36})?(?:\/part\/\d+)?)$/i.test(url.pathname);
  upstream=originalRead?await fetchKt126OriginalWithRetry(fetchClassic,makeRequest):
   await fetchClassic(makeRequest());
  if(originalRead&&!upstream.ok&&![401,403].includes(upstream.status))
   console.warn('KT126 classic original read rejected',{status:upstream.status});
 }catch{return json({error:'KT133_CLASSIC_UNAVAILABLE'},503)}
 const outgoing=new Headers(upstream.headers);
 outgoing.set('Cache-Control','private, no-store');
 outgoing.delete('Set-Cookie');
 const location=outgoing.get('Location');
 if(location){
  let local;
  try{local=classicLocalTarget(location,target,previewQuery)}catch{}
  if(!local)return json({error:'KT133_CLASSIC_UNEXPECTED_REDIRECT'},502);
  outgoing.set('Location',local);
 }
 const response=new Response(upstream.body,{status:upstream.status,headers:outgoing});
 if(request.method!=='GET'||!upstream.ok||
    !(outgoing.get('Content-Type')||'').includes('text/html'))return response;
 const rewriter=new HTMLRewriter();
 if(url.pathname==='/module/vt03/kt80/KT83_VT02_P1_P6_VISUAL_TEST.html'){
  // The registry can restore an intake without running the upload-time PDF loader.
  // Initialize the same reader for the original document preview on that path.
  rewriter.on('head',{element(el){
   el.append('<script defer src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>',{html:true});
  }});
 }
 for(const [selector,attribute] of [['a[href]','href'],['form[action]','action'],
    ['script[src]','src'],['link[href]','href'],['iframe[src]','src'],['img[src]','src']]){
  rewriter.on(selector,{element(el){
   const value=el.getAttribute(attribute);
   if(!value||value.startsWith('#'))return;
   const local=classicLocalTarget(value,target,previewQuery);
   if(local)el.setAttribute(attribute,local);
  }});
 }
 return rewriter.transform(response);
}
const entry=`<!doctype html><html lang="bg"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>КТ134 — защитен тестов вход</title>
<style>body{font:15px/1.6 Verdana,Arial,sans-serif;background:#142c23;color:#f4e9c6;margin:0;padding:7vh 5vw}main{max-width:860px;margin:auto;background:#1d3b30;border:1px solid #a58535;border-radius:18px;padding:28px}h1{color:#e6c56e;font-size:23px}label,input,button{display:block;margin:14px 0}input{width:96%;padding:13px;font:inherit;border-radius:7px}button{padding:12px 22px;border:0;border-radius:8px;background:#e6c56e;color:#14251c;font-weight:bold;cursor:pointer}.note{color:#d4c699}a{color:#eed17f}pre{white-space:pre-wrap;word-break:break-word}</style></head><body><main><h1>КТ134 — проверка на защитената преписка</h1><p>Това е техническа проверка на съществуващия достъп КТ125. Окончателният автоматичен анализ и Word проект още не са публикувани на този екран.</p><p><a href="/auth/login">Вход със съществуващия профил КТ125</a> · <a href="/kt134/final-test">Автоматичен тест с петте гейта</a></p><label for="case">Уникален идентификатор на преписката (UUID)</label><input id="case" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" autocomplete="off"><button id="check">Провери разрешения достъп</button><pre id="out" aria-live="polite"></pre><p class="note">Не въвеждайте пароли или документи в това поле. Не се извършва административно одобрение.</p></main><script>
document.getElementById('check').onclick=async()=>{
 const id=document.getElementById('case').value.trim();
 const out=document.getElementById('out');out.textContent='Проверка...';
 try{const r=await fetch('/kt134/case-status?caseId='+encodeURIComponent(id),{credentials:'same-origin',cache:'no-store'});
 const x=await r.json();out.textContent=r.ok?'Потвърдено право за достъп. Преписка: '+x.caseId+'; ревизия: '+x.revision:'Неуспешна проверка: '+(x.error||r.status)}
 catch{out.textContent='Няма връзка с проверката'}}
</script></body></html>`;
export default {
 async fetch(request,env,ctx){
  const url=new URL(request.url);
  const path=url.pathname;
  const cinematic=url.searchParams.get('preview')==='cinematic';
  const previewQuery=cinematic?'?preview=cinematic':'';
  if(path==='/kt134/portal-preview'&&request.method==='GET'){
   return new Response(cinematicPortalUI.replaceAll('scenes/wow-plovdiv-panorama.webp',panorama),{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}});
  }
  const nativeFetch=env.KT125_NATIVE?.fetch?.bind(env.KT125_NATIVE);
  if(path==='/auth/login'||path==='/auth/logout'){
   if(!nativeFetch)return json({error:'KT125_NATIVE_NOT_CONFIGURED'},503);
   return createKt134NativeAuthProxy({nativeFetch})(request);
  }
  if(classicModulePath.test(path)||classicVisualPath.test(path)||path===classicRegistryClientPath||classicRegistryPath.test(path)||classicAuthorPath.test(path)){
   return serveClassic(request,url,env,previewQuery);
  }
  // New dossier uses the SAME native KT126 sequence and original-file store
  // as classic E1. No parallel registry, no new identity architecture.
  if(path==='/kt134/new-case/register'){
   if(!nativeFetch)return json({error:'KT125_NATIVE_NOT_CONFIGURED'},503);
   try{
    const register=createKt134NativeCaseRegistration({nativeFetch});
    const result=await register({request,intakeValidated:true});
    return json(result,201);
   }catch(error){
    const code=/^[A-Z0-9_]{5,90}$/.test(error?.code||'')?
      error.code:'KT134_NATIVE_REGISTRATION_UNAVAILABLE';
    return json({error:code},code==='KT125_LOGIN_REQUIRED'?401:
     code==='KT125_CASE_CREATE_FORBIDDEN'?403:422);
   }
  }
  if(path.startsWith('/kt134/new-case/original/')){
   if(!nativeFetch)return json({error:'KT125_NATIVE_NOT_CONFIGURED'},503);
   try{
    const transfer=createKt134NativeOriginalTransport({nativeFetch});
    return json(await transfer(request));
   }catch(error){
    const code=/^[A-Z0-9_]{5,90}$/.test(error?.code||'')?
      error.code:'KT134_NATIVE_ORIGINAL_WRITE_UNAVAILABLE';
    return json({error:code},code==='KT125_LOGIN_REQUIRED'?401:
      code==='KT125_CASE_ACCESS_DENIED'?403:422);
   }
  }
  if(path==='/kt134/e1/approved-reader.js'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   return new Response(approvedE1Reader,{headers:{
    'content-type':'text/javascript; charset=utf-8',
    'cache-control':'private, max-age=1800','x-content-type-options':'nosniff'}});
  }
  if(path==='/kt134/new-case/complete-stage1'){
   if(request.method!=='POST')return json({error:'METHOD_NOT_ALLOWED'},405);
   if(!nativeFetch||!env.KT134_EG_NATIVE?.fetch||!env.KT134_EG_ACCESS_TOKEN)
    return json({error:'KT134_E1_SERVICES_UNAVAILABLE'},503);
   try{
    const handler=createKt134NativeStage1Completion({
      nativeFetch,egFetch:env.KT134_EG_NATIVE.fetch.bind(env.KT134_EG_NATIVE),
      egAccessToken:env.KT134_EG_ACCESS_TOKEN});
    const result=await handler({request});
    return json(result);
   }catch(error){
    const code=/^[A-Z0-9_]{5,90}$/.test(error?.code||'')?
      error.code:'KT134_E1_UNAVAILABLE';
    return json({error:code},code==='KT125_LOGIN_REQUIRED'?401:
      code==='KT125_CASE_ACCESS_DENIED'||code==='KT125_CASE_WRITE_DENIED'?403:
      code==='KT126_STAGE1_REVISION_CONFLICT'?409:422);
   }
  }
  if(path==='/kt134/automatic/save-word'){
   if(!nativeFetch)return json({error:'KT125_NATIVE_NOT_CONFIGURED'},503);
   return kt134SaveFinishedWord(request,env,nativeFetch);
  }
  if(path==='/kt134/automatic/draft'||path==='/kt134/automatic/draft-events'){
   if(!nativeFetch)return json({error:'KT125_NATIVE_NOT_CONFIGURED'},503);
   if(!env.KT134_EG_ACCESS_TOKEN)return json({error:'KT134_EG_SECRET_NOT_PAIRED'},503);
   if(!env.KT134_EG_NATIVE?.fetch)return json({error:'KT134_EG_SERVICE_NOT_BOUND'},503);
   const draft=createKt134NativeAutomaticHandler({
    PDFDocument,readWorkbook,decodeRaster,checkpointBucket:env.BUCKET,
    nativeFetch,nativeRpc:env.KT125_IDENTITY_RPC,
    egWorkerBase:'https://tpu-plovdiv-kt134-eg-test.emilgergov.workers.dev',
    egAccessToken:env.KT134_EG_ACCESS_TOKEN,
    fetchImpl:env.KT134_EG_NATIVE.fetch.bind(env.KT134_EG_NATIVE)
   });
   return draft(request);
  }
  if(path==='/kt134/profile'&&request.method==='GET'){
   const cookie=request.headers.get('cookie')||'';
   if(!cookie||cookie.length>8000)return Response.redirect(new URL('/auth/login'+previewQuery,request.url),303);
   if(!nativeFetch)return json({error:'KT125_NATIVE_NOT_CONFIGURED'},503);
   let profile;
   try{
    profile=await nativeFetch(new Request(nativeOrigin+'/member',{
     headers:{Accept:'text/html',Cookie:cookie},redirect:'manual'
    }));
   }catch{return Response.redirect(new URL('/kt134/dashboard'+previewQuery,request.url),303);}
   if(!profile.ok||!(profile.headers.get('content-type')||'').includes('text/html'))
    return Response.redirect(new URL('/kt134/dashboard'+previewQuery,request.url),303);
   const headers=new Headers(profile.headers);
   headers.set('Cache-Control','private, no-store');
   headers.set('X-Frame-Options','DENY');
   const response=new Response(profile.body,{status:profile.status,headers});
   return new HTMLRewriter()
    .on('a[href="/module/"],a[href="/module"]',{element(el){
     if(cinematic)el.setInnerContent('Към работното табло');
     el.setAttribute('href','/kt134/dashboard'+previewQuery);
    }})
    .on('a[href="/member"]',{element(el){el.setAttribute('href','/kt134/profile'+previewQuery);}})
    .on('head',{element(el){el.append('<style>body{background:radial-gradient(ellipse at 15% 70%,#235944,transparent 55%),#0a251b!important}main{width:min(92%,580px)!important;margin-inline:auto!important}h1{font-family:Georgia,serif!important;color:#f6d698!important}a[href^="/kt134/dashboard"]{background:linear-gradient(#ffe9b2,#d7a33e)!important;color:#102b22!important;border-radius:12px}'+(cinematic?cinematicAccountBackdrop:'')+'</style>',{html:true});}})
    .transform(response);
  }
  if(path==='/kt134/dashboard'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   const dashboard=cinematic?visualDashboardUI:dashboardUI;
   return new Response(dashboard.replaceAll(classicOrigin+'/module/','/module/'),{headers:{
     'content-type':'text/html; charset=utf-8',
     'cache-control':'no-store, private','x-content-type-options':'nosniff',
     'referrer-policy':'no-referrer',
     'content-security-policy':"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: https://emilgergov.github.io; connect-src 'self'; frame-src 'self'; base-uri 'none'; frame-ancestors 'none'"
   }});
  }
  if(path==='/kt134/final-test'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   // The HTML never supplies authentication facts to the server; those are
   // independently verified on every native-KT125 case request.
   return new Response(url.searchParams.get('preview')==='cinematic' ? visualAutoUI : autoUI,{headers:{'content-type':'text/html; charset=utf-8',
     'cache-control':'no-store, private','x-content-type-options':'nosniff',
     'referrer-policy':'no-referrer','x-frame-options':'SAMEORIGIN',
     'content-security-policy':"default-src 'self'; script-src 'unsafe-inline' 'wasm-unsafe-eval' 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'unsafe-inline'; connect-src 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; worker-src 'self' blob: https://cdnjs.cloudflare.com; img-src 'self' data: blob: https://emilgergov.github.io; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"}});
  }
  // Only service readiness, no legal passages or case data are exposed.
  if(path==='/kt134/normative-bridge-check'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   if(!env.KT134_EG_NATIVE?.fetch)return json({ready:false,reason:'EG_SERVICE_MISSING'},503);
   try{
    const reply=await env.KT134_EG_NATIVE.fetch(
      new Request('https://tpu-plovdiv-kt134-eg-test.emilgergov.workers.dev/legal-archive-health',{
        method:'GET',headers:{accept:'application/json'},redirect:'manual'}));
    const data=await reply.json().catch(()=>({}));
    const ready=reply.ok&&data.status==='ready'&&
      /^[a-f0-9]{64}$/i.test(data.archiveSHA256||'')&&
      Number.isInteger(data.exactProvisionsReady)&&data.exactProvisionsReady>=7&&
      Number.isInteger(data.requiredProvisionsVerified)&&data.requiredProvisionsVerified>=7;
    return json({ready,transport:'cloudflare_test_worker_service_binding',
      upstreamStatus:reply.status,legalStatus:data.status||'unknown',
      exactProvisionsReady:data.exactProvisionsReady??null,
      requiredProvisionsVerified:data.requiredProvisionsVerified??null,
      archiveVerified:ready,caseDataRead:false},ready?200:503);
   }catch{return json({ready:false,reason:'EG_SERVICE_BINDING_UNREACHABLE'},503)}
  }
  if(path==='/kt134/automatic-health'){
    if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
    const configured=!!nativeFetch&&!!env.KT134_EG_NATIVE?.fetch&&typeof env.KT134_EG_ACCESS_TOKEN==='string'&&
      env.KT134_EG_ACCESS_TOKEN.length>=32;
    return json({mode:'isolated_native_kt125_case_to_eg_draft',
      ready:configured,protectedRoute:'/kt134/automatic/draft',
      testScreen:'/kt134/final-test',
      nativeKt125Service:!!nativeFetch,egServerSecretConfigured:configured,
      stage1To5RealDossierVerified:false,
      expertFinalApprovalAutomatic:false,
      productionWorkerChanged:false},configured?200:503);
  }
  if(path==='/kt134/entry'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   return new Response(entry,{headers:{'content-type':'text/html; charset=utf-8',
    'cache-control':'no-store','x-content-type-options':'nosniff',
    'referrer-policy':'no-referrer','x-frame-options':'DENY',
    'content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}});
  }
  if(path==='/kt134/native-authorization-health'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   if(typeof env.KT125_IDENTITY_RPC?.getCaseContext!=='function')
     return json({ready:false,reason:'KT125_RPC_METHOD_NOT_AVAILABLE'},503);
   try{
    // Invalid throwaway cookie; native KT125 MUST refuse it. No user case
    // UUID, session, or document is sent to this operational probe.
    const rejected=await env.KT125_IDENTITY_RPC.getCaseContext({
      cookie:'',
      caseId:'11111111-1111-4111-8111-111111111111',
      action:'case.edit'
    });
    if(rejected!=null)return json({ready:false,reason:'KT125_RPC_REJECTED_INVALID_SESSION_INCORRECTLY'},503);
    return json({ready:true,source:'KT125_NATIVE_RPC',
      actorVerification:'native_case_edit',rejectsInvalidSession:true,
      realCaseDataRead:false,productionWorkerChanged:false});
   }catch(error){
    const kind=typeof error?.name==='string'&&/^[A-Za-z]{2,40}$/.test(error.name)?error.name:'Unknown';
    const hint=String(error?.message||'').replace(/[^A-Za-z0-9 .:()_\\/-]/g,'').slice(0,130);
    return json({ready:false,reason:'KT125_RPC_PROBE_UNAVAILABLE',
      errorKind:kind,errorHint:hint},503)
   }
  }
  if(path==='/kt134/available-cases'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   if(!nativeFetch)return json({error:'KT125_NATIVE_NOT_CONFIGURED'},503);
   try{
    const list=createKt134NativeCaseList({nativeFetch});
    const result=await list({request});
    return json(result);
   }catch(error){
    const code=error?.code||'KT125_CASE_LIST_FAILED';
    return json({error:code},code==='KT125_LOGIN_REQUIRED'?401:
      code==='KT126_CASE_LIST_UNAVAILABLE'?503:422);
   }
  }
  if(path==='/kt134/case-status'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   if(!nativeFetch)return json({error:'KT125_NATIVE_NOT_CONFIGURED'},503);
   try{
    const read=createKt134NativeCaseReader({nativeFetch});
    const result=await read({request,caseId:url.searchParams.get('caseId')});
    const payload=result.state;
    const record=payload.record||payload.registry||payload.case||{};
    const rev=record.revision??payload.revision??null;
    return json({caseId:result.caseId,revision:rev,
      authenticatedVia:'KT125_NATIVE_CASE_ACL',readOnly:true});
   }catch(err){
    const code=err?.code||'KT125_CASE_READ_FAILED';
    const status=code==='KT125_LOGIN_REQUIRED'?401:
     code==='KT125_CASE_ACCESS_DENIED'?403:
     code==='KT134_CASE_UUID_REQUIRED'?400:
     code==='KT126_CASE_STATE_UNAVAILABLE'?404:422;
    return json({error:code},status);
   }
  }
  if(path==='/kt134/kt125-bridge-check'){
   if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
   if(!nativeFetch)return json({bridge:'not_configured'},503);
   try{
    const check=new Request(nativeOrigin+'/auth/login',{
      method:'GET',headers:{'accept':'text/html'},redirect:'manual'});
    const response=await nativeFetch(check);
    const pass=response.status>=200&&response.status<400;
    try{await response.body?.cancel()}catch{}
    return json({bridge:pass?'native_kt125_service_reachable':'native_kt125_service_not_ready',
      upstreamStatus:response.status,authenticated:false,
      caseDataRead:false,caseDataWritten:false,realDossierProcessed:false,
      realAutomaticRoute:false,productionWorkerChanged:false,stagingOnly:true},pass?200:503);
   }catch{return json({bridge:'native_kt125_service_unreachable',
    authenticated:false,caseDataRead:false,realAutomaticRoute:false,
    productionWorkerChanged:false,stagingOnly:true},503)}
  }
  return existing.fetch(request,env,ctx);
 }
};

function decodeRaster(bytes,extension){
 if(extension==='bmp'){
  const image=bmp.decode(Buffer.from(bytes));
  for(let offset=0;offset<image.data.length;offset+=4){
   const blue=image.data[offset+1];
   image.data[offset]=image.data[offset+3];
   image.data[offset+1]=image.data[offset+2];
   image.data[offset+2]=blue;
   image.data[offset+3]=255;
  }
  return {pageCount:1,readPage:()=>encodePng({
   width:image.width,height:image.height,data:image.data,channels:4
  })};
 }
 const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
 const pages=tiff.decode(buffer).filter(page=>page.t256&&page.t257);
 return {pageCount:pages.length,readPage(index){
  const page=pages[index];
  tiff.decodeImage(buffer,page,pages);
  if(!page.data)throw new Error('Unreadable TIFF page');
  const png=encodePng({width:page.width,height:page.height,data:tiff.toRGBA8(page),channels:4});
  delete page.data;
  return png;
 }};
}
