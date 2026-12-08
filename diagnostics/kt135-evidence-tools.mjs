import {createHash} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

const legalRoot=new URL('../cloudflare/ai-author-v27/src/legal-v11/',import.meta.url);
const piRoot=new URL('../v26-test/gis-data/pi-master/browser-index/',import.meta.url);
const replay=new URL('./kt135-replay-gis.mjs',import.meta.url);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const normalize=text=>text.normalize('NFC').toLocaleLowerCase('bg-BG');
const schema=(name,description,properties)=>({
 type:'function',name,description,strict:true,parameters:{
  type:'object',properties,required:Object.keys(properties),additionalProperties:false
 }
});
const string={type:'string'};
const offset={type:'integer',minimum:0};
const ids={type:'array',items:string};

export async function makeEvidenceTools({directory,originals,gis}){
 const legal=new Map();
 for(const file of (await readdir(legalRoot)).filter(f=>f.endsWith('.mjs')).sort()){
  const entry=await import(new URL(file,legalRoot));
  const bytes=gunzipSync(Buffer.from(entry.gzipBase64,'base64'));
  if(hash(bytes)!==entry.cleanedSHA256)throw Error('MASTER V11 hash mismatch');
  legal.set(file.replace(/\.mjs$/,''),{path:entry.archiveEntry,sha256:entry.cleanedSHA256,
    text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)});
 }
 const piManifest=JSON.parse(await readFile(new URL('manifest.json',piRoot),'utf8'));
 if(piManifest.status!=='VERIFIED')throw Error('PI MASTER manifest not verified');
 const pi=new Map();
 const pinned=new Map(gis.parcels.map(parcel=>[parcel.id,parcel]));
 const legalIndex=[...legal].map(([id,e])=>({id,path:e.path,sha256:e.sha256,characters:e.text.length}));
 const tools=[
  schema('search_master','Търси буквален израз в пълния проверен архив V11. Следващ курсор дава останалите съвпадения.',{query:string,offset}),
  schema('read_master','Прочети непрекъсната порция от точното съдържание на документ от MASTER V11 по ID и отместване.',{id:string,offset}),
  schema('lookup_pi','Справка по точни кадастрални идентификатори в проверените сегменти на ПИ MASTER.',{ids}),
  schema('verify_gis','Проверка по съществуващия V26/KT12 върху фиксирани GIS MASTER източници. Връща удостовереното или конкретната липса.',{ids}),
  schema('read_original','Повторен прочит на оригинална порция по индекс от originalIndex.',{index:offset})
 ];
 let toolNumber=0;
 async function execute(name,args){
  if(name==='read_original'){
   const item=originals[args.index];
   if(!item)return {status:'not_found'};
   return [{type:'input_text',text:JSON.stringify({document:item.doc,locator:item.locator})},item.content];
  }
  if(name==='read_master'){
   const entry=legal.get(args.id);
   if(!entry)return {status:'not_found'};
   const end=Math.min(entry.text.length,args.offset+12000);
   return {id:args.id,path:entry.path,sha256:entry.sha256,offset:args.offset,text:entry.text.slice(args.offset,end),
     next:end<entry.text.length?end:null};
  }
  if(name==='search_master'){
   const term=normalize(args.query.trim());
   if(!term)return {status:'empty_query'};
   const hits=[];
   for(const [id,entry] of legal){
    const text=normalize(entry.text);
    for(let i=text.indexOf(term);i!==-1;i=text.indexOf(term,i+term.length))
     hits.push({id,offset:i,excerpt:entry.text.slice(Math.max(0,i-100),i+term.length+150)});
   }
   const end=args.offset+20;
   return {count:hits.length,hits:hits.slice(args.offset,end),next:end<hits.length?end:null};
  }
  if(name==='lookup_pi'||name==='verify_gis'){
   const requested=[...new Set(args.ids)];
   const result=[];
   for(const id of requested){
    if(!/^\d{5}\.\d+\.\d+$/.test(id)){result.push({id,status:'invalid_id'});continue;}
    if(name==='verify_gis'){
     if(pinned.has(id)&&typeof pinned.get(id).outsideArchivedZones==='boolean'){
      const {geometry,...record}=pinned.get(id);
      result.push({...record,geometryPresent:geometry.features.length>0,source:'frozen V26 GIS MASTER and KT12 overlay'});
     }else{
      const output=join(directory,'gis-query-'+(++toolNumber)+'.json');
      try{
       execFileSync(process.execPath,[replay.pathname,join(directory,'turf.js'),output,id],{stdio:'ignore',timeout:60000});
       const data=JSON.parse(await readFile(output,'utf8'));
       const {geometry,...record}=data.parcels[0];
       result.push({...record,geometryPresent:geometry.features.length>0,gisMasterVersion:data.gisMasterVersion,sources:data.sources});
      }catch{result.push({id,status:'not_verified'});}
     }
    }else{
     const part=id.slice(0,2);
     if(!pi.has(part)){
      const meta=piManifest.parts.find(x=>x.file==='pi-master-'+part+'.json.gz');
      if(!meta){pi.set(part,new Map());}
      else{
       const bytes=await readFile(new URL(meta.file,piRoot));
       if(hash(bytes)!==meta.sha256)throw Error('PI MASTER shard hash mismatch');
       const rows=JSON.parse(gunzipSync(bytes));
       if(rows.length!==meta.records)throw Error('PI MASTER shard count mismatch');
       pi.set(part,new Map(rows.map(x=>[x.cadnum,x])));
      }
     }
     result.push(pi.get(part).get(id)??{id,status:'not_found'});
    }
   }
   return {results:result};
  }
  return {status:'unknown_tool'};
 }
 return {legalIndex,originalIndex:originals.map(({doc,locator},index)=>({index,id:doc.id,locator})),tools,execute};
}
