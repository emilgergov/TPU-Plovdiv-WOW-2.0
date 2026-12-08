import {createHash} from 'node:crypto';
import {adaptKt134NativeGis} from '../kt134-auto/kt134-native-gis-evidence.mjs';
import {decodeKt126StoredSnapshot} from '../kt134-auto/kt134-kt126-snapshot-decoder.mjs';
import {getLegalContext} from '../cloudflare/ai-author-v27/src/legal-v11-loader.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const base='https://api.cloudflare.com/client/v4/accounts/90df5489417e4b53179a852c446aeed1';
async function cf(path,query){
  const res=await fetch(base+path,{method:query?'POST':'GET',headers:{
    Authorization:'Bearer '+process.env.CF_TOKEN,'Content-Type':'application/json'},
    body:query?JSON.stringify(query):undefined,signal:AbortSignal.timeout(60000)});
  const data=await res.json();
  if(!res.ok||!data.success)throw Error('Cloudflare HTTP '+res.status+' codes '+data.errors?.map(x=>x.code));
  return data.result;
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
const original=[];
for(const file of files){
  const scoped=chunkCols.includes('case_id');
  const args=scoped?[file.source_id,record.case_id]:[file.source_id];
  const where='source_id=?'+(scoped?' AND case_id=?':'');
  const [inventory]=await select('SELECT count(*) AS parts,coalesce(sum(length(bytes)),0) AS bytes,min(part) AS first,max(part) AS last FROM kt126_chunks WHERE '+where,...args);
  const hash=createHash('sha256');
  let allParts=true;
  for(let index=0;index<file.parts;index++){
    const [part]=await select('SELECT hex(bytes) AS value FROM kt126_chunks WHERE '+where+' AND part=?',...args,index);
    if(!part?.value){allParts=false;break;}
    hash.update(Buffer.from(part.value,'hex'));
  }
  original.push({sha256Verified:allParts&&hash.digest('hex')===file.sha256.toLowerCase(),complete:!!file.complete,expectedBytes:file.size,expectedParts:file.parts,...inventory,
    storedHashPresent:/^[0-9a-f]{64}$/i.test(file.sha256??'')});
}
const versions=await select("SELECT revision,content_json FROM kt126_versions WHERE case_id=? AND kind='state' ORDER BY revision DESC",record.case_id);
const evidence=[];
const expected=Array.from({length:6},(_,i)=>'47295.66.'+(237+i));
for(const v of versions){
  try{
    let packed=JSON.parse(v.content_json);
    if(packed.format==='KT126-SERVER-STATE-PARTS-1'){
      const parts=[];
      for(let index=0;index<packed.parts;index++){
        const [part]=await select('SELECT hex(bytes) AS value FROM kt126_state_parts WHERE case_id=? AND revision=? AND part=?',record.case_id,v.revision,index);
        if(!part)throw Error('Missing state part');
        parts.push(Buffer.from(part.value,'hex'));
      }
      const bytes=Buffer.concat(parts);
      if(bytes.length!==packed.size||digest(bytes)!==packed.sha256)throw Error('State hash mismatch');
      packed=JSON.parse(bytes.toString('utf8'));
    }
    const snap=await decodeKt126StoredSnapshot(packed);
    const gis=adaptKt134NativeGis(snap);
    const verified=gis.gis?.verifiedParcelIds??[];
    const approvedKeys=new Set(['gis','gisAnalysis','gisEvidence','gisResult','spatial','spatialResult','piMaster','pdf1','pdf1Ref','KT80FreeGISResults','KT80Stage3Result','stage3','KT80PIMaster']);
    const present=new Set();
    function scan(value){
      if(!value||typeof value!=='object')return;
      for(const [key,data] of Object.entries(value)){
        if(approvedKeys.has(key)&&data&&typeof data==='object'&&Object.keys(data).length)present.add(key);
        if(data&&typeof data==='object')scan(data);
      }
    }
    scan(snap);
    evidence.push({revision:v.revision,mode:gis.mode,verifiedParcels:verified.length,
      expectedIdsVerified:expected.every(id=>verified.includes(id)),pdf1Verified:gis.pdf1Verified,
      otherSpatialFields:[...present].sort(),nativeGisRows:snap.globals?.KT80FreeGISResults?.results?.length??0,
      hasStage3:!!(snap.globals?.KT80Stage3Result||snap.state?.stage3),
      issues:gis.issues});
  }catch{evidence.push({revision:v.revision,status:'snapshot unavailable'});}
}
const [artifact]=await select("SELECT count(*) AS pdfFiles FROM kt126_artifacts WHERE case_id=? AND lower(filename) LIKE '%.pdf'",record.case_id);
const laws=await getLegalContext({archiveSHA256:'8d3851affd72fb44b4d663920196e00ec317c8e45d36fc16c6ad6b0ce965226c'});
console.log('::notice title=KT135 evidence availability::'+JSON.stringify({
  case:'EG-2026-000025',registerRevision:record.revision,original,evidence,pdfArtifacts:artifact.pdfFiles,
  legal:{archiveSHA256:laws.archiveSHA256,indexedDocuments:laws.indexedDocuments,verifiedBaseProvisions:laws.legalProvisions.length}
}));
