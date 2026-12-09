const standardRates={
 'gpt-6.2-astra':{input:8,cache:0.4,output:40,longInput:16,longCache:0.8,longOutput:60},
 'gpt-6.2-sol':{input:2,cache:0.1,output:10,longInput:4,longCache:0.2,longOutput:15}
};

export function comparisonFinance(commonHash,reports){
 const totals={};
 const requests=[];
 for(const report of reports){
  for(const event of report.events){
   const stage=(event.operation??event.stage).split(':')[0];
   const role=['preliminary','comparison'].includes(stage)?'reviewer':'author';
   const key=report.model+':'+role;
   const total=totals[key]??={model:report.model,role,requests:0,withoutUsage:0,priorRequests:0,
    inputTokens:0,cachedInputTokens:0,outputTokens:0,reasoningTokens:0,seconds:0,estimatedUsd:0,
    importedEstimatedUsd:0};
   total.requests++;
   if(event.imported)total.priorRequests++;
   total.seconds+=event.seconds??0;
   const row={model:report.model,role,operation:event.operation??event.stage,status:event.status??event.error??null,
    requestAt:event.requestAt??null,seconds:event.seconds??null,imported:!!event.imported,usage:event.usage,estimatedUsd:null};
   requests.push(row);
   if(!event.usage){total.withoutUsage++;continue;}
   const usage=event.usage;
   const input=usage.input_tokens??0,output=usage.output_tokens??0;
   const cached=usage.input_tokens_details?.cached_tokens??0;
   total.inputTokens+=input;
   total.cachedInputTokens+=cached;
   total.outputTokens+=output;
   total.reasoningTokens+=usage.output_tokens_details?.reasoning_tokens??0;
   const rate=standardRates[report.model];
   const long=input>272000;
   const cost=((input-cached)*(long?rate.longInput:rate.input)+cached*(long?rate.longCache:rate.cache)
     +output*(long?rate.longOutput:rate.output))/1e6;
   row.estimatedUsd=cost;
   total.estimatedUsd+=cost;
   if(event.imported)total.importedEstimatedUsd+=cost;
  }
 }
 return {
  schema:1,comparisonId:commonHash,currency:'USD',actualChargedUsd:null,
  estimateBasis:'Reference Standard rates, positive reported usage only. Compare against provider billing before treating as actual.',
  tariffSource:'https://github.com/sst/models.dev/tree/dev/providers/openai/models',
  totals:Object.values(totals),requests
 };
}

// Forecast the remaining run from the first Sol test and current cache telemetry.
export function solBudgetStatus(reference, events, completed, balance=9.30){
 const totals={spent:0,input:0,cached:0,remaining:0};
 for(const event of events){
  if(event.imported)continue;
  const usage=event.usage;
  if(!usage)continue;
  const input=usage.input_tokens??0;
  totals.input+=input;
  totals.cached+=usage.input_tokens_details?.cached_tokens??0;
 }
 const current=comparisonFinance('',[{model:'gpt-6.2-sol',events:events.filter(event=>!event.imported)}]);
 totals.spent=current.totals.reduce((sum,row)=>sum+row.estimatedUsd,0);
 const rate=standardRates['gpt-6.2-sol'];
 const cacheShare=totals.input>=100000?totals.cached/totals.input:null;
 for(const row of reference){
  if(row.model!=='gpt-6.2-sol'||row.imported||row.operation.startsWith('extraction:')||
     completed.has(row.operation)||!row.usage)continue;
  const input=row.usage.input_tokens??0;
  const priorCache=row.usage.input_tokens_details?.cached_tokens??0;
  const cached=cacheShare===null?priorCache:Math.min(priorCache,input*cacheShare);
  const long=input>272000;
  totals.remaining+=((input-cached)*(long?rate.longInput:rate.input)+cached*(long?rate.longCache:rate.cache)
   +(row.usage.output_tokens??0)*(long?rate.longOutput:rate.output))/1e6;
 }
 return {...totals,cacheShare,balance,projected:totals.spent+totals.remaining};
}
