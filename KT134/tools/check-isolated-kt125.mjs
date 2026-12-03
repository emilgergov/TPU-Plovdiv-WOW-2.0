#!/usr/bin/env node
import fs from 'node:fs';
const [p]=process.argv.slice(2);
if(!p){console.error('Usage: node check-isolation.mjs manifest.json');process.exit(2);}
const {production={},candidate={}}=JSON.parse(fs.readFileSync(p,'utf8'));
const errors=[];
const need=(b,msg)=>{if(!b)errors.push(msg)};
const id=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const origin=v=>{try{const u=new URL(v);return u.protocol==='https:'&&u.pathname==='/'&&!u.search&&!u.hash}catch{return false}};
need(candidate.kt125Worker&&candidate.kt125Worker!==production.kt125Worker,'Separate KT125 Worker required');
need(candidate.kt134Worker&&candidate.kt134Worker!==production.kt134Worker,'Separate KT134 Worker required');
need(candidate.kt125DbName!==production.kt125DbName&&id(candidate.kt125DbId)&&id(production.kt125DbId)&&candidate.kt125DbId!==production.kt125DbId,'Separate KT125 D1 UUID not proven');
need(origin(candidate.kt125Origin)&&candidate.kt125Origin!==production.kt125Origin,'Separate KT125 origin required');
need(candidate.kt125LocalEnabled===true&&candidate.kt126RegistryEnabled===true,'KT125 auth and registry must be enabled');
need(candidate.kt134Kt125Native===candidate.kt125Worker&&candidate.kt134Kt125IdentityRpc===candidate.kt125Worker,'Both KT125 bindings must point to test KT125');
need(candidate.kt134EgNative!==production.egWorker&&!!candidate.kt134EgNative,'Isolated EG Worker binding required');
need(candidate.kt125PasswordsTestObject!==production.kt125PasswordsObject&&!!candidate.kt125PasswordsTestObject,'Separate password DO required');
for(const [field,msg] of [['newTestAccountsOnly','Separate test users'],['outboundMailDisabled','No outbound email'],['productionClassicDisabled','No classic production access'],['versionPatchInstalled','Version patch installed'],['kt134WordBridgeInstalled','KT134 bridge installed'],['rollbackFilesCaptured','Rollback backup ready']])need(candidate[field]===true,msg);
need(candidate.productionDataImported===false,'Production data forbidden');
if(errors.length){console.error('FAIL\n'+errors.join('\n'));process.exit(1)}console.log('PASS: static configuration only, not a Cloudflare deploy test');
