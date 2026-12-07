const encoder=new TextEncoder();

// The budget counts the value as it appears inside a JSON string.
export function* partitionReviewText(text,maxBytes=4096){
 let part='',bytes=0;
 for(const point of text){
  const size=encoder.encode(JSON.stringify(point)).length-2;
  if(bytes+size>maxBytes){yield part;part='';bytes=0;}
  part+=point;
  bytes+=size;
 }
 if(part)yield part;
}
