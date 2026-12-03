const fs=require('node:fs');
const [kt134,kt125,acceptedOrigin]=process.argv.slice(2);
if(!kt134||!kt125||!acceptedOrigin){console.error('Usage: node check_contract.cjs KT134.js KT125.js https://configured-kt125-local-origin');process.exit(2);}
const a=fs.readFileSync(kt134,'utf8'),b=fs.readFileSync(kt125,'utf8');
const checks={
'KT134 has native Word storage':/wordRegistryStore:\s*createKt134WordRegistryBridge/.test(a),
'KT134 uses requested server-side version':/['"]X-Document-Version['"]\s*:\s*['"]auto['"]/.test(a),
'KT134 checks case revision readback':/KT134_DRAFT_STALE_AFTER_CASE_UPDATE/.test(a),
'KT125 recognizes server-side version':/documentVersion\s*===\s*['"]auto['"]/.test(b),
'KT125 returns case revision in receipt':/SELECT artifact_id,filename,case_revision,document_version/.test(b),
'KT125 validates configured POST Origin':/request\.headers\.get\(['"]Origin['"]\)\s*!==\s*config\.origin/.test(b)
};
const m=a.match(/var nativeOrigin2\s*=\s*['"]([^'"]+)['"]/);
checks['KT134 bound KT125 native origin found']=!!m;
checks['KT125 POST origin matches bridge Origin']=!!m&&m[1]===acceptedOrigin;
let n=0;for(const [k,v] of Object.entries(checks)){console.log((v?'PASS':'FAIL')+' '+k);if(!v)n++;}
console.log(n?'BLOCKED ('+n+' failed)':'STATIC GATE PASS (not a live deployment test)');process.exit(n?1:0);
