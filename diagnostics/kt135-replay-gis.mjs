import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {runInNewContext} from 'node:vm';
import {execFileSync} from 'node:child_process';

const ids=process.argv.length>4?process.argv.slice(4):Array.from({length:6},(_,i)=>'47295.66.'+(237+i));
assert.ok(ids.every(id=>/^\d{5}\.\d+\.\d+$/.test(id)));
const turfPath=process.argv[2];
const output=process.argv[3];
const stable='fea2d4a97376f66fae43ac70edab43905b81c0a1';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sources={};
async function source(path){
 if(!sources[path]){
  const body=await readFile(path);
  const object=execFileSync('git',['rev-parse',stable+':'+path],{encoding:'utf8'}).trim();
  assert.equal(execFileSync('git',['hash-object',path],{encoding:'utf8'}).trim(),object,path);
  sources[path]={sha256:digest(body),gitBlob:object};
 }
 return readFile(path);
}
const turf=await readFile(turfPath);
assert.equal(digest(turf),'d00f3e8ff8a8f9c103dad61c2fd4bb58143e1404aadfdf09e29b6db1a2de0a3f');
const prefix='vt03/v26-test/';
const context={Blob,Response,DecompressionStream,console, fetch:async(path)=>{
 const local=String(path).replace(/^\.\.\/v26-test\//,prefix);
 assert.ok(local.startsWith(prefix));
 return new Response(await source(local));
}};
context.window=context;
runInNewContext(turf.toString(),context);
for (const path of [prefix+'v26-approved-gis-zip.js','vt03/kt80/KT80_V18_V26_OVERLAY_PATH_ADAPTER.js'])
 runInNewContext((await source(path)).toString(),context);
const manifest=await context.V26ApprovedGIS.openHosted(prefix+'gis-data');
const results=(await context.V26ApprovedGIS.lookup(ids)).results;
assert.deepEqual(Array.from(results,r=>r.cadnum),ids);
for(const row of results){
 assert.equal(row.status,'Намерен');
 assert.ok(row.geojson.features.length);
}
await context.V26KT12Overlay.verify(results);
const piRoot='v26-test/gis-data/pi-master/browser-index/';
const piManifest=JSON.parse(await source(piRoot+'manifest.json'));
assert.equal(piManifest.status,'VERIFIED');
const piRows=new Map();
for(const prefix of new Set(ids.map(id=>id.slice(0,2)))){
 const file='pi-master-'+prefix+'.json.gz';
 const expected=piManifest.parts.find(x=>x.file===file);
 assert.ok(expected);
 const shard=await source(piRoot+file);
 assert.equal(digest(shard),expected.sha256);
 const rows=JSON.parse(gunzipSync(shard));
 assert.equal(rows.length,expected.records);
 for(const id of ids.filter(id=>id.startsWith(prefix)))piRows.set(id,rows.filter(x=>x.cadnum===id));
}
const parcels=results.map(row=>{
 const match=piRows.get(row.cadnum);
 assert.equal(match.length,1);
 assert.ok(Array.isArray(match[0].zt)&&Array.isArray(match[0].zz));
 assert.equal(typeof row.intersection_verified_outside,'boolean');
 assert.ok(Array.isArray(row.verified_zone_intersections));
 return {id:row.cadnum,geometry:row.geojson,zoneOverlay:row.verified_zone_intersections,
  outsideArchivedZones:row.intersection_verified_outside,piMaster:match[0]};
});
const report={case:process.argv.length>4?null:'EG-2026-000025',type:'replay of frozen sources',stableCommit:stable,gisMasterVersion:manifest.version,
 turf:{version:'6.5.0',sha256:digest(turf)},sources:Object.fromEntries(Object.entries(sources).sort(([a],[b])=>a.localeCompare(b))),parcels,
 semantics:{zones:'Geometric overlay against all 32 archived Natura 2000 geometries with the approved KT12 algorithm.',
 territories:'PI MASTER archival lookup. An empty array records no archive entry for intersection, without independent geometry verification of protected territories.',
 pdf1:'No historical PDF1 recovered or regenerated. This package is independent of the historical browser receipt.',
 temporal:'Frozen source results only. The package does not certify subsequent boundary or legal updates.'}};
await writeFile(output,JSON.stringify(report,null,2)+'\n',{mode:0o600});
