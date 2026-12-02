import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {communitySources,compareProviderLeads,refreshProviderLeads} from '../provider-sources.mjs';

const fixtureDir=process.argv[2] ?? fileURLToPath(new URL('./fixtures/provider-sources/',import.meta.url));
const home=await mkdtemp(join(tmpdir(),'minions-provider-comparison-'));
process.env.USERPROFILE=process.env.HOME=home;
const bytes=value=>Buffer.byteLength(JSON.stringify(value,null,2)+'\n');
try {
  const snapshots=[];
  for(const source of communitySources) {
    const filename=source.id+'.'+source.url.split('/').at(-1);
    const fixture=await readFile(join(fixtureDir,filename),'utf8');
    globalThis.fetch=async url=>{
      assert.equal(String(url),source.url);
      return new Response(fixture);
    };
    snapshots.push(await refreshProviderLeads(source.id));
  }
  globalThis.fetch=()=>{ throw Error('Comparison must use saved reports'); };
  const expected=new Map();
  for(const snapshot of snapshots) {
    for(const {curatedTerms,curatedTrainsOnData,...claim} of snapshot.rows) {
      const id=claim.catalogId ?? claim.provider;
      if(!expected.has(id)) expected.set(id,new Map());
      const rows=expected.get(id);
      if(!rows.has(snapshot.source.id)) rows.set(snapshot.source.id,[]);
      rows.get(snapshot.source.id).push(claim);
    }
  }
  const sizes=[];
  for(const [id,rows] of expected) {
    const report=await compareProviderLeads(id);
    assert.deepEqual(report.sources.map(s=>s.source),snapshots.map(s=>s.source.id));
    for(const source of report.sources) {
      const claims=rows.get(source.source) ?? [];
      assert.deepEqual(source.claims,claims,id);
      assert.equal(source.listing,claims.length?'listed':'absent_from_snapshot',id);
    }
    sizes.push(bytes(report));
  }
  sizes.sort((a,b)=>a-b);
  console.log(JSON.stringify({sourceRows:snapshots.map(s=>s.rows.length),providers:expected.size,
    allSourcesBytes:snapshots.reduce((sum,s)=>sum+bytes(s),0),smallest:sizes[0],
    largest:sizes.at(-1),allTargetedBytes:sizes.reduce((sum,n)=>sum+n,0)},null,2));
} finally {
  await rm(home,{recursive:true,force:true});
}
