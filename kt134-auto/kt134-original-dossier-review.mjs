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
   const receipt=await reviewPage({role,page:{...page,pageCount:document.pageCount}});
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

// Keep each text request comfortably inside the provider context even for
// punctuation-heavy CSV/JSON and multibyte Bulgarian text.
export const ORIGINAL_TEXT_PART_BYTES=16*1024;
export const originalTextMediaTypes=new Set(['text/plain','text/markdown','application/json','text/csv']);

function* originalTextParts(bytes){
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 for(let start=0;start<bytes.length;){
  let end=Math.min(start+ORIGINAL_TEXT_PART_BYTES,bytes.length);
  // A continuation byte belongs to the code point in the next part.
  while(end<bytes.length&&(bytes[end]&0xc0)===0x80)end--;
  if(end<=start)throw dossierError('KT134_ORIGINAL_TEXT_ENCODING_INVALID');
  const part=bytes.subarray(start,end);
  try{decoder.decode(part)}catch{throw dossierError('KT134_ORIGINAL_TEXT_ENCODING_INVALID');}
  yield part;
  start=end;
 }
}

async function reviewWorkbook({document,readWorkbook,reviewPage}){
 const {sourceId,entryIndex,filename,bytes}=document;
 const documentId=JSON.stringify([sourceId,entryIndex??null,filename]);
 const workbook=readWorkbook(bytes,{type:'array',dense:true,cellFormula:true,cellText:true});
 const encoder=new TextEncoder();
 const batches=[];
 const maxBatchBytes=256*1024;
 for(const sheetName of workbook.SheetNames){
  const sheet=workbook.Sheets[sheetName];
  let rows=[];
  let size=encoder.encode(JSON.stringify({sheet:sheetName,rows:[]})).length;
  function flush(){
   batches.push(encoder.encode(JSON.stringify({sheet:sheetName,rows})));
   rows=[];
   size=encoder.encode(JSON.stringify({sheet:sheetName,rows:[]})).length;
  }
  const firstBatch=batches.length;
  for(const [rowIndex,row] of (sheet['!data']||[]).entries()){
   if(!row)continue;
   let cells=[];
   function queueCells(){
    if(!cells.length)return;
    const record={row:rowIndex+1,cells};
    const bytes=encoder.encode(JSON.stringify(record)).length+1;
    if(rows.length&&size+bytes>maxBatchBytes)flush();
    rows.push(record);
    size+=bytes;
    cells=[];
   }
   let rowBytes=0;
   for(const [columnIndex,cell] of row.entries()){
    if(!cell)continue;
    const record={column:columnIndex+1,value:cell.v,display:cell.w,formula:cell.f};
    const bytes=encoder.encode(JSON.stringify(record)).length+1;
    if(cells.length&&rowBytes+bytes>maxBatchBytes/2){
     queueCells();
     rowBytes=0;
    }
    cells.push(record);
    rowBytes+=bytes;
   }
   queueCells();
  }
  if(rows.length||batches.length===firstBatch)flush();
 }
 const parts=batches.flatMap(bytes=>[...originalTextParts(bytes)]);
 return reviewKt134OriginalDossier({
  inventory:[{documentId,pageCount:parts.length}],
  pages:parts.map((bytes,index)=>({documentId,filename,pageNumber:index+1,
   contentType:'text/plain',textPart:true,bytes})),
  reviewPage
 });
}

export async function reviewKt134Original({document,PDFDocument,readWorkbook,decodeRaster,reviewPage}){
 const extension=document.filename.split('.').pop().toLowerCase();
 if(['xls','xlsx'].includes(extension)){
  if(typeof readWorkbook!=='function')throw dossierError('KT134_EXCEL_READER_UNAVAILABLE');
  return reviewWorkbook({document,readWorkbook,reviewPage});
 }
 if(['bmp','tif','tiff'].includes(extension)){
  if(typeof decodeRaster!=='function')throw dossierError('KT134_RASTER_READER_UNAVAILABLE');
  const {sourceId,entryIndex,filename,bytes}=document;
  const documentId=JSON.stringify([sourceId,entryIndex??null,filename]);
  const raster=decodeRaster(bytes,extension);
  async function* pages(){
   for(let index=0;index<raster.pageCount;index++){
    yield {documentId,filename,pageNumber:index+1,contentType:'image/png',
     bytes:raster.readPage(index)};
   }
  }
  return reviewKt134OriginalDossier({
   inventory:[{documentId,pageCount:raster.pageCount}],pages:pages(),reviewPage
  });
 }
 if(!Object.hasOwn(originalReviewTypes,extension))
  throw dossierError('KT134_ORIGINAL_FORMAT_REVIEW_UNAVAILABLE');
 if(extension==='pdf')return reviewKt134PdfOriginal({document,PDFDocument,reviewPage});
 const {sourceId,entryIndex,filename,bytes}=document;
 const documentId=JSON.stringify([sourceId,entryIndex??null,filename]);
 if(originalTextMediaTypes.has(originalReviewTypes[extension])){
  // Validate the full byte sequence before sending any portion to either role.
  // The iterator retains views of the original bytes instead of copying them.
  let pageCount=0;
  for(const part of originalTextParts(bytes))pageCount++;
  function* pages(){
   let pageNumber=0;
   for(const part of originalTextParts(bytes))
    yield {documentId,filename,pageNumber:++pageNumber,bytes:part,contentType:originalReviewTypes[extension],textPart:true};
  }
  return reviewKt134OriginalDossier({inventory:[{documentId,pageCount}],pages:pages(),reviewPage});
 }
 return reviewKt134OriginalDossier({
  inventory:[{documentId,pageCount:1}],
  pages:[{documentId,filename,pageNumber:1,bytes,contentType:originalReviewTypes[extension]}],
  reviewPage
 });
}
