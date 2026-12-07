const failure=code=>Object.assign(new Error(code),{code});

export async function kt134ReviewDigest(bytes){
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  byte=>byte.toString(16).padStart(2,'0')).join('');
}

function valid(receipt,role,page){
 return receipt?.role===role&&receipt.documentId===page.documentId&&
  receipt.pageNumber===page.pageNumber&&['reviewed','unreadable'].includes(receipt.status)&&
  typeof receipt.findings==='string'&&receipt.findings.trim();
}

// The caller must complete native KT125 authorization before opening the journal.
export async function openKt134OriginalReviewCheckpoint(bucket,caseId,revision){
 const key='kt134/original-review/v1/'+caseId+'/'+encodeURIComponent(String(revision))+'.json';
 const existing=await bucket.get(key);
 const journal=existing?await existing.json():{};
 if(!journal||typeof journal!=='object'||Array.isArray(journal))
  throw failure('KT134_ORIGINAL_CHECKPOINT_INVALID');
 let etag=existing?.etag;
 return {
  async review({identity,role,page,invoke,beforeInvoke}){
   const id=JSON.stringify([identity,page.documentId,page.pageNumber,role]);
   if(Object.hasOwn(journal,id)){
    if(!valid(journal[id],role,page))throw failure('KT134_ORIGINAL_CHECKPOINT_INVALID');
    return journal[id];
   }
   beforeInvoke();
   const receipt=await invoke({role,page});
   if(!valid(receipt,role,page))throw failure('EG_DOSSIER_REVIEW_INCOMPLETE');
   journal[id]={role,documentId:page.documentId,pageNumber:page.pageNumber,
    status:receipt.status,findings:receipt.findings};
   const saved=await bucket.put(key,JSON.stringify(journal),{
    onlyIf:etag?{etagMatches:etag}:{etagDoesNotMatch:'*'},
    httpMetadata:{contentType:'application/json',cacheControl:'private, no-store'}
   });
   if(!saved)throw failure('KT134_ORIGINAL_CHECKPOINT_CHANGED');
   etag=saved.etag;
   return journal[id];
  }
 };
}
