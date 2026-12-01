import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverDocs} from './public-docs.mjs';

test('discovery uses the commit tree and returns readable, pinned documentation',async()=>{
  const commit='a'.repeat(40),tree='b'.repeat(40);
  const paths=['docs/topic #1.md','docs/topic.md','docs/topic.js','docs/topic.adoc','docs/topic.asciidoc','docs/unrelated.txt'];
  const blobs=paths.map(path=>({type:'blob',mode:'100644',size:12,path}));
  blobs.push({...blobs[1],size:524289},{...blobs[1],mode:'120000'});
  const request=async url=>{
    if(url.endsWith('/commits/HEAD')) return Response.json({sha:commit,commit:{tree:{sha:tree}}});
    assert.equal(url,'https://api.github.com/repos/org/repo/git/trees/'+tree+'?recursive=1');
    return Response.json({tree:blobs,truncated:true});
  };
  const result=await discoverDocs({repository:'https://github.com/org/repo',query:'DOCS Topic',limit:4},request);
  assert.equal(result.truncated,true);
  assert.equal(result.matchedPaths,4);
  assert.deepEqual(result.documents.map(doc=>doc.url),['topic.md','topic.adoc','topic%20%231.md','topic.asciidoc'].map(name=>'https://github.com/org/repo/blob/'+commit+'/docs/'+name));
});
