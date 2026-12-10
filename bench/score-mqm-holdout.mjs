import {readFileSync} from 'node:fs';

const receipt=JSON.parse(readFileSync(new URL('./receipts/mqm-holdout.json',import.meta.url)));
const gold=new Map(receipt.labels.map(row=>[row.id,row.majorAccuracy]));
const workerFlags=new Set();
const seen=new Set();
const totals={tp:0,tn:0,fp:0,fn:0,unscored:0};
for(const run of receipt.runs){
  for(const id of run.ids){
    if(!gold.has(id) || seen.has(id)) throw Error('Unexpected or repeated segment ID '+id);
    seen.add(id);
  }
  let predictions;
  try {
    predictions=JSON.parse(run.answer?.replace(/^\x60\x60\x60json\s*|\s*\x60\x60\x60$/gi,''));
  } catch { /* Preserve unavailable and malformed answers as unscored. */ }
  if(run.status!=='completed' || !Array.isArray(predictions) ||
     new Set(predictions).size!==predictions.length || predictions.some(id=>!run.ids.includes(id))){
    totals.unscored+=run.ids.length;
    continue;
  }
  for(const id of run.ids){
    const flag=predictions.includes(id);
    if(flag) workerFlags.add(id);
    totals[(flag===gold.get(id)?'t':'f')+(flag?'p':'n')]++;
  }
}
if(seen.size!==gold.size)throw Error('Missing batch');
console.log(JSON.stringify(totals));

// Optional: compare digit runs without making a worker call. The sampler verifies the TSV hash.
if(process.argv[2]){
  const {execFileSync}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const sampler=fileURLToPath(new URL('./sample-mqm.mjs',import.meta.url));
  const sample=(...args)=>JSON.parse(execFileSync(process.execPath,[sampler,process.argv[2],'--expanded',...args],{encoding:'utf8'}));
  const keys=sample();
  if(JSON.stringify(keys)!==JSON.stringify(receipt.labels)) throw Error('Sample labels differ from the frozen run');
  if(totals.unscored) throw Error('Comparison requires a complete worker run');
  const digits=text=>(text.match(/[0-9]+/g)??[]).sort().join('|');
  const checked=sample('--inputs');
  const outcomes={digits:{tp:0,tn:0,fp:0,fn:0},either:{tp:0,tn:0,fp:0,fn:0}};
  const extra=[];
  for(const {id,source,target} of checked){
    const local=digits(source)!==digits(target);
    if(local && !workerFlags.has(id)) extra.push({id,majorAccuracy:gold.get(id)});
    for(const [method,flag] of [['digits',local],['either',local || workerFlags.has(id)]]){
      outcomes[method][(flag===gold.get(id)?'t':'f')+(flag?'p':'n')]++;
    }
  }
  console.log(JSON.stringify({outcomes,extra}));
}
