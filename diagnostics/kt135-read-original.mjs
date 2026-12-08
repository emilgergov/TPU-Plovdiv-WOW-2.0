import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
const base='https://api.cloudflare.com/client/v4/accounts/90df5489417e4b53179a852c446aeed1';
async function cf(path,query){
 const r=await fetch(base+path,{method:query?'POST':'GET',headers:{Authorization:'Bearer '+process.env.CF_TOKEN,'Content-Type':'application/json'},body:query?JSON.stringify(query):undefined,signal:AbortSignal.timeout(60000)});
 const data=await r.json(); assert.ok(r.ok&&data.success,'Cloudflare HTTP '+r.status); return data.result;
}
const worker='/workers/scripts/tpu-plovdiv-kt125-local-auth';
const deployment=(await cf(worker+'/deployments')).deployments[0].versions.find(v=>v.percentage===100);
const active=await cf(worker+'/versions/'+deployment.version_id);
const db=active.resources.bindings.find(b=>b.name==='KT125_DB'&&b.type==='d1')?.id;
if(!db)throw Error('No active register binding');
async function select(sql,...params){
  return (await cf('/d1/database/'+db+'/query',{sql,params}))[0].results;
}
const [record]=await select('SELECT case_id,revision FROM kt126_registry WHERE internal_number=?','EG-2026-000025');
if(!record)throw Error('Case unavailable');
const fileCols=(await select("PRAGMA table_info('kt126_files')")).map(x=>x.name);
if(!fileCols.includes('case_id'))throw Error('No case-scoped original file reference');
const files=await select("SELECT source_id,size,sha256,parts,complete FROM kt126_files WHERE case_id=? AND lower(filename)=?",record.case_id,'p7.zip');
const chunkCols=(await select("PRAGMA table_info('kt126_chunks')")).map(x=>x.name);
assert.equal(files.length,1);
const [file]=files;
assert.ok(file.complete&&file.parts>0);
const args=chunkCols.includes('case_id')?[file.source_id,record.case_id]:[file.source_id];
const where='source_id=?'+(args.length===2?' AND case_id=?':'');
const chunks=[];
for(let index=0;index<file.parts;index++){
 const [part]=await select('SELECT hex(bytes) AS value FROM kt126_chunks WHERE '+where+' AND part=?',...args,index);
 assert.ok(part?.value,'Original part unavailable');
 chunks.push(Buffer.from(part.value,'hex'));
}
const bytes=Buffer.concat(chunks);
assert.equal(bytes.length,file.size);
assert.equal(createHash('sha256').update(bytes).digest('hex'),file.sha256.toLowerCase());
await writeFile(process.argv[2],bytes,{mode:0o600});
