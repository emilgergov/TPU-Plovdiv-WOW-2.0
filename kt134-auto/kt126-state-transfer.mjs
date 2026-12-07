// The same /state request, framed for the native Worker. Small snapshots
// retain the legacy JSON wire format, including existing GZIP envelopes.
export const KT126_STATE_PARTS_CONTENT_TYPE='application/json; profile=kt126-state-parts-v1';
export async function encodeKt126StateRequest(revision,state){
 const json=JSON.stringify({revision,state});
 const bytes=new TextEncoder().encode(json);
 if(bytes.length<=950000)return {body:json,contentType:'application/json'};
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
 return {body:new Blob(frames),contentType:KT126_STATE_PARTS_CONTENT_TYPE};
}
