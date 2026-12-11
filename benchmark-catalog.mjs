import {readFile,stat} from 'node:fs/promises';
const {files:packageFiles}=JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8'));
const benchmarkUri='sidekick://benchmarks';
const receiptPrefix=benchmarkUri+'/receipts/';
export const manualPrefix=benchmarkUri+'/manual/';
const readmePrefix=benchmarkUri+'/readme/';
const pilotReceipts=new Set(['pilot.json','build-log-pilot.json','codex-retry-edit-pilot.json','retry-delay-pilot.json','retry-edit-pilot.json']);
const receiptFiles=new Map(packageFiles.filter(file=>pilotReceipts.has(file) || /^bench\/receipts\/[\w.-]+\.json$/.test(file))
  .map(file=>[receiptPrefix+file.split('/').pop(),file]));
const replayPrefix=benchmarkUri+'/replays/';
const replayFiles=new Map(packageFiles.filter(file=>/^bench\/[\w.-]+\.(?:mjs|py|ps1|sql)$/.test(file))
  .map(file=>[replayPrefix+file.slice('bench/'.length),file]));
const sourcePrefix=benchmarkUri+'/sources/';
const quotaSources=new Set(['bench/fixtures/provider-sources/mnfst.data.json','bench/fixtures/provider-sources/sources.json']);
const sourceFiles=new Map(packageFiles.filter(file=>quotaSources.has(file) || /^bench\/fixtures\/[\w.-]+\.(?:mjs|txt|xml)$/.test(file) ||
  /^demo\/[\w.-]+\.(?:log|cjs|xml)$/.test(file) || file==='scripts/Summarize-Benchmark.mjs').map(file=>[sourcePrefix+encodeURIComponent(file),file]));
export const artifactUris=new Map([...replayFiles,...receiptFiles,...sourceFiles].map(([uri,path])=>[path,uri]));
export async function benchmarkSourceLine(uri) {
  const match = /^(.*)\/line\/([1-9]\d*)$/.exec(uri);
  const file = match && sourceFiles.get(match[1]);
  if (!file) return null;
  const line = Number(match[2]);
  if (!Number.isSafeInteger(line)) return null;
  const text = await readFile(new URL('./'+file,import.meta.url),'utf8');
  const rows = text.split(/\r\n|\r|\n/);
  if (rows.at(-1) === '') rows.pop();
  return rows[line-1] ?? null;
}

export function linkedUris(text, files) {
  const uris = new Set();
  for (const [,uri] of text.matchAll(/\]\(([^)]+)\)/g)) {
    if (files.has(uri)) uris.add(uri);
  }
  return [...uris];
}

export function topicReceiptUris(topic) {
  return linkedUris(topic.text,receiptFiles);
}

function markdownSections(document,maxDepth=3) {
  const headings=[];
  let fence='';
  for(const match of document.matchAll(/^ {0,3}(?:(`{3,}|~{3,})|(#{2,4})[ \t]+)([^\r\n]*)/gm)) {
    const marker=match[1];
    const rest=match[3];
    if(marker) {
      if(fence) {
        if(marker[0]===fence[0] && marker.length>=fence.length && !rest.trim()) fence='';
      } else if(marker[0]==='~' || !rest.includes('`')) {
        fence=marker;
      }
    } else if(!fence && rest.trim() && match[2].length<=maxDepth) {
      headings.push({title:rest.trimEnd().replace(/[ \t]+#+$/, '').trim(),index:match.index});
    }
  }
  return headings.map((heading,index)=>{
    return {title:heading.title,markdown:document.slice(heading.index,headings[index+1]?.index).trim()};
  });
}
function markdownFragment(title) {
  return title.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu,'').replace(/ /g,'-');
}

function topicId(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
}
// Keep combining marks attached to the letter or number they qualify.
const benchmarkWords = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
export function sectionSearchFields(title,markdown) {
  const lowerTitle=title.toLowerCase().normalize('NFC');
  const lowerMarkdown=markdown.toLowerCase();
  return {lowerTitle,lowerMarkdown,searchMarkdown:lowerMarkdown.normalize('NFC'),
    titleWords:new Set(lowerTitle.match(benchmarkWords))};
}
const benchmarkPath=new URL('./BENCHMARK.md',import.meta.url);
let benchmarkCache;
// Cache word hits for each loaded snapshot. Custom section lists are scanned directly.
const snapshotWordHits=new WeakMap();
function catalogReadError(error) {
  if(error.code!=='ENOENT') throw error;
  throw Object.assign(new Error('BENCHMARK.md is missing. Restore it from this Minions version or reinstall the package.'),
    {code:'BENCHMARK_CATALOG_MISSING'});
}
async function benchmarkSnapshot() {
  const {dev,ino,size,mtimeNs,ctimeNs}=await stat(benchmarkPath,{bigint:true}).catch(catalogReadError);
  const signature=[dev,ino,size,mtimeNs,ctimeNs].join('/');
  if(benchmarkCache?.signature===signature) return benchmarkCache.pending;
  const pending=loadBenchmarkSnapshot();
  benchmarkCache={signature,pending};
  try {
    return await pending;
  } catch(error) {
    if(benchmarkCache?.pending===pending) benchmarkCache=undefined;
    throw error;
  }
}
async function benchmarkSections() {
  return (await benchmarkSnapshot()).sections;
}
function mentionedArtifactLinks(markdown, text) {
  const artifactLinks=new Set();
  for(const match of markdown.matchAll(/(?:^|[\s`"'(\[])((?:bench\/(?:receipts\/|fixtures\/)?|scripts\/)[\w.-]+\.(?:mjs|py|ps1|sql|json|txt|xml))(?=$|[\s`"',;:)\]]|\.(?=\s|$))/gm)) {
    const file=match[1], artifact=artifactUris.get(file);
    if(artifact && !text.includes(']('+artifact+')')) artifactLinks.add('['+file.split('/').pop()+']('+artifact+')');
  }
  return artifactLinks.size ? '\n\n'+[...artifactLinks].map(link=>'- '+link).join('\n') : '';
}

async function loadBenchmarkSnapshot() {
  const document=await readFile(benchmarkPath,'utf8').catch(catalogReadError);
  const topics=markdownSections(document).flatMap(parent=>{
    const uri=benchmarkUri+'/topics/'+topicId(parent.title);
    const children=markdownSections(parent.markdown,4).slice(1).map(child=>({...child,uri:uri+'/'+topicId(child.title)}));
    const subtopics=children.map(({title,uri})=>({title,uri}));
    return [{...parent,uri,subtopics}, ...children];
  });
  // A Markdown fragment identifies a heading in the complete report. MCP serves each topic separately.
  const fragments=new Map();
  for(const {title,uri} of topics) {
    const fragment=markdownFragment(title);
    if(!fragments.has(fragment)) fragments.set(fragment,uri);
  }
  const sections=topics.map(({title,markdown,uri,subtopics=[]})=>{
    let text=markdown
      .replace(/\]\(README\.md#([a-z0-9-]+)\)/g,(_,id)=>']('+readmePrefix+id+')')
      .replace(/\]\(#([\w-]+)\)/g,(link,id)=>fragments.has(id)?']('+fragments.get(id)+')':link)
      .replace(/\]\(([\w./-]+)\)/g,(link,file)=>artifactUris.has(file)?']('+artifactUris.get(file)+')':link);
    const links=subtopics.map(child=>'- ['+child.title+']('+child.uri+')');
    const navigation=links.length ? '\n\nSubtopics\n\n'+links.join('\n') : '';
    text+=navigation+mentionedArtifactLinks(markdown, text);
    const overviewText = navigation ? benchmarkOverview({navigation, text}, true) : undefined;
    const overview = navigation ? {
      uri: uri.replace('/topics/', '/topic-overview/'),
      resourceBytes: Buffer.byteLength(overviewText),
      receiptCount: linkedUris(overviewText, receiptFiles).length,
      replayCount: linkedUris(overviewText, replayFiles).length
    } : undefined;
    const fields=sectionSearchFields(title,markdown);
    return {title,uri,text,overview,resourceBytes:Buffer.byteLength(text),receiptCount:linkedUris(text,receiptFiles).length,
      replayCount:linkedUris(text,replayFiles).length,markdown,navigation,...fields,bodyWords:new Set(fields.searchMarkdown.match(benchmarkWords))};
  });
  snapshotWordHits.set(sections,new Map());
  return {sections,fragments};
}

export function benchmarkChildren(sections, topic) {
  const prefix = topic.uri + '/';
  return sections.filter(child => child.uri.startsWith(prefix))
    .map(child => ({id:child.uri.slice(prefix.length), resourceBytes:child.resourceBytes}));
}

export function benchmarkPage(rows, value) {
  const page = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(page)) throw Error('Expected a positive page number');
  const start = (page - 1) * 10;
  return {total: rows.length, items: rows.slice(start, start + 10), nextPage: start + 10 < rows.length ? page + 1 : null};
}

export function nestedTopicUri(sections, target) {
  const short = /^sidekick:\/\/benchmarks\/topics\/([a-z0-9-]+)$/.exec(target);
  if (!short) return null;
  const matches = sections.filter(section => section.uri !== target && section.uri.endsWith('/'+short[1]));
  return matches.length === 1 ? matches[0].uri : null;
}

export function benchmarkOverview(topic, resource = false) {
  const markdown = resource ? topic.text : topic.markdown;
  if (!topic.navigation) return markdown;
  const intro = markdownSections(markdown, 4)[0].markdown;
  return intro + topic.navigation + (resource ? mentionedArtifactLinks(intro, intro) : '');
}

export async function readBenchmarkTopic(target) {
  const {sections,fragments} = await benchmarkSnapshot();
  const anchor = /^(?:BENCHMARK\.md)?#([^#]+)$/.exec(target);
  const uri = anchor ? fragments.get(anchor[1]) : target;
  return sections.find(section => section.uri === uri);
}

export async function manualSectionText(id) {
  const document=await readFile(new URL('./docs/MANUAL.md',import.meta.url),'utf8');
  const section=markdownSections(document,4).find(row=>topicId(row.title)===id);
  if(!section) return null;
  return section.markdown.replace(/\]\(\.\.\/README\.md#([a-z0-9-]+)\)/g,(_,target)=>']('+readmePrefix+target+')');
}

export async function readmeSectionText(id) {
  const document=await readFile(new URL('./README.md',import.meta.url),'utf8');
  const sections=markdownSections(document,4);
  const section=sections.find(row=>topicId(row.title)===id) ?? sections.find(row=>markdownFragment(row.title)===id);
  if(!section) return null;
  let text=section.markdown.replace(/\]\(#([a-z0-9-]+)\)/g,(_,target)=>']('+readmePrefix+target+')');
  if(text.includes('](BENCHMARK.md')) {
    const {fragments}=await benchmarkSnapshot();
    text=text.replace(/\]\(BENCHMARK\.md(?:#([\w-]+))?\)/g,(link,fragment)=>{
      const uri=fragment ? fragments.get(fragment) : benchmarkUri;
      return uri ? ']('+uri+')' : link;
    });
  }
  if(text.includes('](skills/free-sidekick/REFERENCE.md#')) {
    const entries=(await referenceSections()).flatMap(section=>[section,...section.subsections]);
    const byHeading=new Map(entries.map(entry=>[topicId(entry.title),entry.uri]));
    text=text.replace(/\]\(skills\/free-sidekick\/REFERENCE\.md#([a-z0-9-]+)\)/g,
      (link,id)=>byHeading.has(id)?']('+byHeading.get(id)+')':link);
  }
  return text
    .replace(/\[Line (\d+)\]\(([\w./-]+)#L\1\)/g,(link,line,file)=>{
      const uri=artifactUris.get(file);
      return sourceFiles.has(uri) ? '[Line '+line+']('+uri+'/line/'+line+')' : link;
    })
    .replace(/\]\(docs\/MANUAL\.md#([a-z0-9-]+)\)/g,(_,target)=>']('+manualPrefix+target+')')
    .replace(/\]\(skills\/free-sidekick\/(SKILL|MODELS|REFERENCE)\.md\)/g,'](skill://free-sidekick/$1.md)')
    .replace(/\]\(([\w./-]+)\)/g,(link,file)=>artifactUris.has(file)?']('+artifactUris.get(file)+')':link);
}

export function findBenchmarks(sections, phrase) {
  const literal = phrase.trim().toLowerCase();
  if (!literal || literal.length > 512) throw new Error('Expected a search phrase of 1 to 512 characters');
  return sections.filter(section => section.lowerMarkdown.includes(literal) || section.text.toLowerCase().includes(literal));
}

const questionWords=new Set('a an the did do does is are was were has have how why when what which can could should my our we i to for of in on at get got and or it this that'.split(' '));
export function suggestBenchmarks(sections,question,{requireReceipts=false,requireReplays=false}={}) {
  const phrase=question.trim().toLowerCase().normalize('NFC');
  const terms=phrase.match(benchmarkWords);
  if(!terms || question.length>512) throw Error('Expected a question of up to 512 characters.');
  const words=[...new Set(terms)].filter(word=>!questionWords.has(word));
  const scores=new Map();
  const wordHits=snapshotWordHits.get(sections);
  for(const word of words) {
    let hits=wordHits?.get(word);
    if(!hits) {
      hits=sections.filter(section=>section.bodyWords.has(word));
      if(hits.length) wordHits?.set(word,hits);
    }
    const weight=Math.log((sections.length+1)/(hits.length+1));
    if(!weight) continue;
    for(const section of hits) {
      if((requireReceipts && !section.receiptCount) || (requireReplays && !section.replayCount)) continue;
      let row=scores.get(section);
      if(!row) {
        row={section,matched:[],score:0,exact:section.title.toLowerCase().normalize('NFC')===phrase};
        scores.set(section,row);
      }
      row.matched.push(word);
      row.score+=weight*(section.titleWords.has(word)?3:1);
    }
  }
  return [...scores.values()]
    .sort((a,b)=>Number(b.exact)-Number(a.exact) || b.score-a.score || a.section.uri.localeCompare(b.section.uri)).slice(0,5)
    .map(({section:{uri,title,resourceBytes,receiptCount,replayCount,overview},matched})=>({
      uri,title,matched,resourceBytes,receiptCount,replayCount,...(overview ? {overview} : {})
    }));
}

export function matchingBenchmarks(sections,query,related,{wholeWordsOnly=false}={}) {
  const terms=query.toLowerCase().normalize('NFC').match(benchmarkWords);
  if(!terms || query.length>512) throw new Error('Expected search words in a query of up to 512 characters.');
  const words=[...new Set(terms)];
  const matches=[];
  for(const section of sections) {
    const title=section.lowerTitle;
    const searchable=related ? section.searchMarkdown : title;
    if(wholeWordsOnly) {
      const tokens=related ? section.bodyWords : section.titleWords;
      if(!words.every(word=>tokens.has(word))) continue;
    } else if(!words.every(word=>searchable.includes(word))) continue;
    matches.push({uri:section.uri,title:section.title,
      titleMatches:words.filter(word=>title.includes(word)).length,
      wholeWords:words.filter(word=>section.titleWords.has(word)).length});
  }
  matches.sort((a,b)=>b.titleMatches-a.titleMatches || b.wholeWords-a.wholeWords);
  return matches;
}

export {benchmarkUri, readmePrefix, receiptPrefix, receiptFiles, replayPrefix, replayFiles, sourcePrefix, sourceFiles, markdownSections, topicId, benchmarkSections};

let referenceCache;
export async function referenceSections() {
  const document=await readFile(new URL('./skills/free-sidekick/REFERENCE.md',import.meta.url),'utf8');
  if(referenceCache?.document===document) return referenceCache.sections;
  const sections=markdownSections(document,2).map(({title,markdown})=>{
    const uri='sidekick://reference/'+topicId(title);
    const subsections=markdownSections(markdown).slice(1).map(child=>({
      title:child.title,uri:uri+'/'+topicId(child.title),markdown:child.markdown
    }));
    return {title,uri,markdown,subsections};
  });
  referenceCache={document,sections};
  return sections;
}

export function searchReference(sections,query,related) {
  const phrase=query.trim().normalize('NFC').toLowerCase();
  if(!phrase || phrase.length>512) throw Error('Expected a search phrase of 1 to 512 characters');
  // Match each nested workflow independently of its parent and siblings.
  let index=referenceCache?.sections===sections && referenceCache.searchIndex;
  if(!index) {
    const sizes=new Map();
    const parts=sections.flatMap(section=>{
      sizes.set(section.uri,Buffer.byteLength(section.markdown));
      for(const child of section.subsections) sizes.set(child.uri,Buffer.byteLength(child.markdown));
      return [{...markdownSections(section.markdown)[0],uri:section.uri},...section.subsections];
    });
    const indexed=parts.map(part=>({...part,...sectionSearchFields(part.title,part.markdown),
      literalMarkdown:part.markdown.normalize('NFC').toLowerCase()}));
    index={indexed,sizes};
    if(referenceCache?.sections===sections) referenceCache.searchIndex=index;
  }
  const {indexed,sizes}=index;
  let matches;
  if(related) {
    const ranked=matchingBenchmarks(indexed,phrase,true);
    const exact=part=>part.title.trim().normalize('NFC').toLowerCase()===phrase;
    matches=[...ranked.filter(exact),...ranked.filter(part=>!exact(part))].slice(0,10);
  } else {
    matches=indexed.filter(part=>part.literalMarkdown.includes(phrase));
  }
  return matches.map(({title,uri})=>({title,uri,resourceBytes:sizes.get(uri)}));
}
