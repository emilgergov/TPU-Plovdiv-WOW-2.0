import assert from 'node:assert/strict';

// Injected into the self-contained KT125 Worker module by the existing
// authenticated release pipeline. No writes occur while producing the patch.
function kt126StateChunkStorage(){
 const format='KT126-SERVER-STATE-PARTS-1';
 const partBytes=256*1024;
 const encoder=new TextEncoder();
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
 return {prepare,restore};
}

export function patchKt125StateStorage(source){
 function patchUnique(code,pattern,replacement){
  assert.equal([...code.matchAll(new RegExp(pattern.source,'g'))].length,1,
   'KT125 state storage anchor mismatch: '+pattern.source);
  return code.replace(pattern,replacement);
 }
 assert.ok(!source.includes('KT126-SERVER-STATE-PARTS-1'),'KT125 state patch already present');
 // Fail closed on changes to the active ACL/revision transaction shape.
 let patched=patchUnique(source,/(const\s+(\w+)\s*=\s*await\s+db\.batch\(\[mutation,\s*version,\s*audit,\s*update\]\);)/,
  'const $2 = await db.batch([mutation, version, audit, update, ...kt126StateParts.statements]);');
 patched=patchUnique(patched,/(const\s+version\s*=\s*db\.prepare\(.+?INSERT INTO kt126_versions[^\n]*?\)\.bind\(who\.userId,\s*kind,\s*)content(,\s*now,\s*caseId\);)/,
  'const kt126StateParts = await kt126StateChunks.prepare(db, kind, content, caseId, input.revision, event);\n  $1kt126StateParts.content$2');
 patched=patchUnique(patched,/\bstate:\s*v\s*\?\s*JSON\.parse\(v\.content_json\)\s*:\s*null/,
  'state: v ? await kt126StateChunks.restore(db, caseId, v) : null');
 return 'const kt126StateChunks = ('+kt126StateChunkStorage.toString()+')();\n'+patched;
}
