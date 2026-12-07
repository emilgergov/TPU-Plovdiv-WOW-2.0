// Large authenticated writes use bounded, checksummed JSON frames. The
// encoded byte sequence is preserved across frame boundaries.
export const EG_STAGE_FRAME_CONTENT_TYPE='application/json; profile=kt134-eg-stage-parts-v1';

export async function encodeFramedJson(bytes){
 const partSize=192*1024;
 const parts=Math.ceil(bytes.length/partSize);
 const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  byte=>byte.toString(16).padStart(2,'0')).join('');
 const frames=[JSON.stringify({parts,size:bytes.length,sha256})+'\n'];
 for(let offset=0;offset<bytes.length;offset+=partSize){
  const part=bytes.subarray(offset,offset+partSize);
  let binary='';
  for(let start=0;start<part.length;start+=8192)
   binary+=String.fromCharCode(...part.subarray(start,start+8192));
  frames.push(btoa(binary)+'\n');
 }
 return new Blob(frames);
}

export async function decodeFramedJson(request){
  const reader=request.body?.getReader();
  if(!reader)throw Error('JSON_FRAME_MISSING');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const partSize=192*1024;
  let unfinished='',manifest,parts=[],size=0;
  function consume(line){
   if(!manifest){
    if(line.length>256)throw Error('JSON_FRAME_HEADER');
    manifest=JSON.parse(line);
    if(!manifest||!Number.isSafeInteger(manifest.size)||manifest.size<1||
       manifest.parts!==Math.ceil(manifest.size/partSize)||
       !/^[a-f0-9]{64}$/.test(manifest.sha256))
     throw Error('JSON_FRAME_HEADER');
    return;
   }
   const expected=Math.min(partSize,manifest.size-size);
   if(expected<1||line.length!==4*Math.ceil(expected/3)||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(line))throw Error('JSON_FRAME_PART');
   const part=Uint8Array.from(atob(line),char=>char.charCodeAt(0));
   if(part.length!==expected)throw Error('JSON_FRAME_PART');
   parts.push(part);size+=part.length;
  }
  try{
   for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    const lines=(unfinished+decoder.decode(value,{stream:true})).split('\n');
    unfinished=lines.pop();
    for(const line of lines){
     if(line.length>256*1024)throw Error('JSON_FRAME_PART');
     consume(line);
    }
    if(unfinished.length>256*1024)throw Error('JSON_FRAME_PART');
   }
   if(decoder.decode()||unfinished||!manifest||parts.length!==manifest.parts||size!==manifest.size)
    throw Error('JSON_FRAME_INCOMPLETE');
   const bytes=new Uint8Array(size);
   let offset=0;
   for(const part of parts){bytes.set(part,offset);offset+=part.length;}
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    byte=>byte.toString(16).padStart(2,'0')).join('');
   if(digest!==manifest.sha256)throw Error('INVALID_FRAME_CHECKSUM');
   return {payload:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),bytes:size};
  }finally{
   await reader.cancel().catch(()=>{});
   reader.releaseLock();
  }
 }
