import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const manifest = JSON.parse(await readFile(new URL('./live.json',import.meta.url)));
const base = 'https://api.cloudflare.com/client/v4/accounts/90df5489417e4b53179a852c446aeed1/workers';
const approval = '--apply=WOW-КТ134-СТАБИЛНА-07.12.2026';
assert.ok(process.argv.length===2 || (process.argv.length===3 && process.argv[2]===approval),
  'Use no arguments for a read-only plan, or the exact approved --apply argument');
assert.ok(process.env.CF_TOKEN, 'Set CF_TOKEN using the authorized recovery credentials');
async function api(path,body) {
  const response = await fetch(base+path,{
    method: body?'POST':'GET',
    headers:{Authorization:'Bearer '+process.env.CF_TOKEN,...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(60000)
  });
  const result=await response.json();
  assert.ok(response.ok && result.success,path+' HTTP '+response.status);
  return result.result;
}
const current = async path => (await api(path+'/deployments')).deployments[0];
const allocations = versions => versions.map(({version_id,percentage})=>({version_id,percentage}))
  .sort((a,b)=>a.version_id.localeCompare(b.version_id));
const plan=[];
for (const worker of manifest.workers) {
  const path='/scripts/'+worker.name;
  const before=await current(path);
  const target=allocations(worker.versions);
  const matches=JSON.stringify(allocations(before.versions))===JSON.stringify(target);
  console.log(JSON.stringify({worker:worker.name,current:allocations(before.versions),target,matches}));
  if (!matches) {
    for(const entry of target) await api(path+'/versions/'+entry.version_id);
    plan.push({path,target,before});
  }
}
if(process.argv[2]===approval) {
  for(const entry of plan) assert.equal((await current(entry.path)).id,entry.before.id,'Deployment changed after plan');
  const attempted=[];
  async function activate(path,versions){
    await api(path+'/deployments',{strategy:'percentage',versions});
    for(let i=0;i<20;i++) {
      if(JSON.stringify(allocations((await current(path)).versions))===JSON.stringify(versions)) return;
      await new Promise(resolve=>setTimeout(resolve,3000));
    }
    throw Error(path+' allocation did not converge');
  }
  try {
    for(const entry of plan) {
      assert.equal((await current(entry.path)).id,entry.before.id,'Deployment changed before activation');
      attempted.push(entry);
      await activate(entry.path,entry.target);
    }
  } catch(error) {
    for(const entry of attempted.reverse()) {
      try {
        const active=await current(entry.path);
        const versions=allocations(active.versions);
        const previous=allocations(entry.before.versions);
        if(JSON.stringify(versions)===JSON.stringify(previous)) continue;
        assert.deepEqual(versions,entry.target,'Unrecognized concurrent deployment');
        await activate(entry.path,previous);
      } catch(rollbackError) {
        console.error(entry.path+' recovery needs operator verification: '+rollbackError.message);
      }
    }
    throw error;
  }
}
