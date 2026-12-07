import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';

const base = 'https://api.cloudflare.com/client/v4/accounts/90df5489417e4b53179a852c446aeed1';
const workers = ['tpu-plovdiv-ai-author-v27', 'tpu-plovdiv-kt134-eg-test',
  'tpu-plovdiv-kt125-local-auth', 'kt133-tpu-plovdiv-kt125-local-auth', 'tpu-plovdiv-kt134-test'];
const directory = process.env.SNAPSHOT;
const headers = {Authorization: 'Bearer '+process.env.CF_TOKEN};
const digest = value => createHash('sha256').update(value).digest('hex');
async function request(path) {
  return fetch(base+path, {headers, signal: AbortSignal.timeout(90000)});
}
async function api(path) {
  const response = await request(path);
  const data = await response.json();
  assert.ok(response.ok && data.success, path+' HTTP '+response.status+' '+data.errors?.map(x => x.code));
  return data.result;
}
const deploy = async name => (await api('/workers/scripts/'+name+'/deployments')).deployments[0];
const before = await Promise.all(workers.map(deploy));
const snapshots = await Promise.all(workers.map(async (name, index) => {
  const path = '/workers/scripts/'+name;
  const settings = await api(path+'/settings');
  const deployment = before[index];
  const versions = [];
  for (const {version_id,percentage} of deployment.versions) {
    let source;
    let method = 'version';
    try {
      source = await api('/workers/workers/'+name+'/versions/'+version_id+'?include=modules');
      assert.ok(source.modules?.length && source.modules.every(m => typeof m.content_base64 === 'string'));
    } catch (error) {
      if (percentage !== 100) throw error;
      const response = await request(path);
      assert.ok(response.ok, name+' source HTTP '+response.status);
      const contentType = response.headers.get('content-type');
      assert.ok(contentType && !/^(application\/json|text\/html)/i.test(contentType));
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.ok(bytes.length > 0);
      method = 'active-script';
      source = {contentType, body: bytes.toString('base64')};
    }
    const hashes = source.modules?.map(m => ({module:m.name, sha256:digest(Buffer.from(m.content_base64,'base64'))}))
      ?? [{module:'HTTP response body', sha256:digest(Buffer.from(source.body,'base64'))}];
    versions.push({version_id,percentage,method,hashes});
    await writeFile(directory+'/'+name+'-'+version_id+'.json', JSON.stringify(source));
  }
  await writeFile(directory+'/'+name+'-settings.json', JSON.stringify(settings));
  const bindings = settings.bindings ?? [];
  return {name, deployment:deployment.id, versions, bindings:bindings
    .filter(x => ['d1','r2_bucket','kv_namespace','durable_object_namespace'].includes(x.type))
    .map(({name,type,id,bucket_name,namespace_id})=>({name,type,id,bucket_name,namespace_id}))};
}));
assert.deepEqual((await Promise.all(workers.map(deploy))).map(x=>x.id), before.map(x=>x.id));
const url = 'https://tpu-plovdiv-kt134-test.emilgergov.workers.dev/kt134/dashboard?preview=cinematic';
const response = await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(30000)});
assert.ok(response.status>=200 && response.status<400);
await response.body?.cancel();
const evidence = {captured:new Date().toISOString(), url,status:response.status, workers:snapshots};
await writeFile(directory+'/manifest.json', JSON.stringify(evidence,null,2));
