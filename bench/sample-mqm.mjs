// Usage: node bench/sample-mqm.mjs <pinned TSV> [--inputs] [--expanded]
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const bytes=readFileSync(process.argv[2]);
const hash=value=>createHash('sha256').update(value).digest('hex');
if(hash(bytes)!=='22acb4d5cc4dc0d8f2683e9251c179c917ae8589d71b1945d755c46d88d345e3') throw Error('Unexpected MQM dataset version');
const groups=new Map();
for(const line of bytes.toString('utf8').split(/\r?\n/).slice(1)){
  const cols=line.split('\t');
  if(cols.length!==9) continue;
  const [system,doc,,seg,rater,source,target,category,severity]=cols;
  const key=[system,doc,seg].join('/');
  const clean=s=>s.replace(/<\/?v>/gi,'');
  if(!groups.has(key)) groups.set(key,{key,source:clean(source),target:clean(target),ratings:new Map()});
  const g=groups.get(key);
  if(clean(source)!==g.source || clean(target)!==g.target) g.inconsistent=true;
  if(!g.ratings.has(rater)) g.ratings.set(rater,[]);
  g.ratings.get(rater).push([category.toLowerCase(),severity.toLowerCase()]);
}
const expanded=process.argv.includes('--expanded');
const perClass=expanded?48:6;
const auditDigits=process.argv.includes('--audit-digits');
const digitRuns=text=>(text.match(/[0-9]+/g)??[]).sort().join('|');
const audit={segments:0,tp:0,tn:0,fp:0,fn:0,withDigits:0};
const selected=[], used=new Set(), counts=[0,0];
if(expanded){
  const pilot=JSON.parse(readFileSync(new URL('./receipts/wmt-mqm-ende-review.json',import.meta.url)));
  for(const row of pilot.gold) used.add(groups.get(row.key).source);
}
for(const g of [...groups.values()].sort((a,b)=>hash(a.key).localeCompare(hash(b.key)))){
  if(g.inconsistent || used.has(g.source) || /[<>]/.test(g.source+g.target) || Math.max(g.source.length,g.target.length)>(expanded || auditDigits?360:180) || g.ratings.size<3) continue;
  const ratings=[...g.ratings.values()];
  const clean=ratings.every(list=>list.every(([c])=>c==='no-error'));
  const error=ratings.every(list=>list.some(([c,s])=>c.startsWith('accuracy/') && s==='major'));
  if(!clean && !error) continue;
  if(auditDigits){
    used.add(g.source);
    const flag=digitRuns(g.source)!==digitRuns(g.target);
    audit[(flag===error?'t':'f')+(flag?'p':'n')]++;
    audit.segments++;
    if(/[0-9]/.test(g.source+g.target))audit.withDigits++;
    continue;
  }
  const k=Number(error);
  if(counts[k]===perClass) continue;
  counts[k]++;
  used.add(g.source);
  selected.push({id:selected.length+1,key:g.key,majorAccuracy:error,source:g.source,target:g.target});
  if(selected.length===2*perClass) break;
}
if(expanded){
  selected.sort((a,b)=>hash('presentation:'+a.key).localeCompare(hash('presentation:'+b.key)));
  selected.forEach((row,i)=>{row.id=i+1;});
}
if(auditDigits){console.log(JSON.stringify(audit));process.exit(0);}
if(selected.length!==2*perClass) throw Error('Incomplete balanced sample '+counts);
console.log(JSON.stringify(process.argv.includes('--inputs')?selected.map(({id,source,target})=>({id,source,target})):selected.map(({id,key,majorAccuracy})=>({id,key,majorAccuracy}))));
