// Match each review result to the original page and the role that received it.
export async function reviewKt134OriginalDossier({pages,reviewPage}) {
 const author=[],reviewer=[];
 const seen=new Set();
 for await(const page of pages){
  if(typeof page?.documentId!=='string'||!page.documentId||
     !Number.isSafeInteger(page.pageNumber)||page.pageNumber<1)
   throw dossierError('EG_DOSSIER_PAGE_INVALID');
  const key=JSON.stringify([page.documentId,page.pageNumber]);
  if(seen.has(key))throw dossierError('EG_DOSSIER_PAGE_DUPLICATE');
  seen.add(key);
  for(const [role,results] of [['author',author],['reviewer',reviewer]]){
   const receipt=await reviewPage({role,page});
   if(receipt?.role!==role||receipt.documentId!==page.documentId||
      receipt.pageNumber!==page.pageNumber||!['reviewed','unreadable'].includes(receipt.status)||
      typeof receipt.findings!=='string'||!receipt.findings.trim())
    throw dossierError('EG_DOSSIER_REVIEW_INCOMPLETE');
   results.push({documentId:page.documentId,pageNumber:page.pageNumber,
    status:receipt.status,findings:receipt.findings});
  }
 }
 if(!seen.size)throw dossierError('EG_DOSSIER_EMPTY');
 return {author,reviewer};
}

function dossierError(code){return Object.assign(new Error(code),{code});}
