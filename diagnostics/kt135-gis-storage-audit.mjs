import assert from 'node:assert/strict';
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

assert.ok(record);
const report={revision:record.revision};
for(const table of ['kt126_files','kt126_artifacts','kt126_operations']){
 const cols=(await select("PRAGMA table_info('"+table+"')")).map(x=>x.name);
 if(!cols.includes('case_id')){report[table]='no case scoped column';continue;}
 if(cols.includes('filename')){
  report[table]=(await select("SELECT count(*) AS total,sum(CASE WHEN lower(filename) LIKE '%.pdf' THEN 1 ELSE 0 END) AS pdf FROM "+table+" WHERE case_id=?",record.case_id))[0];
 }else if(cols.includes('endpoint')){
  report[table]=(await select("SELECT count(*) AS total,sum(CASE WHEN lower(endpoint) LIKE '%gis%' OR lower(endpoint) LIKE '%pdf1%' OR lower(endpoint) LIKE '%spatial%' THEN 1 ELSE 0 END) AS spatial FROM "+table+" WHERE case_id=?",record.case_id))[0];
 }
}
const gateway=await cf('/workers/scripts/tpu-plovdiv-kt134-test/settings');
const bucket=gateway.bindings.find(x=>x.name==='BUCKET'&&x.type==='r2_bucket')?.bucket_name;
assert.ok(bucket);
const counts={originalReview:0,mergeReview:0,spatialOrPdf:0,otherCaseObjects:0};
let cursor;
do{
 const response=await fetch(base+'/r2/buckets/'+encodeURIComponent(bucket)+'/objects?limit=1000'+(cursor?'&cursor='+encodeURIComponent(cursor):''),{
  headers:{Authorization:'Bearer '+process.env.CF_TOKEN},signal:AbortSignal.timeout(60000)});
 const body=await response.json();
 assert.ok(response.ok&&body.success&&Array.isArray(body.result),'R2 inventory HTTP '+response.status);
 for(const {key} of body.result){
  if(typeof key!=='string'||!key.includes(record.case_id))continue;
  if(key.startsWith('kt134/original-review/v1/'))counts.originalReview++;
  else if(key.startsWith('kt134/merge-review/v1/'))counts.mergeReview++;
  else if(/gis|pdf|spatial/i.test(key))counts.spatialOrPdf++;
  else counts.otherCaseObjects++;
 }
 const next=body.result_info?.cursor;
 assert.ok(!next||next!==cursor);
 cursor=next;
}while(cursor);
console.log('::notice title=KT135 spatial storage inventory::'+JSON.stringify({...report,r2:counts}));
