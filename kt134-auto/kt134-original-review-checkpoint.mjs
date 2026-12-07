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
async function openJournal(bucket,key){
 const existing=await bucket.get(key);
 const journal=existing?await existing.json():{};
 if(!journal||typeof journal!=='object'||Array.isArray(journal))
  throw failure('KT134_ORIGINAL_CHECKPOINT_INVALID');
 let etag=existing?.etag;
 return {journal,async write(id,receipt){
  journal[id]=receipt;
  const saved=await bucket.put(key,JSON.stringify(journal),{
   onlyIf:etag?{etagMatches:etag}:{etagDoesNotMatch:'*'},
   httpMetadata:{contentType:'application/json',cacheControl:'private, no-store'}
  });
  if(!saved)throw failure('KT134_ORIGINAL_CHECKPOINT_CHANGED');
  etag=saved.etag;
 }};
}

export async function openKt134OriginalReviewCheckpoint(bucket,caseId,revision){
 const suffix=caseId+'/'+encodeURIComponent(String(revision))+'.json';
 const {journal,write}=await openJournal(bucket,'kt134/original-review/v1/'+suffix);
 let mergeJournal;
 return {
  async merge({role,body,invoke,beforeInvoke}){
   mergeJournal??=await openJournal(bucket,'kt134/merge-review/v1/'+suffix);
   const id=await kt134ReviewDigest(new TextEncoder().encode(JSON.stringify(body)));
   const key=role+':'+id;
   if(Object.hasOwn(mergeJournal.journal,key))return mergeJournal.journal[key];
   beforeInvoke();
   const receipt=await invoke();
   if(receipt?.role===role&&receipt.inputSha256===id&&receipt.status==='reviewed'&&
      typeof receipt.findings==='string'&&receipt.findings.trim())
    await mergeJournal.write(key,{role,inputSha256:id,status:receipt.status,findings:receipt.findings});
   return receipt;
  },
  async review({identity,role,page,invoke,beforeInvoke}){
   const id=JSON.stringify([identity,page.documentId,page.pageNumber,role]);
   if(Object.hasOwn(journal,id)){
    if(!valid(journal[id],role,page))throw failure('KT134_ORIGINAL_CHECKPOINT_INVALID');
    return journal[id];
   }
   beforeInvoke();
   const receipt=await invoke({role,page});
   if(!valid(receipt,role,page))throw failure('EG_DOSSIER_REVIEW_INCOMPLETE');
   await write(id,{role,documentId:page.documentId,pageNumber:page.pageNumber,
    status:receipt.status,findings:receipt.findings});
   return journal[id];
  }
 };
}
