export async function discoverDocs({repository,query='',limit=3},request=fetch) {
  const repo=typeof repository==='string' && /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?$/.exec(repository)?.[1];
  if(!repo || repo.split('/').some(part=>part==='.' || part==='..')) throw Error('Expected a public GitHub repository URL');
  if(typeof query!=='string' || query.length>200 || !Number.isInteger(limit) || limit<1 || limit>10) throw Error('Invalid path query or result limit');
  const signal=AbortSignal.timeout(20000);
  async function get(path) {
    const response=await request('https://api.github.com/repos/'+repo+path,{signal,redirect:'error',credentials:'omit'});
    if(!response.ok) throw Error('GitHub repository lookup returned HTTP '+response.status);
    return response.json();
  }
  const head=await get('/commits/HEAD');
  const treeSha=head.commit?.tree?.sha;
  if(![head.sha,treeSha].every(sha=>typeof sha==='string' && /^[a-f\d]{40}$/i.test(sha))) throw Error('Invalid GitHub commit metadata');
  const listing=await get('/git/trees/'+treeSha+'?recursive=1');
  const terms=[...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
  const candidates=[];
  for(const {path,type,size,mode} of listing.tree) {
    if(type!=='blob' || !['100644','100755'].includes(mode) || size>512*1024 || !/\.(mdx?|rst|adoc|asciidoc|txt)$/i.test(path)) continue;
    const lower=path.toLowerCase();
    const name=lower.split('/').at(-1);
    if(!terms.every(term=>lower.includes(term))) continue;
    const score=terms.length ? terms.filter(term=>name.includes(term)).length : Number(/^readme\./.test(name));
    const url='https://github.com/'+repo+'/blob/'+head.sha+'/'+path.split('/').map(encodeURIComponent).join('/');
    if(url.length<=2048) candidates.push({path,url,score});
  }
  candidates.sort((a,b)=>b.score-a.score || a.path.length-b.path.length || a.path.localeCompare(b.path));
  return {commit:head.sha,truncated:listing.truncated,matchedPaths:candidates.length,documents:candidates.slice(0,limit).map(({path,url})=>({path,url}))};
}
