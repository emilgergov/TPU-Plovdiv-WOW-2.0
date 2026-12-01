// Match each review result to the original page and the role that received it.
export async function reviewKt134OriginalDossier({inventory,pages,reviewPage}) {
 const author=[],reviewer=[];
 const expected=new Map();
 for(const document of inventory||[]){
  if(typeof document?.documentId!=='string'||!document.documentId||
     !Number.isSafeInteger(document.pageCount)||document.pageCount<1||
     expected.has(document.documentId))
   throw dossierError('EG_DOSSIER_INVENTORY_INVALID');
  expected.set(document.documentId,{pageCount:document.pageCount,reviewed:0});
 }
 if(!expected.size)throw dossierError('EG_DOSSIER_EMPTY');
 const seen=new Set();
 for await(const page of pages){
  if(typeof page?.documentId!=='string'||!page.documentId||
     !Number.isSafeInteger(page.pageNumber)||page.pageNumber<1)
   throw dossierError('EG_DOSSIER_PAGE_INVALID');
  const document=expected.get(page.documentId);
  if(!document||page.pageNumber>document.pageCount)
   throw dossierError('EG_DOSSIER_PAGE_NOT_IN_INVENTORY');
  const key=JSON.stringify([page.documentId,page.pageNumber]);
  if(seen.has(key))throw dossierError('EG_DOSSIER_PAGE_DUPLICATE');
  seen.add(key);
  document.reviewed++;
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
 for(const document of expected.values()){
  if(document.reviewed!==document.pageCount)
   throw dossierError('EG_DOSSIER_REVIEW_INCOMPLETE');
 }
 return {author,reviewer};
}

function dossierError(code){return Object.assign(new Error(code),{code});}


// Preserve the original page content, including vector drawings and scanned images.
export async function reviewKt134PdfOriginal({document, PDFDocument, reviewPage}) {
 const {sourceId, entryIndex, filename, bytes}=document;
 const documentId=JSON.stringify([sourceId,entryIndex??null,filename]);
 const pdf=await PDFDocument.load(bytes);
 const pageCount=pdf.getPageCount();
 async function* pages(){
  for(let index=0;index<pageCount;index++){
   const single=await PDFDocument.create();
   const [page]=await single.copyPages(pdf,[index]);
   single.addPage(page);
   yield {documentId,filename,pageNumber:index+1,bytes:await single.save()};
  }
 }
 return reviewKt134OriginalDossier({inventory:[{documentId,pageCount}],pages:pages(),reviewPage});
}

export const originalReviewTypes=Object.freeze({
 pdf:'application/pdf',doc:'application/msword',
 docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 txt:'text/plain',md:'text/markdown',json:'application/json',csv:'text/csv',
 jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'
});

async function reviewWorkbook({document,readWorkbook,reviewPage}){
 const {sourceId,entryIndex,filename,bytes}=document;
 const documentId=JSON.stringify([sourceId,entryIndex??null,filename]);
 const workbook=readWorkbook(bytes,{type:'array',dense:true,cellFormula:true,cellText:true});
 const sheets=workbook.SheetNames;
 const encoder=new TextEncoder();
 return reviewKt134OriginalDossier({
  inventory:[{documentId,pageCount:sheets.length}],
  pages:(function*(){
   for(const [index,sheetName] of sheets.entries()){
    const sheet=workbook.Sheets[sheetName];
    const rows=[];
    for(const [rowIndex,row] of (sheet['!data']||[]).entries()){
     if(!row)continue;
     const cells=[];
     for(const [columnIndex,cell] of row.entries()){
      if(cell)cells.push({column:columnIndex+1,value:cell.v,display:cell.w,formula:cell.f});
     }
     if(cells.length)rows.push({row:rowIndex+1,cells});
    }
    yield {documentId,filename,pageNumber:index+1,contentType:'text/plain',
     bytes:encoder.encode(JSON.stringify({sheet:sheetName,rows}))};
   }
  })(),
  reviewPage
 });
}

export async function reviewKt134Original({document,PDFDocument,readWorkbook,reviewPage}){
 const extension=document.filename.split('.').pop().toLowerCase();
 if(['xls','xlsx'].includes(extension)){
  if(typeof readWorkbook!=='function')throw dossierError('KT134_EXCEL_READER_UNAVAILABLE');
  return reviewWorkbook({document,readWorkbook,reviewPage});
 }
 if(!Object.hasOwn(originalReviewTypes,extension))
  throw dossierError('KT134_ORIGINAL_FORMAT_REVIEW_UNAVAILABLE');
 if(extension==='pdf')return reviewKt134PdfOriginal({document,PDFDocument,reviewPage});
 const {sourceId,entryIndex,filename,bytes}=document;
 const documentId=JSON.stringify([sourceId,entryIndex??null,filename]);
 return reviewKt134OriginalDossier({
  inventory:[{documentId,pageCount:1}],
  pages:[{documentId,filename,pageNumber:1,bytes,contentType:originalReviewTypes[extension]}],
  reviewPage
 });
}
