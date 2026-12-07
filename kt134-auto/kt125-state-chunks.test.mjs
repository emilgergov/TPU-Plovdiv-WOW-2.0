import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {encodeKt126StateRequest} from './kt126-state-transfer.mjs';
import {patchKt125ClassicStateClient,patchKt125StateRecovery,patchKt125StateStorage,patchKt125StateTransfer} from './kt125-state-chunks.mjs';

const fixture=`
export async function write(db,caseId,input,event,kind='state',who={userId:'owner'},now=1){
 const content=JSON.stringify(input.state);
 if(new TextEncoder().encode(content).length>900000)return {status:413};
 const mutation=db.prepare('UPDATE registry SET revision=revision+1 WHERE case_id=? AND revision=? AND owner=?')
  .bind(caseId,input.revision,who.userId);
 const version=db.prepare(\`INSERT INTO kt126_versions(case_id,revision,actor_id,kind,content_json,created_at_ms) SELECT case_id,revision,?,?,?,? FROM registry WHERE case_id=? AND changes()=1\`).bind(who.userId,kind,content,now,caseId);
 const audit=db.prepare('INSERT INTO audit SELECT ?,revision FROM registry WHERE case_id=? AND changes()=1').bind(event,caseId);
 const update=db.prepare('UPDATE registry SET touched=1 WHERE case_id=? AND changes()=1').bind(caseId);
 const results=await db.batch([mutation,version,audit,update]);
 return results[0].meta.changes===1;
}
export async function read(db,caseId,who='owner'){
 const record=await db.prepare('SELECT revision FROM registry WHERE case_id=? AND owner=?').bind(caseId,who).first();
 if(!record)return null;
 const v=await db.prepare("SELECT revision,content_json FROM kt126_versions WHERE case_id=? AND kind='state' ORDER BY revision DESC LIMIT 1").bind(caseId).first();
 return {record,state:v?JSON.parse(v.content_json):null};
}
async function changeCase({db,caseId,kind,input}){
 return write(db,caseId,input,'framed-test',kind);
}
export async function http(request,db){
 const detail=[null,'one','state'];
 let input;try{
  const reader=request.body?.getReader();
  if(!reader)throw Error('Missing body');
  const chunks=[];let size=0;
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.length;
   if(size>950000)return {status:413};
   chunks.push(value);
  }
  input=JSON.parse(await new Blob(chunks).text());
  if(!input||Array.isArray(input)||typeof input!=='object')throw Error('Invalid object');
 }catch{return {status:400};}
 return await changeCase({db,caseId:detail[1],kind:detail[2],input});
}
export function retainLargeClassicState(root,text){
 if(new TextEncoder().encode(text).length<400000||!root.CompressionStream)return 'plain';
 return 'gzip';
}
export function makeClassicClient(fetch){
 async function api(path,body){
  const response=await fetch('/kt126/registry'+path,{
   method:body===undefined?'GET':'POST',
   headers:body===undefined?{}:{'Content-Type':'application/json'},
   body:body===undefined?undefined:JSON.stringify(body)
  });
  return response.json();
 }
 return api;
}`;
const patched=await import('data:text/javascript;base64,'+Buffer.from(patchKt125ClassicStateClient(patchKt125StateTransfer(patchKt125StateStorage(fixture)))).toString('base64'));

test('native SQL stores and restores several parts without changing ACL or revision semantics',async t=>{
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 sql.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE registry(case_id TEXT PRIMARY KEY,revision INTEGER,owner TEXT,touched INTEGER);
  CREATE TABLE audit(event TEXT,revision INTEGER);
  CREATE TABLE kt126_versions(case_id TEXT,revision INTEGER,actor_id TEXT,kind TEXT,content_json TEXT,created_at_ms INTEGER,PRIMARY KEY(case_id,revision));
  INSERT INTO registry VALUES ('one',0,'owner',0),('two',0,'owner',0);`);
 const db={
  prepare(text){return {bind(...args){const bound=args.map(x=>x instanceof ArrayBuffer?new Uint8Array(x):x);
   const statement=sql.prepare(text);
   return {
    run:()=>({meta:statement.run(...bound)}),
    first:()=>statement.get(...bound),
    all:()=>({results:statement.all(...bound)})
   };
  },run:()=>({meta:sql.prepare(text).run()})};},
  async batch(statements){
   sql.exec('BEGIN');
   try{const results=statements.map(x=>x.run());sql.exec('COMMIT');return results;}
   catch(e){sql.exec('ROLLBACK');throw e;}
  }
 };
 const legacy={state:{text:'предишна версия'}};
 assert.equal(await patched.write(db,'one',{revision:0,state:legacy},'one-1'),true);
 assert.deepEqual((await patched.read(db,'one')).state,legacy);
 const large={state:{documents:[{text:'Ж🙂'.repeat(100000)}],tail:'край'}};
 assert.ok(Buffer.byteLength(JSON.stringify(large))>512*1024);
 assert.equal(await patched.write(db,'one',{revision:1,state:large},'one-2'),true);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM kt126_state_parts').get().n,3);
 assert.deepEqual((await patched.read(db,'one')).state,large);
 assert.equal(await patched.read(db,'one','other'),null);
 assert.equal(await patched.write(db,'one',{revision:1,state:large},'stale'),false);
 assert.equal(await patched.write(db,'two',{revision:0,state:large},'denied','state',{userId:'other'}),false);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM kt126_state_parts').get().n,3);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM audit').get().n,2);
 sql.exec(`CREATE TRIGGER reject_test_part BEFORE INSERT ON kt126_state_parts
  WHEN NEW.revision=3 AND NEW.part=1 BEGIN SELECT RAISE(ABORT,'test part failure'); END;`);
 await assert.rejects(patched.write(db,'one',{revision:2,state:large},'rolled-back'),/test part failure/);
 assert.equal((await patched.read(db,'one')).record.revision,2);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM kt126_state_parts').get().n,3);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM audit').get().n,2);
 sql.exec("UPDATE kt126_state_parts SET bytes=zeroblob(length(bytes)) WHERE case_id='one' AND part=1");
 await assert.rejects(patched.read(db,'one'),/KT126_STATE_CHECKSUM_MISMATCH/u);
 sql.exec("DELETE FROM kt126_state_parts WHERE case_id='one' AND part=1");
 await assert.rejects(patched.read(db,'one'),/KT126_STATE_PARTS_INCOMPLETE/u);
 sql.exec('DROP TRIGGER reject_test_part');
 const aboveLimit={state:{documents:[{text:'Ж🙂'.repeat(200000)}],tail:'край'}};
 const transfer=await encodeKt126StateRequest(2,aboveLimit);
 assert.match(transfer.contentType,/profile=kt126-state-parts-v1/);
 const request=body=>new Request('https://kt125.example/kt126/registry/one/state',{
  method:'POST',headers:{'Content-Type':transfer.contentType},body
 });
 const raw=await transfer.body.text();
 const corrupted=raw.replace(/(\n)[A-Za-z0-9]/,(_,lf)=>lf+(raw[raw.indexOf('\n')+1]==='A'?'B':'A'));
 assert.deepEqual(await patched.http(request(corrupted),db),{status:400});
 assert.equal(await patched.http(request(transfer.body),db),true);
 assert.deepEqual((await patched.read(db,'one')).state,aboveLimit);
 const recovery=await import('data:text/javascript;base64,'+Buffer.from(patchKt125StateRecovery(fixture)).toString('base64'));
 assert.deepEqual((await recovery.read(db,'one')).state,aboveLimit);
 assert.equal(await recovery.read(db,'one','other'),null);
 assert.deepEqual(await recovery.write(db,'one',{revision:3,state:aboveLimit},'recovery'),{status:413});
 assert.equal((await patched.read(db,'one')).record.revision,3);
 assert.equal(patched.retainLargeClassicState({CompressionStream:true},'А'.repeat(5000001)),'plain');
 assert.equal(patched.retainLargeClassicState({CompressionStream:true},'А'.repeat(200001)),'gzip');
 const classic=patched.makeClassicClient(async(path,options)=>{
  assert.equal(path,'/kt126/registry/one/state');
  assert.match(options.headers['Content-Type'],/profile=kt126-state-parts-v1/);
  const input=new Request('https://kt125.example'+path,options);
  return Response.json(await patched.http(input,db));
 });
 const next={...aboveLimit,state:{...aboveLimit.state,tail:'класическа редакция'}};
 assert.equal(await classic('/one/state',{revision:3,state:next}),true);
 assert.deepEqual((await patched.read(db,'one')).state,next);
 assert.equal((await patched.read(db,'one')).record.revision,4);
});
