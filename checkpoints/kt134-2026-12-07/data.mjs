import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {get} from 'node:https';
import {readFile,mkdir,writeFile,readdir,stat} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';

const base = 'https://api.cloudflare.com/client/v4/accounts/90df5489417e4b53179a852c446aeed1';
const dir = process.env.SNAPSHOT;
const destination = 'kt134-isolated-r2-2026';
const prefix = '__technical_checkpoints__/WOW-KT134-STABLE-2026-12-07/'+process.env.GITHUB_RUN_ID+'-'+process.env.GITHUB_RUN_ATTEMPT+'/';
const headers = {Authorization:'Bearer '+process.env.CF_TOKEN};
const r2 = bucket => '/r2/buckets/'+encodeURIComponent(bucket)+'/objects';
const object = (bucket,key) => r2(bucket)+'/'+encodeURIComponent(key);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function streamHash(stream) {
  const sha=createHash('sha256');
  for await (const chunk of stream) sha.update(chunk);
  return sha.digest('hex');
}
async function rawObject(bucket,entry) {
  const response=await new Promise((resolve,reject)=>{
    get(base+object(bucket,entry.key),{headers:{...headers,'If-Match':'"'+entry.etag.replaceAll('"','')+'"'},
      signal:AbortSignal.timeout(240000)},resolve).on('error',reject);
  });
  assert.equal(response.statusCode,200,'R2 object read failed');
  return response;
}
async function req(path,options={}) {
  const result = await fetch(base+path,{...options,headers:{...headers,...options.headers},signal:AbortSignal.timeout(240000)});
  assert.ok(result.ok, 'Cloudflare '+options.method+' '+(path.startsWith('/r2/')?'R2':'D1')+' HTTP '+result.status);
  return result;
}
async function json(path,options) {
  const data = await (await req(path,options)).json();
  assert.ok(data.success,'Cloudflare rejected operation '+data.errors?.map(x=>x.code));
  return data;
}
async function list(bucket) {
  const objects=[];
  let cursor;
  do {
    const data=await json(r2(bucket)+'?limit=1000'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
    assert.ok(Array.isArray(data.result),'Invalid R2 listing');
    objects.push(...data.result.filter(x=>!x.key.startsWith('__technical_checkpoints__/')));
    const next=data.result_info?.cursor;
    assert.ok(!next || next!==cursor,'R2 cursor repeated');
    assert.ok(!data.result_info?.truncated || next,'Missing R2 pagination cursor');
    cursor=next;
  } while (cursor);
  return objects.sort((a,b)=>a.key.localeCompare(b.key));
}
if (process.argv[2]==='capture') {
  const manifest=JSON.parse(await readFile(dir+'/manifest.json','utf8'));
  const bindings=manifest.workers.flatMap(w=>w.bindings);
  const dbs=[...new Set(bindings.filter(b=>b.type==='d1').map(b=>b.id))];
  const buckets=[...new Set(bindings.filter(b=>b.type==='r2_bucket').map(b=>b.bucket_name))];
  assert.ok(dbs.length && dbs.every(id=>id) && buckets.includes(destination));
  const evidence={databases:[],buckets:[],retainedBindings:bindings.filter(b=>['kv_namespace','durable_object_namespace'].includes(b.type))};
  for (const id of dbs) {
    let result;
    do {
      ({result}=await json('/d1/database/'+id+'/export',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({output_format:'polling',dump_options:{tables:[]},current_bookmark:result?.at_bookmark})
      }));
      assert.ok(result.success && result.status!=='error','D1 export '+id+' failed');
    } while (result.status!=='complete');
    const download=await fetch(result.result.signed_url,{signal:AbortSignal.timeout(240000)});
    assert.ok(download.ok,'D1 signed download HTTP '+download.status);
    const sql=dir+'/d1-'+id+'.sql';
    await pipeline(download.body,createWriteStream(sql,{mode:0o600}));
    const bytes=(await stat(sql)).size;
    assert.ok(bytes>0,'D1 export was empty');
    evidence.databases.push({id,bookmark:result.at_bookmark,bytes});
    console.log('D1 export captured',id,bytes);
  }
  for(const bucket of buckets) {
    const entries=await list(bucket);
    const folder=dir+'/r2-'+bucket;
    await mkdir(folder,{mode:0o700});
    for(const [index,entry] of entries.entries()) {
      assert.ok(typeof entry.etag==='string','R2 listing lacks an object ETag');
      const result=await rawObject(bucket,entry);
      const file=folder+'/'+index;
      await pipeline(result,createWriteStream(file,{mode:0o600}));
      assert.equal((await stat(file)).size,entry.size,'R2 object size mismatch');
      entry.sha256=await streamHash(createReadStream(file));
      const normalize=value=>value?.replace(/^W\//,'').replaceAll('"','').toLowerCase();
      if(normalize(result.headers.etag)!==normalize(entry.etag)) {
        // Some REST downloads omit the object ETag. Confirm the returned bytes
        // via a second conditional read and verify the inventory again below.
        assert.equal(await streamHash(await rawObject(bucket,entry)),entry.sha256,
          'R2 repeated object read returned different bytes');
      }
    }
    assert.deepEqual((await list(bucket)).map(({key,etag,size})=>[key,etag,size]),
      entries.map(({key,etag,size})=>[key,etag,size]),'R2 inventory changed during capture');
    await writeFile(folder+'/index.json',JSON.stringify(entries));
    evidence.buckets.push({bucket,objects:entries.length,bytes:entries.reduce((sum,e)=>sum+e.size,0)});
    console.log('R2 captured',bucket,entries.length);
  }
  await writeFile(dir+'/storage-manifest.json',JSON.stringify(evidence,null,2));
} else if(process.argv[2]==='store') {
  const folder=process.argv[3];
  const archive=process.argv[4];
  assert.match(archive,/^(workers|storage)$/);
  const parts=[];
  for(const name of (await readdir(folder)).sort()) {
    const bytes=await readFile(folder+'/'+name);
    const key=prefix+archive+'/'+name;
    await json(object(destination,key),{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:bytes});
    const copy=Buffer.from(await (await req(object(destination,key))).arrayBuffer());
    assert.equal(hash(copy),hash(bytes),'Encrypted backup readback mismatch');
    parts.push({key,bytes:bytes.length,sha256:hash(bytes)});
  }
  assert.ok(parts.length>0);
  const index=Buffer.from(JSON.stringify({bucket:destination,parts}));
  const location=object(destination,prefix+archive+'/index.json');
  await json(location,{method:'PUT',headers:{'Content-Type':'application/json'},body:index});
  assert.equal(hash(Buffer.from(await (await req(location)).arrayBuffer())),hash(index));
  console.log('::notice title=Verified '+archive+' backup::'+JSON.stringify({
    bucket:destination,index:prefix+archive+'/index.json',parts:parts.length,
    bytes:parts.reduce((sum,part)=>sum+part.bytes,0),sha256:hash(index)
  }));
} else if(process.argv[2]==='retrieve') {
  const [key,digest,folder]=process.argv.slice(3);
  assert.match(key,/^__technical_checkpoints__\/WOW-KT134-STABLE-2026-12-07\/\d+-\d+\/(workers|storage)\/index\.json$/);
  assert.match(digest,/^[0-9a-f]{64}$/);
  const bytes=Buffer.from(await (await req(object(destination,key))).arrayBuffer());
  assert.equal(hash(bytes),digest,'Backup index digest mismatch');
  const index=JSON.parse(bytes);
  assert.equal(index.bucket,destination);
  assert.ok(index.parts.length>0);
  await mkdir(folder,{mode:0o700});
  for(const [number,part] of index.parts.entries()) {
    const name='part-'+String(number).padStart(6,'0');
    assert.equal(part.key,key.replace(/index\.json$/,name));
    const contents=Buffer.from(await (await req(object(destination,part.key))).arrayBuffer());
    assert.equal(contents.length,part.bytes);
    assert.equal(hash(contents),part.sha256);
    await writeFile(folder+'/'+name,contents,{mode:0o600,flag:'wx'});
  }
} else {
  throw Error('Specify capture, store or retrieve');
}
