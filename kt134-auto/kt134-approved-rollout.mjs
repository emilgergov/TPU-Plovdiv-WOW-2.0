import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const account='https://api.cloudflare.com/client/v4/accounts/90df5489417e4b53179a852c446aeed1/workers';
const token=process.env.CF_TOKEN?.trim();
const temp=process.env.RUNNER_TEMP;
const sha=process.env.APPROVED_SHA;
assert.ok(token&&temp&&sha);
const candidateDir=join(temp,'candidate');
const manifestPath=join(temp,'KT134-ROLLOUT.json');
const gateway='tpu-plovdiv-kt134-test';
const native='tpu-plovdiv-kt125-local-auth';
const facade='kt133-tpu-plovdiv-kt125-local-auth';
const author='tpu-plovdiv-ai-author-v27';
const eg='tpu-plovdiv-kt134-eg-test';
const order=[author,eg,native,gateway];
const mergeOrder=[author,eg,facade,gateway];
const classicGisScripts=[
 'vt03/kt80/KT83_WORKFLOW_CASE_V591.js',
 'vt03/kt80/KT82_STAGE3_CONSOLIDATED_V600.js'
];
const sha256=value=>createHash('sha256').update(value).digest('hex');
const json=async path=>JSON.parse(await readFile(path,'utf8'));

async function api(scope,worker,path,body){
 const response=await fetch(account+'/'+scope+'/'+worker+path,{
  method:body?'POST':'GET',signal:AbortSignal.timeout(90000),
  headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
  body:body?JSON.stringify(body):undefined
 });
 const payload=await response.json().catch(()=>({}));
 assert.ok(response.ok&&payload.success,worker+path+' HTTP '+response.status+' '+(payload.errors||[]).map(e=>e.code).join(','));
 return payload.result;
}
async function allocation(worker){
 const {deployments}=await api('scripts',worker,'/deployments');
 return deployments[0].versions.map(({version_id,percentage})=>({version_id,percentage}));
}
const shape=rows=>[...rows].sort((a,b)=>a.version_id.localeCompare(b.version_id));
async function expectAllocation(worker,expected){
 assert.deepEqual(shape(await allocation(worker)),shape(expected),worker+' allocation changed');
}
const version=(worker,id)=>api('workers',worker,'/versions/'+id+'?include=modules');
const bindingShape=list=>list.map(({name,type,service,entrypoint,id,bucket_name,namespace_id})=>
 JSON.stringify({name,type,service,entrypoint,id,bucket_name,namespace_id})).sort();
const moduleShape=modules=>modules.map(({name,content_base64})=>
 name+':'+sha256(Buffer.from(content_base64,'base64'))).sort();

async function bundle(directory){
 const root=join(candidateDir,directory);
 const entries=await readdir(root,{recursive:true});
 const types={js:'application/javascript+module',mjs:'application/javascript+module',
  html:'text/plain',docx:'application/octet-stream',wasm:'application/wasm'};
 const modules=[];
 for(const name of entries.sort()){
  const content_type=types[name.split('.').at(-1)];
  if(content_type)modules.push({name,content_type,content_base64:(await readFile(join(root,name))).toString('base64')});
  else if(name.includes('.')&&!/\.(map|md)$/.test(name))assert.fail('Unclassified bundle file '+name);
 }
 const entry=modules.filter(module=>!module.name.includes('/')&&/\.m?js$/.test(module.name));
 assert.equal(entry.length,1,directory+' entry module');
 // Wrangler imports are relative to its emitted main module, so keep emitted names.
 return {main_module:entry[0].name,modules};
}

async function upload(worker,base,code){
 const payload={...code,bindings:base.bindings.map(({name})=>({name,type:'inherit',version_id:base.id})),
  compatibility_date:base.compatibility_date,compatibility_flags:base.compatibility_flags||[]};
 if(base.limits)payload.limits=base.limits;
 const next=await api('workers',worker,'/versions',payload);
 const verified=await version(worker,next.id);
 assert.equal(verified.main_module,code.main_module);
 assert.deepEqual(moduleShape(verified.modules),moduleShape(code.modules),worker+' uploaded module integrity');
 assert.deepEqual(bindingShape(verified.bindings),bindingShape(base.bindings),worker+' binding integrity');
 assert.equal(verified.compatibility_date,base.compatibility_date);
 assert.deepEqual([...(verified.compatibility_flags||[])].sort(),[...(base.compatibility_flags||[])].sort());
 console.log('Verified staged version',worker,next.id);
 return next.id;
}

const routes={
 [author]:['/health'],[eg]:['/health','/legal-archive-health'],
 [native]:['/auth/login'],[facade]:['/auth/login','/__kt133_approved_visuals.css',
  '/module/vt03/kt80/integration/kt134-classic-evidence-waves.mjs',...classicGisScripts.map(path=>'/module/'+path)],[gateway]:['/auth/login','/kt134/dashboard?preview=cinematic','/kt134/final-test?embedded=1&preview=cinematic',
  '/kt134/automatic-health','/kt134/native-authorization-health','/kt134/profile?preview=cinematic',
  '/__kt133_institutional_word.mjs']
};
async function smoke(worker){
 const out={};
 for(const path of routes[worker]){
  const response=await fetch('https://'+worker+'.emilgergov.workers.dev'+path,{
   redirect:'manual',signal:AbortSignal.timeout(18000)
  });
  assert.ok(response.status<500,worker+path+' HTTP '+response.status);
  if(path==='/auth/login')assert.match(await response.text(),/<form\b/i,worker+' login');
  else await response.body?.cancel();
  out[path]=response.status;
 }
 return out;
}

async function stage(){
 const baseline=await json(join(temp,'baseline','KT134_RELEASE_BASELINE.json'));
 assert.equal(baseline.commit,sha);
 assert.deepEqual(baseline.releaseOrder,order);
 assert.deepEqual(baseline.bindingMismatches,[]);
 assert.deepEqual(baseline.changedGatewayStyles,[]);
 assert.deepEqual(baseline.missingGatewayHtml,[]);
 assert.deepEqual(baseline.gatewayMainMismatches??[],[]);
 assert.ok(Object.values(baseline.wordAndReaderChecks).every(value=>value===true));
 const patch=await import(pathToFileURL(join(process.cwd(),'approved/kt134-auto/kt125-state-chunks.mjs')));
 const facadeAllocation=baseline.liveInventory[facade].map(({id})=>({version_id:id,percentage:100}));
 await expectAllocation(facade,facadeAllocation);
 const records=[];
 const codes={};
 for(const [worker,directory] of [[author,'classic-author'],[eg,'eg'],[gateway,'bridge']])
  codes[worker]=await bundle(directory);
 for(const worker of order){
  const before=baseline.stable[worker];
  await expectAllocation(worker,before);
  const primary=before.filter(item=>item.percentage>0);
  assert.equal(primary.length,1);
  assert.equal(primary[0].percentage,100);
  const base=await version(worker,primary[0].version_id);
  const record={worker,before,smoke:await smoke(worker)};
  if(worker===native){
   assert.equal(base.id,baseline.kt125.baseVersion);
   assert.equal(base.modules.length,1);
   const main=base.modules[0];
   const source=Buffer.from(main.content_base64,'base64').toString('utf8');
   const recovery=patch.patchKt125StateRecovery(source);
   const candidate=patch.patchKt125ClassicStateClient(patch.patchKt125StateTransfer(patch.patchKt125StateStorage(source)));
   assert.equal(sha256(recovery),baseline.kt125.recoveryCandidateSha256);
   assert.equal(sha256(candidate),baseline.kt125.storageCandidateSha256);
   const moduleFor=text=>({main_module:base.main_module,modules:[{name:main.name,content_type:main.content_type,
    content_base64:Buffer.from(text).toString('base64')}]});
   record.recovery=await upload(worker,base,moduleFor(recovery));
   codes[worker]=moduleFor(candidate);
  }
  record.next=await upload(worker,base,codes[worker]);
  records.push(record);
 }
 await writeFile(manifestPath,JSON.stringify({sha,facadeAllocation,records},null,2)+'\n');
}

async function stageReadHotfix(){
 const prior=await json(join(temp,'previous','KT134-ROLLOUT.json'));
 const mergeHotfix=process.argv[2]==='stage-merge-hotfix';
 const resumeHotfix=mergeHotfix||process.argv[2]==='stage-resume-hotfix';
 assert.equal(prior.sha,mergeHotfix?'7a4ad3c73c5569cf8ea51c749306c5a2a369d91c':resumeHotfix?'bcafae038886724c781dc101fa2f53230eb2d45f':'beaaffa79edc0d58d6511418a9cac7738ab3c3b3');
 assert.deepEqual(prior.records.map(entry=>entry.worker),resumeHotfix?[gateway]:order);
 const active=Object.fromEntries([
  ...(prior.peers??[]).map(peer=>[peer.worker,peer.allocation]),
  ...prior.records.map(entry=>[entry.worker,allocationFor(entry,entry.next)])
 ]);
 await expectAllocation(facade,prior.facadeAllocation);
 for(const worker of order)await expectAllocation(worker,active[worker]);
 const previous=prior.records.find(entry=>entry.worker===gateway);
 const base=await version(gateway,previous.next);
 const code=await bundle('bridge');
 const isDemoWord=module=>/^[a-f0-9]+-KT134_TEST_PROEKT_OTGOVOR_VAZRAZHENIE\.docx$/.test(module.name);
 const previousWord=base.modules.filter(isDemoWord);
 const generatedWord=code.modules.filter(isDemoWord);
 assert.equal(previousWord.length,1);
 assert.equal(generatedWord.length,1);
 const main=code.modules.find(module=>module.name===code.main_module);
 const newSource=Buffer.from(main.content_base64,'base64').toString();
 assert.ok(newSource.includes('X-KT126-Read-Count')&&newSource.includes('KT126 classic original read rejected'));
 // CI regenerates the demo archive. Keep the deployed Word bytes and update
 // only the matching emitted import to point to that same deployed module.
 if(generatedWord[0].name!==previousWord[0].name){
  const importName='./'+generatedWord[0].name;
  assert.equal(newSource.split(importName).length,2,'Expected one generated Word module import');
  main.content_base64=Buffer.from(newSource.replace(importName,'./'+previousWord[0].name)).toString('base64');
 }
 code.modules=code.modules.map(module=>isDemoWord(module)?previousWord[0]:module);
 const changedScreen=module=>resumeHotfix&&!mergeHotfix&&/^[a-f0-9]+-KT134_(CINEMATIC_AUTOMATIC_PREVIEW|PROTECTED_INTEGRATION_UI)\.html$/.test(module.name);
 if(resumeHotfix){
  assert.ok(base.bindings.some(binding=>binding.name==='BUCKET'&&binding.type==='r2_bucket'));
  assert.ok(newSource.includes('review_continues')&&newSource.includes('kt134/original-review/v1/'));
 }
 if(!mergeHotfix&&resumeHotfix){
  const scripts=/<script type="module">[\s\S]*?<\/script>/g;
  const screens=code.modules.filter(changedScreen);
  assert.equal(screens.length,2);
  for(const screen of screens){
   const suffix=module=>module.name.replace(/^[a-f0-9]+-/,'');
   const old=base.modules.find(item=>suffix(item)===suffix(screen));
   assert.ok(old);
   const html=Buffer.from(screen.content_base64,'base64').toString('utf8');
   const previousHtml=Buffer.from(old.content_base64,'base64').toString('utf8');
   assert.equal((html.match(scripts)||[]).length,1);
   assert.equal((previousHtml.match(scripts)||[]).length,1);
   assert.equal(html.replace(scripts,''),previousHtml.replace(scripts,''),suffix(screen)+' markup and styles must match');
   assert.ok(html.includes('review_continues')&&html.includes('original-progress'));
  }
 }
 const assetShape=({modules,main_module})=>moduleShape(modules.filter(item=>item.name!==main_module&&!changedScreen(item)));
 assert.deepEqual(assetShape(code),assetShape(base),'Gateway non-code assets must remain identical');
 const records=[];
 if(mergeHotfix){
  for(const [worker,directory] of [[author,'classic-author'],[eg,'eg']]){
   const before=active[worker];
   const upstream=await version(worker,before.find(row=>row.percentage===100).version_id);
   const modules=await bundle(directory);
   assert.deepEqual(assetShape(modules),assetShape(upstream),worker+' assets must remain identical');
   const probes=await smoke(worker);
   records.push({worker,before,next:await upload(worker,upstream,modules),smoke:probes});
  }
  const classicBefore=prior.facadeAllocation;
  const classicBase=await version(facade,classicBefore.find(row=>row.percentage===100).version_id);
  const classicEntry=classicBase.modules.find(item=>item.name===classicBase.main_module);
  const original=Buffer.from(classicEntry.content_base64,'base64').toString('utf8');
  const anchor='const response=await __kt133Core.fetch(request,env,ctx);';
  assert.equal(original.split(anchor).length,2,'Classic facade response anchor');
  const updated=await readFile('approved/vt03/kt80/integration/kt134-classic-evidence-waves.mjs','utf8');
  assert.ok(updated.includes('sealed.push(previous)')&&!updated.includes('bytes(receipt.findings)>4096'));
  const route=routes[facade][2];
  const hook=`
  if(request.method==='GET' && response.ok && new URL(request.url).pathname===${JSON.stringify(route)} &&
      /javascript|ecmascript/.test(response.headers.get('content-type')||'')){
   await response.body?.cancel().catch(()=>{});
   const headers=new Headers(response.headers);
   headers.delete('content-length');headers.delete('content-encoding');headers.delete('etag');
   headers.set('cache-control','no-store, private');
   return new Response(${JSON.stringify(updated)},{status:response.status,headers});
  }
  `;
  const replacement=original.replace(anchor,()=>anchor+hook);
  const classicCode={main_module:classicBase.main_module,modules:classicBase.modules.map(item=>
   item===classicEntry?{...item,content_base64:Buffer.from(replacement).toString('base64')}:item)};
  const probes=await smoke(facade);
  records.push({worker:facade,before:classicBefore,next:await upload(facade,classicBase,classicCode),smoke:probes});
 }
 const smokeResult=await smoke(gateway);
 const next=await upload(gateway,base,code);
 records.push({worker:gateway,before:active[gateway],next,smoke:smokeResult});
 const peers=order.filter(worker=>!records.some(entry=>entry.worker===worker))
  .map(worker=>({worker,allocation:active[worker]}));
 await writeFile(manifestPath,JSON.stringify({sha,facadeAllocation:prior.facadeAllocation,peers,mergeHotfix,
  records},null,2)+'\n');
}

async function readActiveClassicVersion(before){
 const id=before.find(row=>row.percentage===100).version_id;
 try{return await version(facade,id);}
 catch(error){
  if(!error.message.includes('HTTP 404 10071'))throw error;
 }
 // The beta version API can omit an active version still readable through
 // the Scripts API. Fetch its code only while the recorded allocation holds.
 await expectAllocation(facade,before);
 const settings=await api('scripts',facade,'/settings');
 const response=await fetch(account+'/scripts/'+facade,{
  headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(60000)
 });
 assert.ok(response.ok,'Active classic source HTTP '+response.status);
 const type=response.headers.get('content-type')||'';
 let modules;
 if(type.startsWith('multipart/')){
  const body=await new Response(await response.arrayBuffer(),{
   headers:{'Content-Type':type.replace(/^multipart\/[^;]+/,'multipart/form-data')}
  }).formData();
  modules=[];
  for(const [name,value] of body){
   if(name==='metadata')continue;
   assert.ok(typeof value!=='string','Expected a binary module part from the Scripts API');
   modules.push({name,content_type:value.type,content_base64:Buffer.from(await value.arrayBuffer()).toString('base64')});
  }
 }else{
  assert.doesNotMatch(type,/json|html/i);
  modules=[{name:'gateway.mjs',content_type:'application/javascript+module',
   content_base64:Buffer.from(await response.arrayBuffer()).toString('base64')}];
 }
 assert.equal(modules.length,1,'Expected the deployed single-module classic facade');
 await expectAllocation(facade,before);
 return {id,main_module:modules[0].name,modules,bindings:settings.bindings,
  compatibility_date:settings.compatibility_date,compatibility_flags:settings.compatibility_flags,limits:settings.limits};
}

async function stageClassicGis(){
 const prior=await json(join(temp,'previous','KT134-ROLLOUT.json'));
 assert.equal(prior.sha,'a0ce7dc6f95618d9fd98e0337346a4f8e829f66b');
 assert.deepEqual(prior.records.map(entry=>entry.worker),mergeOrder);
 const active=Object.fromEntries([
  ...prior.peers.map(peer=>[peer.worker,peer.allocation]),
  ...prior.records.map(entry=>[entry.worker,allocationFor(entry,entry.next)])
 ]);
 for(const [worker,expected] of Object.entries(active))await expectAllocation(worker,expected);
 const before=active[facade];
 const base=await readActiveClassicVersion(before);
 const main=base.modules.find(item=>item.name===base.main_module);
 const original=Buffer.from(main.content_base64,'base64').toString('utf8');
 const anchor='const response=await __kt133Core.fetch(request,env,ctx);';
 assert.equal(original.split(anchor).length,2,'Classic facade response anchor');
 assert.ok(original.includes('sealed.push(previous)'),'Existing classic merge hook must stay active');
 const assets=Object.fromEntries(await Promise.all(classicGisScripts.map(async path=>{
  const source=await readFile(join('approved',path),'utf8');
  assert.ok(source.includes('KT80HandoffConfirmedParcels'),path+' missing tested handoff');
  return ['/module/'+path,source];
 })));
 const patch=`
  if(request.method==='GET'&&response.ok&&
     /javascript|ecmascript/.test(response.headers.get('content-type')||'')){
   const asset=${JSON.stringify(assets)}[new URL(request.url).pathname];
   if(asset!==undefined){
    await response.body?.cancel().catch(()=>{});
    const headers=new Headers(response.headers);
    for(const name of ['content-length','content-encoding','etag','last-modified'])headers.delete(name);
    headers.set('cache-control','no-store, private');
    return new Response(asset,{status:response.status,headers});
   }
  }
  `;
 const source=original.replace(anchor,()=>anchor+patch);
 const code={main_module:base.main_module,modules:base.modules.map(item=>
  item===main?{...item,content_base64:Buffer.from(source).toString('base64')}:item)};
 const probes=await smoke(facade);
 const next=await upload(facade,base,code);
 const peers=order.map(worker=>({worker,allocation:active[worker]}));
 await writeFile(manifestPath,JSON.stringify({sha,facadeAllocation:before,peers,classicGis:true,
  records:[{worker:facade,before,next,smoke:probes}]},null,2)+'\n');
}

async function stageClassicOrientation(){
 const repair=process.argv[2]==='stage-classic-revision-repair';
 const prior=await json(join(temp,'previous','KT134-ROLLOUT.json'));
 assert.equal(prior.sha,repair?'6d818ebb770a1d2a9dcea0bbb3cef8bad2427981':'fca84ee6ca22b6db1d8708dd0776c9ed42e88efb');
 assert.deepEqual(prior.records.map(entry=>entry.worker),repair?[author,facade]:[facade]);
 const active=Object.fromEntries([
  ...prior.peers.map(peer=>[peer.worker,peer.allocation]),
  ...prior.records.map(entry=>[entry.worker,allocationFor(entry,entry.next)])
 ]);
 for(const [worker,expected] of Object.entries(active))await expectAllocation(worker,expected);
 const authorBefore=active[author];
 const authorBase=await version(author,authorBefore.find(row=>row.percentage===100).version_id);
 const authorCode=await bundle('classic-author');
 const assetsOf=({modules,main_module})=>moduleShape(modules.filter(item=>item.name!==main_module));
 assert.deepEqual(assetsOf(authorCode),assetsOf(authorBase),'Classic author non-code assets must remain identical');
 const authorMain=authorCode.modules.find(item=>item.name===authorCode.main_module);
 assert.ok(Buffer.from(authorMain.content_base64,'base64').toString('utf8').includes('kt134_spatial_orientation'));
 const authorSmoke=await smoke(author);
 const authorNext=await upload(author,authorBase,authorCode);

 const before=active[facade];
 const base=await readActiveClassicVersion(before);
 const main=base.modules.find(item=>item.name===base.main_module);
 const original=Buffer.from(main.content_base64,'base64').toString('utf8');
 const anchor='const response=await __kt133Core.fetch(request,env,ctx);';
 if(!repair)assert.equal(original.split(anchor).length,2,'Classic facade response anchor');
 assert.ok(original.includes('sealed.push(previous)'),'Existing classic merge hook must stay active');
 const paths=[...classicGisScripts,'vt03/kt80/KT82_NORMATIVE_GATE_V585.js'];
 const entry='/module/vt03/kt80/KT83_VT02_P1_P6_VISUAL_TEST.html';
 const assets=Object.fromEntries(await Promise.all(paths.map(async path=>{
  const source=await readFile(join('approved',path),'utf8');
  assert.ok(source.includes('KT80HandoffConfirmedParcels'),path+' missing tested handoff');
  return ['/module/'+path,source];
 })));
 const query='kt134-gis='+sha.slice(0,12);
 const patch=`
  const kt134ContextURL=new URL(request.url);
  const kt134ClientAssets=${JSON.stringify(assets)};
  const kt134ClassicEntry=${JSON.stringify(entry)};
  const kt134Revised=request.method==='GET'&&(Object.hasOwn(kt134ClientAssets,kt134ContextURL.pathname)||
    kt134ContextURL.pathname===kt134ClassicEntry);
  const kt134Headers=new Headers(request.headers);
  if(kt134Revised){
   for(const name of ['if-none-match','if-modified-since','range','if-range'])kt134Headers.delete(name);
  }
  const response=await __kt133Core.fetch(kt134Revised?new Request(request,{headers:kt134Headers}):request,env,ctx);
  if(kt134Revised&&response.ok){
   const headers=new Headers(response.headers);
   for(const name of ['content-length','content-encoding','etag','last-modified'])headers.delete(name);
   headers.set('cache-control','no-store, private');
   if(Object.hasOwn(kt134ClientAssets,kt134ContextURL.pathname)&&
     /(javascript|ecmascript|plain)/.test(response.headers.get('content-type')||'')){
    await response.body?.cancel().catch(()=>{});
    headers.set('Content-Type','application/javascript; charset=utf-8');
    return new Response(kt134ClientAssets[kt134ContextURL.pathname],{status:response.status,headers});
   }
   if(kt134ContextURL.pathname===kt134ClassicEntry&&headers.get('Content-Type')?.includes('text/html')){
    const responseWithFreshAssets=new Response(response.body,{status:response.status,headers});
    return new HTMLRewriter().on('script[src]',{element(el){
     const path=new URL(el.getAttribute('src'),kt134ContextURL).pathname;
     const assetPath=path.startsWith('/TPU-Plovdiv-WOW-2.0/')?path.replace('/TPU-Plovdiv-WOW-2.0/','/module/'):path;
     if(Object.hasOwn(kt134ClientAssets,assetPath))el.setAttribute('src',assetPath+'?${query}');
    }}).transform(responseWithFreshAssets);
   }
  }
  `;
 let source;
 if(repair){
  const first=original.indexOf('  const kt134ContextURL=new URL(request.url);');
  const end=original.indexOf("  if(request.method==='GET'&&response.ok&&",first+1);
  assert.ok(first>=0&&end>first&&original.slice(first,end).includes('return new HTMLRewriter()'),
   'Current versioned classic orientation hook not found');
  source=original.slice(0,first)+patch+original.slice(end);
 }else source=original.replace(anchor,()=>patch);
 const code={main_module:base.main_module,modules:base.modules.map(item=>
  item===main?{...item,content_base64:Buffer.from(source).toString('base64')}:item)};
 const probes=await smoke(facade);
 const next=await upload(facade,base,code);
 const peers=[eg,native,gateway].map(worker=>({worker,allocation:active[worker]}));
 const records=[{worker:author,before:authorBefore,next:authorNext,smoke:authorSmoke},
  {worker:facade,before,next,smoke:probes}];
 await writeFile(manifestPath,JSON.stringify({sha,facadeAllocation:before,peers,classicOrientation:true,records},null,2)+'\n');
}

function allocationFor(record,id){
 return [{version_id:id,percentage:100},...record.before.filter(row=>row.percentage===0)];
}
const equalAllocation=(left,right)=>JSON.stringify(shape(left))===JSON.stringify(shape(right));
async function deploy(worker,versions,previous){
 await api('scripts',worker,'/deployments',{strategy:'percentage',versions});
 for(let attempt=0;;attempt++){
  const current=await allocation(worker);
  if(equalAllocation(current,versions))return;
  assert.ok(attempt<11&&equalAllocation(current,previous),worker+' allocation did not converge');
  await new Promise(resolve=>setTimeout(resolve,1500));
 }
}
async function activate(resume=false){
 const manifest=await json(manifestPath);
 assert.equal(manifest.sha,sha);
 assert.deepEqual(manifest.records.map(r=>r.worker),manifest.classicOrientation?[author,facade]:manifest.classicGis?[facade]:manifest.mergeHotfix?mergeOrder:manifest.peers?[gateway]:order);
 for(const peer of manifest.peers??[])await expectAllocation(peer.worker,peer.allocation);
 if(!resume||!manifest.records.some(entry=>entry.worker===facade))
  await expectAllocation(facade,manifest.facadeAllocation);
 const attempted=[];
 try{
  for(const entry of manifest.records){
   const target=allocationFor(entry,entry.next);
   const current=await allocation(entry.worker);
   const atTarget=resume&&equalAllocation(current,target);
   if(!atTarget)assert.deepEqual(shape(current),shape(entry.before),entry.worker+' allocation changed before activation');
   attempted.push(entry);
   if(!atTarget)await deploy(entry.worker,target,entry.before);
   assert.deepEqual(await smoke(entry.worker),entry.smoke,entry.worker+' public route regression');
   console.log('Active and smoke-tested',entry.worker,entry.next);
  }
  if(!manifest.records.some(entry=>entry.worker===facade))await expectAllocation(facade,manifest.facadeAllocation);
  for(const peer of manifest.peers??[])await expectAllocation(peer.worker,peer.allocation);
  for(const entry of manifest.records){
   await expectAllocation(entry.worker,allocationFor(entry,entry.next));
   assert.deepEqual(await smoke(entry.worker),entry.smoke,entry.worker+' composed rollout regression');
  }
 }catch(error){
  console.error(error.message);
  for(const entry of attempted.reverse()){
   try{
    const current=shape(await allocation(entry.worker));
    if(JSON.stringify(current)===JSON.stringify(shape(entry.before)))continue;
    assert.deepEqual(current,shape(allocationFor(entry,entry.next)),entry.worker+' concurrent traffic change');
    const target=entry.recovery?allocationFor(entry,entry.recovery):entry.before;
    await deploy(entry.worker,target,allocationFor(entry,entry.next));
    console.log('Restored',entry.worker,target.map(v=>v.version_id).join(','));
   }catch(rollbackError){console.error('ROLLBACK ACTION REQUIRED',entry.worker,rollbackError.message);}
  }
  throw error;
 }
}

try {
 if(process.argv[2]==='stage')await stage();
 else if(['stage-read-hotfix','stage-resume-hotfix','stage-merge-hotfix'].includes(process.argv[2]))await stageReadHotfix();
 else if(process.argv[2]==='stage-classic-gis')await stageClassicGis();
 else if(['stage-classic-orientation','stage-classic-revision-repair'].includes(process.argv[2]))await stageClassicOrientation();
 else if(['activate','resume-activation'].includes(process.argv[2]))await activate(process.argv[2]==='resume-activation');
 else assert.fail('Expected stage or activate');
}catch(error){
 const detail=String(error.message).slice(0,2500).replaceAll('%','%25').replaceAll('\r','%0D').replaceAll('\n','%0A');
 console.log('::error::'+detail);
 throw error;
}
