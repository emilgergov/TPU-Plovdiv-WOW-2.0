import assert from 'node:assert/strict';
import {encodeKt126StateRequest,KT126_STATE_PARTS_CONTENT_TYPE} from './kt126-state-transfer.mjs';

// Injected into the self-contained KT125 Worker module by the existing
// authenticated release pipeline. No writes occur while producing the patch.
function kt126StateChunkStorage(){
 const format='KT126-SERVER-STATE-PARTS-1';
 const partBytes=256*1024;
 const encoder=new TextEncoder();
 const transferred=new WeakSet();
 const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  byte=>byte.toString(16).padStart(2,'0')).join('');

 async function prepare(db,kind,content,caseId,baseRevision,operation){
  if(kind!=='state')return {content,statements:[]};
  const bytes=encoder.encode(content);
  if(bytes.length<=partBytes){
   if(JSON.parse(content)?.format===format)throw Error('KT126_STATE_MANIFEST_RESERVED');
   return {content,statements:[]};
  }
  await db.prepare(`CREATE TABLE IF NOT EXISTS kt126_state_parts (
   case_id TEXT NOT NULL, revision INTEGER NOT NULL, part INTEGER NOT NULL,
   bytes BLOB NOT NULL, PRIMARY KEY(case_id,revision,part),
   FOREIGN KEY(case_id,revision) REFERENCES kt126_versions(case_id,revision)
  )`).run();
  const parts=Math.ceil(bytes.length/partBytes);
  const manifest=JSON.stringify({format,operation,parts,size:bytes.length,sha256:await digest(bytes)});
  const statements=[];
  for(let part=0;part<parts;part++){
   const slice=bytes.slice(part*partBytes,(part+1)*partBytes);
   statements.push(db.prepare(`INSERT INTO kt126_state_parts(case_id,revision,part,bytes)
    SELECT case_id,revision,?,? FROM kt126_versions
    WHERE case_id=? AND revision=? AND kind='state' AND content_json=?`)
    .bind(part,slice.buffer,caseId,baseRevision+1,manifest));
  }
  return {content:manifest,statements};
 }

 async function restore(db,caseId,row){
  const manifest=JSON.parse(row.content_json);
  if(manifest?.format!==format)return manifest;
  if(!Number.isSafeInteger(manifest.size)||manifest.size<=partBytes||
     !Number.isSafeInteger(manifest.parts)||manifest.parts!==Math.ceil(manifest.size/partBytes)||
     !/^[a-f0-9]{64}$/.test(manifest.sha256))
   throw Error('KT126_STATE_MANIFEST_INVALID');
  const bytes=new Uint8Array(manifest.size);
  // One bounded range per query. Immutable versions require no restore lock.
  const read=db.prepare('SELECT part,bytes FROM kt126_state_parts WHERE case_id=? AND revision=? AND part>=? AND part<? ORDER BY part');
  for(let first=0;first<manifest.parts;first+=4){
   const count=Math.min(4,manifest.parts-first);
   const {results}=await read.bind(caseId,row.revision,first,first+count).all();
   if(results?.length!==count)throw Error('KT126_STATE_PARTS_INCOMPLETE');
   for(const [index,result] of results.entries()){
    const part=first+index,offset=part*partBytes;
    const value=new Uint8Array(result.bytes);
    if(result.part!==part||value.length!==Math.min(partBytes,manifest.size-offset))
     throw Error('KT126_STATE_PARTS_INVALID');
    bytes.set(value,offset);
   }
  }
  if(await digest(bytes)!==manifest.sha256)throw Error('KT126_STATE_CHECKSUM_MISMATCH');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 }
 // Each frame is bounded independently. A failed transfer never reaches
 // the existing optimistic revision and ACL guarded state transaction.
 async function receive(request){
  const reader=request.body?.getReader();
  if(!reader)throw Error('KT126_STATE_TRANSFER_MISSING');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const partSize=192*1024;
  let unfinished='',manifest,parts=[],size=0;
  function consume(line){
   if(!manifest){
    if(line.length>256)throw Error('KT126_STATE_TRANSFER_HEADER');
    manifest=JSON.parse(line);
    if(!manifest||!Number.isSafeInteger(manifest.size)||manifest.size<1||
       manifest.parts!==Math.ceil(manifest.size/partSize)||
       !/^[a-f0-9]{64}$/.test(manifest.sha256))
     throw Error('KT126_STATE_TRANSFER_HEADER');
    return;
   }
   const expected=Math.min(partSize,manifest.size-size);
   if(expected<1||line.length!==4*Math.ceil(expected/3)||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(line))throw Error('KT126_STATE_TRANSFER_PART');
   const part=Uint8Array.from(atob(line),char=>char.charCodeAt(0));
   if(part.length!==expected)throw Error('KT126_STATE_TRANSFER_PART');
   parts.push(part);size+=part.length;
  }
  try{
   for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    const lines=(unfinished+decoder.decode(value,{stream:true})).split('\n');
    unfinished=lines.pop();
    for(const line of lines){
     if(line.length>256*1024)throw Error('KT126_STATE_TRANSFER_PART');
     consume(line);
    }
    if(unfinished.length>256*1024)throw Error('KT126_STATE_TRANSFER_PART');
   }
   if(decoder.decode()||unfinished||!manifest||parts.length!==manifest.parts||size!==manifest.size)
    throw Error('KT126_STATE_TRANSFER_INCOMPLETE');
   const bytes=new Uint8Array(size);
   let offset=0;
   for(const part of parts){bytes.set(part,offset);offset+=part.length;}
   if(await digest(bytes)!==manifest.sha256)throw Error('KT126_STATE_TRANSFER_CHECKSUM');
   const input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
   if(input&&typeof input==='object'&&!Array.isArray(input))transferred.add(input);
   return input;
  }finally{
   await reader.cancel().catch(()=>{});
   reader.releaseLock();
  }
 }
 return {prepare,restore,receive,wasTransferred:input=>transferred.has(input)};
}

export function patchKt125StateStorage(source){
 function patchUnique(code,pattern,replacement){
  assert.equal([...code.matchAll(new RegExp(pattern.source,'g'))].length,1,
   'KT125 state storage anchor mismatch: '+pattern.source);
  return code.replace(pattern,replacement);
 }
 assert.ok(!source.includes('KT126-SERVER-STATE-PARTS-1'),'KT125 state patch already present');
 // The bundle can rename variables. Anchor to the exact journal insert
 // and append parts to the same guarded D1 batch, after changes() consumers.
 const versionPattern=/(const\s+(\w+)\s*=\s*(\w+)\.prepare\(.+?INSERT INTO kt126_versions[^\n]*?\)\.bind\(\w+\.userId,\s*(\w+),\s*)(\w+)(,\s*\w+,\s*(\w+)\);)/g;
 const matches=[...source.matchAll(versionPattern)];
 assert.equal(matches.length,1,'KT125 journal insert anchor mismatch');
 const [line,prefix,version,db,kind,content,suffix,caseId]=matches[0];
 const revisionCandidates=[...source.slice(Math.max(0,matches[0].index-4000),matches[0].index)
  .matchAll(/\b(\w+)\.revision\b/g)];
 assert.ok(revisionCandidates.length,'KT125 optimistic revision anchor missing');
 const input=revisionCandidates.at(-1)[1];
 let patched=source.replace(line,
  `const kt126StateParts = await kt126StateChunks.prepare(${db}, ${kind}, ${content}, ${caseId}, ${input}.revision, crypto.randomUUID());\n  `+
  prefix+'kt126StateParts.content'+suffix);
 const batchPattern=new RegExp(`(await\\s+${db}\\.batch\\(\\[)(?![^\\]]*\\.\\.\\.)([^\\[\\]]*\\b${version}\\b[^\\[\\]]*)(\\]\\);)`,'g');
 patched=patchUnique(patched,batchPattern,'$1$2, ...kt126StateParts.statements$3');
 const readPattern=/(const\s+(\w+)\s*=\s*await\s+(\w+)\.prepare\(["']SELECT revision,content_json FROM kt126_versions WHERE case_id=\? AND kind='state' ORDER BY revision DESC LIMIT 1["']\)\.bind\((\w+)\)\.first\(\);)/g;
 const readers=[...patched.matchAll(readPattern)];
 assert.equal(readers.length,1,'KT125 current state reader anchor mismatch');
 const [, ,row,readerDb,readerCase]=readers[0];
 const restorePattern=new RegExp(`\\bstate:\\s*${row}\\s*\\?\\s*JSON\\.parse\\(${row}\\.content_json\\)\\s*:\\s*null`,'g');
 patched=patchUnique(patched,restorePattern,`state: ${row} ? await kt126StateChunks.restore(${readerDb}, ${readerCase}, ${row}) : null`);
 // The scoped HTTP entry is patched separately so the storage transform
 // can also be exercised against the registry module in isolation.
 return 'const kt126StateChunks = ('+kt126StateChunkStorage.toString()+')();\n'+patched;
}

export function patchKt125StateTransfer(source){
 const dispatch=/await changeCase\(\{[\s\S]{0,180}?caseId:\s*(\w+)\[1\],\s*kind:\s*\1\[2\],\s*input(?::\s*\w+)?\s*\}\)/g;
 const routes=[...source.matchAll(dispatch)];
 assert.equal(routes.length,1,'KT125 native state HTTP dispatch anchor mismatch');
 const route=routes[0];
 const before=source.slice(0,route.index);
 const parser=/(let\s+(\w+);\s*try\s*\{)(\s*const\s+\w+\s*=\s*request\.body\?\.getReader\(\);)/g;
 const matches=[...before.matchAll(parser)].filter(match=>before.length-match.index<4500);
 assert.equal(matches.length,1,'KT125 state HTTP body parser anchor mismatch');
 const target=matches[0];
 const objectGuard=/if\s*\(\s*!\w+\s*\|\|\s*Array\.isArray\(\w+\)\s*\|\|\s*typeof\s+\w+\s*!==\s*["']object["']\s*\)/;
 const tail=source.slice(target.index+target[0].length);
 const guard=objectGuard.exec(tail);
 assert.ok(guard&&guard.index<2200,'KT125 state HTTP object guard anchor mismatch');
 const header='request.headers.get("Content-Type") === "application/json; profile=kt126-state-parts-v1"';
 const next=target[1]+`\n    if (${header}) {
      if (${route[1]}?.[2] !== "state") throw Error("Invalid state transfer route");
      ${target[2]} = await kt126StateChunks.receive(request);
    } else {`+target[3]+tail.slice(0,guard.index)+'}\n    '+tail.slice(guard.index);
 const patched=source.slice(0,target.index)+next;
 const journal=/kt126StateChunks\.prepare\(\w+,\s*(\w+),\s*(\w+),\s*\w+,\s*(\w+)\.revision/;
 const args=journal.exec(patched);
 assert.ok(args,'KT125 state storage arguments missing');
 const bound=new RegExp(`if\\s*\\(\\s*(new TextEncoder\\(\\)\\.encode\\(${args[2]}\\)\\.length\\s*>\\s*[0-9_eE.+-]+)\\s*\\)`,'g');
 const prefix=patched.slice(Math.max(0,args.index-4000),args.index);
 const sizeMatches=[...prefix.matchAll(bound)];
 assert.equal(sizeMatches.length,1,'KT125 native state storage size anchor mismatch');
 const index=Math.max(0,args.index-4000)+sizeMatches[0].index;
 const [condition,comparison]=sizeMatches[0];
 return patched.slice(0,index)+`if (${comparison} &&
   !(${args[1]} === "state" && kt126StateChunks.wasTransferred(${args[3]})))`+
  patched.slice(index+condition.length);
}

export function patchKt125ClassicStateClient(source){
 const api=/(async function api\((\w+),\s*(\w+)\)\s*\{)(\s*const\s+\w+\s*=\s*await\s+fetch\(["']\/kt126\/registry["']\s*\+\s*\2,\s*\{[\s\S]{0,700}?JSON\.stringify\(\3\)[\s\S]{0,250}?\}\);)/g;
 const matches=[...source.matchAll(api)];
 assert.equal(matches.length,1,'KT125 classic state client HTTP anchor mismatch');
 const [,start,path,body,fetchCall]=matches[0];
 const headers=fetchCall.replace(/(["']Content-Type["']:\s*)["']application\/json["']/,
  '$1kt126Framed?.contentType ?? "application/json"');
 const updated=headers.replace(`JSON.stringify(${body})`,`kt126Framed?.body ?? JSON.stringify(${body})`);
 assert.notEqual(headers,fetchCall,'KT125 classic client content type anchor mismatch');
 assert.notEqual(updated,headers,'KT125 classic client request body anchor mismatch');
 const setup=`\n    const KT126_STATE_PARTS_CONTENT_TYPE = ${JSON.stringify(KT126_STATE_PARTS_CONTENT_TYPE)};
    const kt126Framed = ${body} && ${path}.endsWith("/state")
      ? await (${encodeKt126StateRequest.toString()})(${body}.revision,${body}.state)
      : null;`;
 const patched=source.replace(matches[0][0],()=>start+setup+updated);
 // Old clients cannot decode an envelope above their 10 MB inflate limit.
 // Keep larger snapshots in the original plain-object format instead.
 const pack=/(if\s*\(\s*)(new TextEncoder\(\)\.encode\(\w+\)\.length)(\s*<\s*(?:400000|4e5)\s*\|\|\s*!\w+\.CompressionStream)/g;
 const packAnchors=[...patched.matchAll(pack)];
 assert.equal(packAnchors.length,1,'KT125 classic snapshot pack anchor mismatch');
 return patched.replace(pack,'$1$2 > 10000000 || $2$3');
}
