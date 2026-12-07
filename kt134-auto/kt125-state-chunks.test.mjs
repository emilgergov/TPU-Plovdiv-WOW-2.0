import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {patchKt125StateStorage} from './kt125-state-chunks.mjs';

const fixture=`
export async function write(db,caseId,input,event,kind='state',who={userId:'owner'},now=1){
 const content=JSON.stringify(input.state);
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
}`;
const patched=await import('data:text/javascript;base64,'+Buffer.from(patchKt125StateStorage(fixture)).toString('base64'));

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
});
