/**
 * KT134 native original-file transport. Every byte is sent to the SAME
 * KT126 registry as manual E1; nothing is stored in isolated KT134.
 * Routes remain internal until the full E1 intake bridge is verified.
 */
const NATIVE='https://tpu-plovdiv-kt125-local-auth.emilgergov.workers.dev';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const problem=code=>{const e=new Error(code);e.code=code;throw e};
function destination(p){
 const start=/^\/kt134\/new-case\/original\/([0-9a-f-]{36})\/start$/i.exec(p);
 const part=/^\/kt134\/new-case\/original\/([0-9a-f-]{36})\/part\/([0-9]{1,5})$/i.exec(p);
 const finish=/^\/kt134\/new-case\/original\/([0-9a-f-]{36})\/finish$/i.exec(p);
 const id=start?.[1]||part?.[1]||finish?.[1];
 if(!id||!UUID.test(id))problem('KT134_INVALID_ORIGINAL_ROUTE');
 if(part&&Number(part[2])>4999)
  problem('KT134_PART_INDEX_INVALID');
 const step=start?'start':part?'part':'finish';
 const pathname='/kt126/registry/'+id+'/source/'+
  (step==='start'?'start':step==='finish'?'finish':'part/'+Number(part[2]));
 return {caseId:id,step,pathname};
}
export function createKt134NativeOriginalTransport({nativeFetch}={}){
 if(typeof nativeFetch!=='function')problem('KT125_NATIVE_SERVICE_REQUIRED');
 return async function transfer(request){
  if(!(request instanceof Request)||request.method!=='POST')problem('KT134_POST_REQUIRED');
  const url=new URL(request.url);
  if(request.headers.get('origin')!==url.origin||
     request.headers.get('sec-fetch-site')==='cross-site')
   problem('KT134_ORIGIN_REJECTED');
  const cookie=request.headers.get('cookie')||'';
  if(!cookie||cookie.length>8000)problem('KT125_LOGIN_REQUIRED');
  const {pathname,step}=destination(url.pathname);
  const size=Number(request.headers.get('content-length')||0);
  if(!Number.isFinite(size)||size<0||size>4_400_000)
   problem('KT134_ORIGINAL_PART_TOO_LARGE');
  const type=request.headers.get('content-type')||'';
  if((step==='start'||step==='finish')&&!type.startsWith('application/json'))
   problem('KT134_ORIGINAL_METADATA_JSON_REQUIRED');
  if(step==='part'&&!type.startsWith('application/octet-stream'))
   problem('KT134_ORIGINAL_PART_BINARY_REQUIRED');
  const body=await request.arrayBuffer();
  if(body&&body.byteLength>4_400_000)problem('KT134_ORIGINAL_PART_TOO_LARGE');
  if(step==='start'){
   let metadata;
   try{metadata=JSON.parse(new TextDecoder().decode(body))}
   catch{problem('KT134_ORIGINAL_METADATA_INVALID')}
   if(!metadata||Object.keys(metadata).sort().join(',')!=='filename,sha256,size'||
      typeof metadata.filename!=='string'||metadata.filename.length<1||
      metadata.filename.length>255||!Number.isSafeInteger(metadata.size)||
      metadata.size<1||metadata.size>40_000_000||
      !/^[a-f0-9]{64}$/i.test(metadata.sha256))
    problem('KT134_ORIGINAL_METADATA_INVALID');
  }
  let upstream;
  try{upstream=await nativeFetch(new Request(NATIVE+pathname,{
   method:'POST',redirect:'manual',headers:{
    Accept:'application/json',Cookie:cookie,Origin:NATIVE,Referer:NATIVE+'/',
    ...(step==='start'||step==='finish'?{'Content-Type':'application/json'}:
       step==='part'?{'Content-Type':'application/octet-stream'}:{})
   },body
  }))}
  catch{problem('KT125_NATIVE_UNREACHABLE')}
  if([301,302,303,307,308,401].includes(upstream.status))
   problem('KT125_LOGIN_REQUIRED');
  if(upstream.status===403)problem('KT125_CASE_ACCESS_DENIED');
  if(!upstream.ok)problem('KT126_ORIGINAL_UPLOAD_FAILED');
  const raw=await upstream.text();
  if(raw.length>12000)problem('KT126_ORIGINAL_RECEIPT_TOO_LARGE');
  let receipt;
  try{receipt=JSON.parse(raw)}catch{problem('KT126_ORIGINAL_RECEIPT_INVALID')}
  if(!receipt||typeof receipt!=='object'||Array.isArray(receipt))
   problem('KT126_ORIGINAL_RECEIPT_INVALID');
  return {caseId:destination(url.pathname).caseId,stage:step,receipt,
   source:'KT126_NATIVE_ORIGINAL_STORE',storedInKT134:false};
 };
}

// The same read-only retry policy applies to original files on both paths.
export async function fetchKt126OriginalWithRetry(fetchRequest,makeRequest){
 for(let attempt=0;;attempt++){
  const response=await fetchRequest(makeRequest());
  if(![502,503,504].includes(response.status)||attempt===2)return response;
  await response.body?.cancel().catch(()=>{});
  await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));
 }
}

export function createKt134NativeOriginalReader({nativeFetch}={}){
 if(typeof nativeFetch!=='function')problem('KT125_NATIVE_SERVICE_REQUIRED');
 return async function readOriginals({request,caseId}={}){
  if(!(request instanceof Request)||!UUID.test(caseId||''))problem('KT134_INVALID_ORIGINAL_ROUTE');
  const cookie=request.headers.get('cookie')||'';
  if(!cookie||cookie.length>8000)problem('KT125_LOGIN_REQUIRED');
  const root=NATIVE+'/kt126/registry/'+caseId;
  async function get(path,accept,count){
   const response=await fetchKt126OriginalWithRetry(nativeFetch,()=>new Request(root+path,{
    method:'GET',redirect:'manual',headers:{Accept:accept,Cookie:cookie,
     ...(count===undefined?{}:{'X-KT126-Read-Count':String(count)})}
   }));
   if([401,403].includes(response.status)||response.status>=300&&response.status<400)
    problem('KT125_CASE_ACCESS_DENIED');
   if(!response.ok){
    console.warn('KT126 original read rejected',{
     resource:accept==='application/json'?'attachments':'part',
     status:response.status,requestedParts:count??1
    });
    problem('KT126_ORIGINAL_READ_FAILED');
   }
   if(response.headers.get('content-type')?.split(';')[0].trim()!==accept)
    problem('KT126_ORIGINAL_RESPONSE_TYPE');
   return response;
  }
  const listing=await (await get('/attachments','application/json')).json();
  if(!Array.isArray(listing.items)||!listing.items.length)problem('KT126_ORIGINAL_LIST_UNAVAILABLE');
  const seen=new Set();
  const sources=[];
  for(const entry of listing.items){
   const {source_id:id,filename,size,sha256,parts,complete}=entry||{};
   if(id!=='original'&&!UUID.test(id||'')||seen.has(id)||typeof filename!=='string'||
      !filename.trim()||!Number.isSafeInteger(size)||size<=0||
      !Number.isSafeInteger(parts)||parts<1||parts>size||
      !/^[a-f0-9]{64}$/.test(sha256||''))problem('KT126_ORIGINAL_METADATA_INVALID');
   seen.add(id);
   const isComplete=complete===1||complete===true;
   sources.push({id,filename,size,sha256,complete:isComplete,async read(){
    if(!isComplete)problem('KT126_ORIGINAL_INCOMPLETE');
    const data=new Uint8Array(size);
    const base=id==='original'?'/source':'/source/'+id;
    let offset=0;
    let ranges=true;
    for(let i=0;i<parts;){
     let count=ranges?Math.min(16,parts-i):1;
     const path=base+'/part/'+i;
     let response=await get(path,'application/octet-stream',ranges?count:undefined);
     if(ranges){
      const confirmed=response.headers.get('X-KT126-Part-Count');
      if(i===0&&confirmed===null){
       // A legacy KT125 can ignore the count query and return one part.
       // Re-read explicitly as single parts, with the same session and digest.
       await response.body?.cancel().catch(()=>{});
       ranges=false;
       count=1;
       response=await get(path,'application/octet-stream');
      }else if(confirmed!==String(count)){
       await response.body?.cancel().catch(()=>{});
       problem('KT126_ORIGINAL_PART_RANGE_UNCONFIRMED');
      }
     }
     const reader=response.body?.getReader();
     if(!reader)problem('KT126_ORIGINAL_SIZE_MISMATCH');
     const start=offset;
     const end=Math.min(size,start+count*256*1024);
     try{
      for(;;){
       const {done,value}=await reader.read();
       if(done)break;
       if(value.byteLength>end-offset)problem('KT126_ORIGINAL_SIZE_MISMATCH');
       data.set(value,offset);
       offset+=value.byteLength;
      }
     }finally{
      await reader.cancel().catch(()=>{});
      reader.releaseLock();
     }
     if(offset===start)problem('KT126_ORIGINAL_SIZE_MISMATCH');
     i+=count;
    }
    const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))]
     .map(byte=>byte.toString(16).padStart(2,'0')).join('');
    if(offset!==size||sha256!==digest)problem('KT126_ORIGINAL_CHECKSUM_MISMATCH');
    return data;
   }});
  }
  return sources;
 };
}

/** Expand one original at a time, keeping archive entry provenance. */
export async function* readKt134OriginalDocuments(sources,{includeEntry=()=>true}={}){
 for(const source of sources){
  const bytes=await source.read();
  if(!/\.zip$/i.test(source.filename)){
   yield {sourceId:source.id,filename:source.filename,bytes};
   continue;
  }
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16=i=>view.getUint16(i,true);
  const u32=i=>view.getUint32(i,true);
  let end=bytes.length-22;
  const minEnd=Math.max(0,end-65535);
  while(end>=minEnd&&(u32(end)!==0x06054b50||end+22+u16(end+20)!==bytes.length))end--;
  if(end<minEnd||u16(end+4)||u16(end+6)||u16(end+8)!==u16(end+10))
   problem('KT126_ORIGINAL_ZIP_INVALID');
  const count=u16(end+10);
  let cursor=u32(end+16);
  if(cursor+u32(end+12)!==end)problem('KT126_ORIGINAL_ZIP_INVALID');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  for(let index=0;index<count;index++){
   if(cursor+46>end||u32(cursor)!==0x02014b50)problem('KT126_ORIGINAL_ZIP_INVALID');
   const flags=u16(cursor+8),method=u16(cursor+10),packed=u32(cursor+20),size=u32(cursor+24);
   const nameEnd=cursor+46+u16(cursor+28);
   const next=nameEnd+u16(cursor+30)+u16(cursor+32);
   const local=u32(cursor+42);
   if(next>end||local+30>cursor||u32(local)!==0x04034b50)problem('KT126_ORIGINAL_ZIP_INVALID');
   const filename=decoder.decode(bytes.subarray(cursor+46,nameEnd)).replace(/\\/g,'/');
   const start=local+30+u16(local+26)+u16(local+28);
   if(start+packed>cursor||!filename||filename.startsWith('/')||
      filename.split('/').some(part=>part==='..'||part==='.')||filename.includes('\0'))
    problem('KT126_ORIGINAL_ZIP_INVALID');
   cursor=next;
   if(filename.endsWith('/')||!includeEntry(filename))continue;
   if(flags&1||![0,8].includes(method))problem('KT126_ORIGINAL_ZIP_UNSUPPORTED');
   const compressed=bytes.subarray(start,start+packed);
   if(method===0){
    if(packed!==size)problem('KT126_ORIGINAL_SIZE_MISMATCH');
    yield {sourceId:source.id,archive:source.filename,entryIndex:index,filename,bytes:compressed};
    continue;
   }
   const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
   const reader=stream.getReader();
   const chunks=[];
   let length=0;
   try{
    for(;;){
     const {done,value}=await reader.read();
     if(done)break;
     length+=value.byteLength;
     if(length>size)problem('KT126_ORIGINAL_SIZE_MISMATCH');
     chunks.push(value);
    }
   }finally{await reader.cancel().catch(()=>{});}
   if(length!==size)problem('KT126_ORIGINAL_SIZE_MISMATCH');
   const document=new Uint8Array(length);
   let offset=0;
   for(const chunk of chunks){document.set(chunk,offset);offset+=chunk.byteLength;}
   yield {sourceId:source.id,archive:source.filename,entryIndex:index,filename,bytes:document};
  }
  if(cursor!==end)problem('KT126_ORIGINAL_ZIP_INVALID');
 }
}

