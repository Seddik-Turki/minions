// Recorded public free-tier lists used by the provider-sources feature. These checks run offline against the
// pinned fixtures in bench/fixtures/provider-sources/ and guard what the adapters may rely on: provenance,
// licenses, structure, freshness markers and the known disagreements with Minions' own provider records.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';

// Node 22.0 exposes fetch as a lazy accessor. Initialize its writable value for mock.method.
globalThis.fetch = globalThis.fetch;

const dir = new URL('./bench/fixtures/provider-sources/', import.meta.url);
const read = name => readFileSync(new URL(name, dir));
const manifest = JSON.parse(read('sources.json'));
const data = id => JSON.parse(read(manifest.sources.find(s => s.id === id).file));
const ours = JSON.parse(readFileSync(new URL('./providers.json', import.meta.url), 'utf8'));

test('every recorded source is pinned to a commit, hashed and accompanied by its license', () => {
  assert.equal(manifest.sources.length, 3);
  const listed = new Set(['sources.json']);
  for (const source of manifest.sources) {
    assert.match(source.repository, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/, source.id);
    assert.match(source.commit, /^[0-9a-f]{40}$/, source.id);
    assert.ok(!Number.isNaN(Date.parse(source.committedAt)), source.id);
    assert.equal(createHash('sha256').update(read(source.file)).digest('hex'), source.sha256, source.file + ' changed after recording');
    const license = read(source.licenseFile).toString('utf8');
    if (source.license === 'MIT') assert.match(license, /^MIT License\s/, source.id);
    else if (source.license === 'CC0-1.0') assert.match(license, /^Creative Commons Legal Code\s[\s\S]*CC0 1\.0 Universal/, source.id);
    else assert.fail('unexpected license ' + source.license);
    for (const field of ['freshness', 'structure', 'omission']) assert.ok(source[field]?.length > 20, source.id + ' ' + field);
    listed.add(source.file).add(source.licenseFile);
  }
  assert.deepEqual(readdirSync(dir).sort(), [...listed].sort(), 'every fixture file is described in sources.json');
  assert.ok(manifest.unreachable.some(r => r.id.startsWith('cheahjs') && /404/.test(r.result)), 'the dated HTTP 404 stays on record');
});

test('free-llm-api-hub keeps per-provider verification dates and marks unconfirmed values as unverified', () => {
  const hub = data('free-llm-api-hub');
  assert.equal(hub.providers.length, 9);
  assert.match(hub.last_verified_note, /"?unverified"?/);
  for (const provider of hub.providers) {
    assert.match(provider.id, /^[a-z0-9-]+$/);
    assert.match(provider.last_verified, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok([true, false, 'unverified'].includes(provider.card_required), provider.id + ' card_required');
    assert.ok(Array.isArray(provider.models) && provider.models.every(m => typeof m.id === 'string'), provider.id);
    assert.ok(provider.sources.every(url => url.startsWith('https://')), provider.id);
  }
  // Mixed types are real: an adapter must map the string to unknown, never to true or false.
  const cards = new Set(hub.providers.map(p => typeof p.card_required));
  assert.deepEqual([...cards].sort(), ['boolean', 'string']);
  // All dates equal the single day of commits: the list is stale as of the recording.
  assert.deepEqual([...new Set(hub.providers.map(p => p.last_verified))], ['2026-09-25']);
});

test('mnfst data.json lists per-model rate limits as free text and publishes no number as an em dash', () => {
  const mnfst = data('mnfst');
  assert.match(mnfst.lastUpdated, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(mnfst.providers.length, 16);
  assert.deepEqual([...new Set(mnfst.providers.map(p => p.category))].sort(), ['inference_provider', 'provider_api']);
  const limits = mnfst.providers.flatMap(p => p.models.map(m => m.rateLimit));
  assert.ok(limits.every(limit => typeof limit === 'string' && limit.length > 0));
  assert.ok(limits.includes('—'), 'an em dash marks an unpublished limit');
  assert.ok(mnfst.footnotes.every(note => Number.isInteger(note.id) && typeof note.text === 'string'));
  const referenced = mnfst.providers.map(p => p.footnoteRef).filter(ref => ref !== null && ref !== undefined);
  assert.ok(referenced.every(ref => mnfst.footnotes.some(note => note.id === ref)), 'every footnote reference resolves');
});

test('open-free-llm-api status.json carries catalog dates and a summary consistent with its rows', () => {
  const status = data('open-free-llm-api');
  assert.equal(status.catalog_updated_at, '2026-12-01');
  assert.equal(status.providers.length, status.summary.total_providers);
  assert.equal(status.providers.reduce((sum, p) => sum + p.free_models_count, 0), status.summary.total_free_models);
  const byStatus = status.providers.reduce((counts, p) => ({...counts, [p.status]: (counts[p.status] ?? 0) + 1}), {});
  assert.equal(byStatus.Operational ?? 0, status.summary.operational);
  // Real rows an adapter must tolerate: an empty base URL and a slug that is not URL-safe.
  assert.deepEqual(status.providers.filter(p => !p.base_url).map(p => p.slug).sort(), ['cline', 'perch-ai']);
  assert.deepEqual(status.providers.filter(p => !/^[a-z0-9-]+$/.test(p.slug)).map(p => p.slug), ['grok-(xai)']);
  assert.ok(status.providers.every(p => !p.base_url || p.base_url.startsWith('https://')));
});

test('the recorded conflicts with Minions provider records are present in both places', () => {
  const lookup = {
    'free-llm-api-hub': (provider) => data('free-llm-api-hub').providers.find(p => p.id.includes(provider === 'gemini' ? 'google' : provider)),
    mnfst: (provider) => data('mnfst').providers.find(p => p.name.toLowerCase().includes(provider)),
    'open-free-llm-api': (provider) => data('open-free-llm-api').providers.find(p => p.slug.includes(provider === 'gemini' ? 'google' : provider))
  };
  assert.equal(manifest.expectedConflicts.length, 4);
  for (const conflict of manifest.expectedConflicts) {
    const row = lookup[conflict.source](conflict.provider);
    assert.ok(row, conflict.provider + ' is listed by ' + conflict.source);
    const text = JSON.stringify(row);
    const fragment = {mistral: '$10 observed on a Free account', groq: '200,000 TPD', gemini: '500 RPD', nvidia: '40 RPM'}[conflict.provider];
    assert.ok(text.includes(fragment), conflict.provider + ': ' + fragment);
    assert.ok(ours.some(p => p.id === conflict.provider), conflict.provider + ' is a Minions provider');
  }
  // Compare the recorded claims as of the fixture date; later official catalog updates are expected.
  assert.match(manifest.expectedConflicts.find(c => c.provider === 'groq').minions, /no tokens-per-day figure/);
  // And where Minions' own observation differs: Mistral's free plan served only Codestral.
  assert.match(manifest.expectedConflicts.find(c => c.provider === 'mistral').minions, /only Codestral/);
});

// ---- Adapter contract (provider-sources.mjs, agreed with Codex in CL-SOURCES-3) ----
// parseProviderSource(sourceId, document) takes parsed JSON and returns one row per provider, with `models` as a
// list of IDs and `modelLimits` as {model, rateLimit} pairs. diffProviderSources(previousRows, currentRows)
// returns {added, removedFromSource, changed}; changed entries carry {provider, fields, before, after}.
const adapter = () => import('./provider-sources.mjs');
const rowsFor = async id => (await adapter()).parseProviderSource(id, data(id));
const providerNamed = (rows, re) => rows.find(row => re.test(String(row.provider)));

test('each source parses to one row per provider with model IDs and their limits', async () => {
  for (const [id, count] of [['mnfst', 16], ['free-llm-api-hub', 9], ['open-free-llm-api', 23]]) {
    const rows = await rowsFor(id);
    assert.equal(rows.length, count, id);
    for (const row of rows) {
      assert.equal(typeof row.provider, 'string', id);
      assert.ok(row.provider.length > 0, id);
      assert.ok(Array.isArray(row.models) && row.models.every(model => typeof model === 'string' && model.length > 0), id + ' ' + row.provider);
      assert.ok(Array.isArray(row.modelLimits), id + ' ' + row.provider);
      for (const limit of row.modelLimits) {
        assert.ok(row.models.includes(limit.model), id + ': a limit names a listed model');
        assert.ok(limit.rateLimit === null || (typeof limit.rateLimit === 'string' && limit.rateLimit.length > 0));
      }
    }
    assert.equal(new Set(rows.map(row => row.provider)).size, count, id + ' providers are distinct');
  }
});

test('mnfst rows keep the published Groq limits and never pass an em dash through as a limit', async () => {
  const rows = await rowsFor('mnfst');
  const groq = providerNamed(rows, /groq/i);
  assert.deepEqual(groq.models, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b']);
  assert.ok(groq.modelLimits.every(limit => limit.rateLimit === '30 RPM, 1,000 RPD, 8,000 TPM, 200,000 TPD'));
  assert.deepEqual(providerNamed(rows, /llm7/i).modelLimits, [
    {model:'codestral-latest',rateLimit:null},
    {model:'gpt-oss:20b',rateLimit:null},
  ]);
  const unpublished = rows.flatMap(row => row.modelLimits).filter(limit => /^[—-]$/.test(limit.rateLimit ?? ''));
  assert.deepEqual(unpublished, [], 'an em dash means no published limit, so it becomes null');
});

test('context claims retain tier qualifiers and ignore inventory groups without a model ID',async()=>{
  const {parseProviderSource,diffProviderSources}=await adapter();
  const doc=data('mnfst');
  const item=doc.providers[0];
  item.models=[{id:'example',context:'128K (8K on free)'},{id:'unknown',context:'Not published'},
    {id:null,name:'group',context:'1M'}];
  const parse=()=>parseProviderSource('mnfst',doc).find(row=>row.models.includes('example'));
  const old=parse();
  assert.deepEqual(old.listedModelContexts,{example:'128K (8K on free)'});
  const legacy={...old};
  delete legacy.listedModelContexts;
  assert.deepEqual(diffProviderSources([legacy],[old]).changed,[]);
  item.models[0].name='Example display name';
  const renamed=parse();
  assert.deepEqual(renamed.listedModelNames,{example:'Example display name'});
  assert.deepEqual(diffProviderSources([old],[renamed]).changed[0].fields,['listedModelNames']);
  const {listedModelNames,...beforeNameTracking}=old;
  assert.deepEqual(diffProviderSources([beforeNameTracking],[renamed]).changed,[]);
  delete item.models[0].name;
  item.models[0].context='131K (65K on free)';
  const [change]=diffProviderSources([old],[parse()]).changed;
  assert.deepEqual(change.fields,['listedModelContexts']);
  assert.equal(change.after.listedModelContexts.example,'131K (65K on free)');
  item.models[0].modality='Text + Image';
  item.models[0].maxOutput='32K (free) / 40K (paid)';
  const capabilities=parse();
  assert.deepEqual(capabilities.listedModelModalities,{example:'Text + Image'});
  assert.deepEqual(capabilities.listedModelOutputLimits,{example:'32K (free) / 40K (paid)'});
  delete legacy.listedModelModalities;
  delete legacy.listedModelOutputLimits;
  assert.deepEqual(diffProviderSources([legacy],[capabilities]).changed,[]);
});

test('legacy quota placeholders stay quiet while published and withdrawn limits still change',async()=>{
  const {diffProviderSources}=await adapter();
  const legacy={provider:'example',modelLimits:[{model:'a',rateLimit:'Not published'},{model:'b',rateLimit:'5 RPM'}]};
  const baseline={...legacy,modelLimits:[{model:'a',rateLimit:null},{model:'b',rateLimit:'5 RPM'}]};
  assert.deepEqual(diffProviderSources([legacy],[baseline]).changed,[]);
  const next={...baseline,modelLimits:[{model:'a',rateLimit:'20 RPM'},{model:'b',rateLimit:null}]};
  const [change]=diffProviderSources([legacy],[next]).changed;
  assert.deepEqual(change.before.modelLimits,baseline.modelLimits);
  assert.deepEqual(change.after.modelLimits,next.modelLimits);
  assert.equal(legacy.modelLimits[0].rateLimit,'Not published');
});

test('listed API addresses establish a baseline and later report replacements',async()=>{
  const row=providerNamed(await rowsFor('mnfst'),/aion/i);
  assert.equal(row.listedApiBaseUrl,'https://api.aionlabs.ai/v1');
  assert.equal(new URL(row.listedProviderUrl).protocol,'https:');
  const {diffProviderSources}=await adapter();
  const legacy={...row};
  delete legacy.listedApiBaseUrl;
  delete legacy.listedProviderUrl;
  assert.deepEqual(diffProviderSources([legacy],[row]).changed,[]);
  const next={...row,listedApiBaseUrl:'https://example.org/v2'};
  const [change]=diffProviderSources([row],[next]).changed;
  assert.deepEqual(change.fields,['listedApiBaseUrl']);
  assert.deepEqual(change.before,{listedApiBaseUrl:row.listedApiBaseUrl});
  assert.deepEqual(change.after,{listedApiBaseUrl:next.listedApiBaseUrl});
});

test('group quota leads keep their source label and establish a baseline for older snapshots', async () => {
  const rows=await rowsFor('mnfst');
  const row=providerNamed(rows,/modelscope/i);
  assert.deepEqual(row.groupLimits,[{label:'+ API-Inference-enabled models',rateLimit:'Dynamic quotas + dynamic concurrency'}]);
  assert.ok(!row.models.includes(row.groupLimits[0].label));
  assert.deepEqual(providerNamed(rows,/nvidia/i).groupLimits,[]);
  const {diffProviderSources}=await adapter();
  const legacy={...row};
  delete legacy.groupLimits;
  assert.deepEqual(diffProviderSources([legacy],[row]).changed,[]);
  const removed=diffProviderSources([row],[{...row,groupLimits:[]}]).changed;
  assert.deepEqual(removed,[{provider:row.provider,fields:['groupLimits'],before:{groupLimits:row.groupLimits},after:{groupLimits:[]}}]);
});

test('free-llm-api-hub and open-free-llm-api rows parse their real quirks without inventing data', async () => {
  const hub = await rowsFor('free-llm-api-hub');
  assert.deepEqual(providerNamed(hub, /groq/i).models, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b']);
  const open = await rowsFor('open-free-llm-api');
  const hubGroq=providerNamed(hub,/groq/i), openGroq=providerNamed(open,/groq/i);
  assert.equal(hubGroq.listedResponsesApi,true);
  assert.match(hubGroq.sourceClaim,/previous_response_id/);
  assert.equal(providerNamed(hub,/cloudflare/i).listedResponsesApi,'partial');
  assert.equal(providerNamed(hub,/cerebras/i).listedResponsesApi,'unverified');
  const {parseProviderSource}=await adapter();
  const document=data('free-llm-api-hub');
  const groq=document.providers.find(row=>row.id==='groq');
  assert.equal(hubGroq.listedLimitsUrl,'https://console.groq.com/docs/rate-limits');
  assert.ok(hubGroq.listedEvidenceUrls.includes('https://console.groq.com/docs/responses-api'));
  groq.sources=['https://example.org/docs','https://EXAMPLE.org/docs','https://example.org/?token=example',null];
  groq.limits.detail_url='http://example.org/rates';
  const edited=providerNamed(parseProviderSource('free-llm-api-hub',document),/^groq$/);
  assert.deepEqual(edited.listedEvidenceUrls,['https://example.org/docs']);
  assert.equal(edited.listedLimitsUrl,null);
  for(const [raw,expected] of [[false,false],['false',null],[undefined,null]]) {
    groq.supports_responses_api=raw;
    assert.equal(providerNamed(parseProviderSource('free-llm-api-hub',document),/^groq$/).listedResponsesApi,expected);
  }
  assert.deepEqual(hubGroq.listedProtocols,['openai-chat']);
  assert.deepEqual(openGroq.listedProtocols,['OpenAI Chat Completions','OpenAI Responses']);
  assert.match(providerNamed(open,/^cline$/i).listedProtocols[0],/CLI\/IDE only/);
  assert.equal(hubGroq.listedSignupUrl,'https://console.groq.com/keys');
  assert.equal(openGroq.listedKeyUrl,hubGroq.listedSignupUrl);
  assert.equal(hubGroq.listedApiBaseUrl,'https://api.groq.com/openai/v1');
  assert.equal(openGroq.listedApiBaseUrl,hubGroq.listedApiBaseUrl);
  for(const row of open.filter(row=>['cline','perch-ai'].includes(row.provider))) {
    assert.equal(row.listedApiBaseUrl,null);
    assert.equal(row.listedKeyUrl,null);
  }
  // status.json lists counts, not model IDs, so its rows carry no invented models.
  assert.ok(open.every(row => row.models.length === 0 && row.modelLimits.length === 0));
  assert.ok(providerNamed(open, /grok|xai/i), 'a slug that is not URL-safe still parses');
  assert.ok(providerNamed(open, /cline/i) && providerNamed(open, /perch/i), 'rows without a base URL are kept');
});

test('unknown sources and malformed documents are rejected, and inputs are not mutated', async () => {
  const {parseProviderSource} = await adapter();
  assert.throws(() => parseProviderSource('cheahjs-free-llm-api-resources', {}), /source/i);
  for (const id of ['mnfst', 'free-llm-api-hub', 'open-free-llm-api']) {
    assert.throws(() => parseProviderSource(id, {providers: 'not a list'}), undefined, id);
    assert.throws(() => parseProviderSource(id, null), undefined, id);
    const document = data(id);
    const before = JSON.stringify(document);
    parseProviderSource(id, document);
    assert.equal(JSON.stringify(document), before, id + ' document unchanged');
  }
});

test('named IDs accepted from either inventory round-trip as exact resource segments',async()=>{
  const {parseProviderSource,validListedModel}=await adapter();
  for(const source of ['mnfst','free-llm-api-hub']) {
    const doc=data(source);
    for(const id of ['bad id','x'.repeat(513),'\u0000','\ud800','\udfff']) {
      doc.providers[0].models[0].id=id;
      assert.equal(validListedModel(id),false);
      assert.throws(()=>parseProviderSource(source,doc),{code:'invalid_model_id',pointer:'/providers/0/models/0/id'});
    }
    for(const id of ['x'.repeat(512),'org/模型-😀:free','literal%2F','a#?b']) {
      doc.providers[0].models[0].id=id;
      assert.equal(validListedModel(id),true);
      const rows=parseProviderSource(source,doc);
      assert.ok(rows.some(row=>row.models.includes(decodeURIComponent(encodeURIComponent(id)))));
    }
  }
});

test('the diff separates additions, removals from a source and changed limits', async () => {
  const {diffProviderSources} = await adapter();
  const rows = await rowsFor('mnfst');
  assert.deepEqual(diffProviderSources(rows, structuredClone(rows)), {added: [], removedFromSource: [], changed: []});
  const groq = providerNamed(rows, /groq/i);
  const withoutGroq = rows.filter(row => row !== groq);
  const removed = diffProviderSources(rows, withoutGroq);
  assert.deepEqual(removed.removedFromSource, [groq.provider]);
  assert.deepEqual(removed.removedProviderModels,[{provider:groq.provider,models:groq.models}]);
  assert.equal(diffProviderSources([{provider:'counts-only',models:[],listedModelCount:12}],[]).removedProviderModels,undefined);
  assert.deepEqual([removed.added, removed.changed], [[], []]);
  assert.deepEqual(diffProviderSources(withoutGroq, rows).added, [groq.provider]);
  const tightened = rows.map(row => ({...row, sourceUpdatedAt: '2026-12-02'}));
  assert.deepEqual(diffProviderSources(rows, tightened).changed, [], 'a catalog date alone changes no provider listing');
  const target = providerNamed(tightened, /groq/i);
  target.modelLimits = target.modelLimits.map(limit => ({...limit, rateLimit: '30 RPM, 1,000 RPD, 6,000 TPM, 100,000 TPD'}));
  const {changed} = diffProviderSources(rows, tightened);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].provider, groq.provider);
  assert.deepEqual(changed[0].fields, ['modelLimits']);
  assert.notDeepEqual(changed[0].before, changed[0].after);
  const snapshot = JSON.stringify(rows);
  diffProviderSources(rows, tightened);
  assert.equal(JSON.stringify(rows), snapshot, 'the diff does not mutate its inputs');
});

test('exact model lookup distinguishes outcomes from a single historical provider account', async () => {
  const {findModelLeads}=await adapter();
  for(const [model,outcome] of [
    ['gpt-6-luna:free','tool_round_trip'],['deepseek-v4.1-flash:free','tool_round_trip'],
    ['ergo-1.0:free','arithmetic_only'],['gpt-6-luna-decisions:free','listed_only'],
    ['clef','access_denied'],['clef:free','access_denied'],
  ]) {
    const {accountObservations}=await findModelLeads(model);
    const observation=accountObservations.find(row=>row.provider==='experiential');
    assert.equal(observation.outcome,outcome);
    assert.match(observation.scope,/One card-verified Free organization/);
    assert.equal(observation.dossierUri,'sidekick://providers/research/experiential');
  }
  for(const other of ['gpt-6-luna','GPT-6-LUNA:free','clef-flash']) {
    assert.equal((await findModelLeads(other)).accountObservations,undefined);
  }
});

test('Agnes trial listings keep image generation separate from chat tool evidence', async () => {
  const {findModelLeads}=await adapter();
  for(const version of ['2.0','2.1','2.5']) {
    const result=await findModelLeads('agnes-image-'+version+'-flash');
    const lead=result.documentedLeads.find(row=>row.provider==='agnes-ai');
    assert.equal(lead.purpose,'image_generation');
    assert.equal(lead.status,'research_only');
    assert.equal(lead.source,'https://wiki.agnes-ai.com/en/docs/pricing.md');
    assert.equal(result.harnessObservations,undefined);
  }
  const {documentedLeads:[chat]}=await findModelLeads('agnes-3.0-flash');
  assert.equal(chat.purpose,'chat');
  assert.match(chat.source,/agnes-30-flash/);
});

test('anonymous trial outcome and reason belong to the exact tested model', async () => {
  const {findModelLeads}=await adapter();
  const observations=async model=>(await findModelLeads(model)).accountObservations ?? [];
  const [incomplete]=await observations('scaledown/toolcall:free');
  assert.equal(incomplete.provider,'kilo-gateway');
  assert.equal(incomplete.outcome,'incomplete_tool_round_trip');
  assert.match(incomplete.reason,/null message content on turn two/);
  assert.match(incomplete.scope,/no API key/);
  const [completed]=await observations('recursive/flint-v1.1:free');
  assert.equal(completed.outcome,'tool_round_trip');
  assert.equal(completed.reason,undefined);
  assert.equal(completed.reportedCost,0);
  assert.deepEqual([completed.inputTokens,completed.outputTokens],[287,58]);
  assert.deepEqual([incomplete.inputTokens,incomplete.outputTokens],[262,256]);
  const {harnessObservations:[trial],documentedLeads:[lead]}=await findModelLeads('recursive/flint-v1.1:free');
  assert.equal(lead.status,'research_only');
  assert.equal(trial.provider,'kilo-gateway');
  assert.match(trial.scope,/test-only anonymous route/);
  assert.equal(trial.inputTokens,1947);
  assert.equal(trial.outputTokens,394);
  assert.equal(trial.reportedCost,null);
  assert.match(trial.costNote,/unknown/);
  for(const other of ['recursive/flint-v1.1','scaledown/toolcall:free']) {
    assert.equal((await findModelLeads(other)).harnessObservations,undefined);
  }
  assert.deepEqual(await observations('scaledown/toolcall'),[]);
});

// Recorded 2026-12-03 from https://free-llm.com/catalog.json (MIT, schema v2).
// Raw SHA-256 af628e348408866f0a2592b1d3bb0a0b0eadf50fdca16fc296aeb8bb2dc9984a.
// The fixture keeps the inspected public fields only and omits anonymous_key and unrelated metadata.
test('free-llm.com catalog yields previously unknown providers without inferring missing tool IDs', async () => {
  const doc=JSON.parse(readFileSync(new URL('./bench/fixtures/free-llm-com.catalog.json',import.meta.url),'utf8'));
  const {parseProviderSource}=await adapter();
  const rows=parseProviderSource('free-llm-com',doc);
  assert.equal(rows.length,85);
  assert.equal(rows.find(row=>row.provider==='zro').catalogId,'zro');
  assert.ok(rows.some(row=>row.catalogId===null));
  assert.deepEqual(rows.find(row=>row.provider==='amd-token-lab').models,[]);
  assert.throws(()=>parseProviderSource('free-llm-com',{...doc,schema_version:3}));
});

test('missing and withheld addresses keep endpoint scope unknown across a snapshot upgrade',async ()=>{
  const {parseProviderSource,diffProviderSources}=await adapter();
  const row=url=>parseProviderSource('free-llm-com',{
    schema_version:2,updated_at:'2026-12-03',provider_count:1,model_count:0,
    providers:[{slug:'sample',models:[],base_url:url}],
  })[0];
  const unknown=row(null);
  for(const url of [undefined,'','invalid','http://example.test/api','https://example.test/api?key=redacted']) {
    assert.equal(row(url).listedLoopbackEndpoint,null);
    assert.equal(row(url).listedApiBaseUrl,null);
  }
  const local=row('http://localhost:8000');
  const hosted=row('https://example.test/api');
  assert.equal(local.listedLoopbackEndpoint,true);
  assert.equal(hosted.listedLoopbackEndpoint,false);
  const changes=(before,after)=>diffProviderSources([before],[after]).changed;
  assert.deepEqual(changes({...unknown,listedLoopbackEndpoint:false},unknown),[]);
  for(const url of ['https://[::ffff:127.0.0.1]', 'http://[::ffff:7fff:ffff]/v1']) {
    assert.equal(row(url).listedLoopbackEndpoint,true);
    assert.equal(row(url).listedApiBaseUrl,null);
    assert.deepEqual(changes({...hosted,listedApiBaseUrl:new URL(url).href},row(url)),[]);
  }
  assert.equal(row('https://[::ffff:128.0.0.1]').listedLoopbackEndpoint,false);
  assert.equal(changes(local,unknown)[0].after.listedLoopbackEndpoint,null);
  assert.equal(changes(unknown,hosted)[0].before.listedLoopbackEndpoint,null);
});

test('free-llm.com keeps a quota moving between source fields visible across refreshes', async () => {
  const {parseProviderSource,diffProviderSources}=await adapter();
  const row=(rate,daily)=>parseProviderSource('free-llm-com',{
    schema_version:2,updated_at:'2026-12-03',provider_count:1,model_count:0,
    providers:[{slug:'example',models:[],rate_limit:rate,daily_limit:daily}],
  })[0];
  const before=row('See provider','Not published');
  const after=row('Not published','See provider');
  assert.equal(before.quota,after.quota);
  const [delta]=diffProviderSources([before],[after]).changed;
  assert.deepEqual(delta.fields,['listedQuotaFields']);
  assert.deepEqual(delta.after.listedQuotaFields,{rateLimit:null,dailyLimit:'See provider'});
  const {listedQuotaFields,...legacy}=before;
  assert.deepEqual(diffProviderSources([legacy],[before]).changed,[]);
});

test('first signup observation after upgrade preserves genuine card and signup changes', async () => {
  const {diffProviderSources}=await adapter();
  const row={provider:'example',cardRequired:null,listedSignupRequirement:'registration'};
  const legacy={provider:'example',cardRequired:null};
  const changes=(before,after)=>diffProviderSources([before],[after]).changed;
  assert.deepEqual(changes(legacy,row),[]);
  assert.deepEqual(changes(legacy,{...row,cardRequired:true})[0].fields,['cardRequired']);
  assert.deepEqual(changes({...row,listedSignupRequirement:null},row)[0],{
    provider:'example',fields:['listedSignupRequirement'],
    before:{listedSignupRequirement:null},after:{listedSignupRequirement:'registration'}
  });
});

test('directory signup labels preserve the same requirement across spelling-only refreshes', async () => {
  const {parseProviderSource,diffProviderSources}=await adapter();
  const parse=signup=>parseProviderSource('free-llm-com',{
    schema_version:2,updated_at:'2026-12-03',provider_count:1,model_count:0,
    providers:[{slug:'example',models:[],signup_requirement:signup}]
  })[0];
  for(const [label,card] of [['credit_card',true],['no',false],['registration',null],['phone_verification',null]]) {
    const variant=' '+label.toUpperCase()+' ';
    const row=parse(variant);
    assert.equal(row.listedSignupRequirement,label);
    assert.equal(row.cardRequired,card);
    const legacy={...row,listedSignupRequirement:variant,cardRequired:null};
    assert.deepEqual(diffProviderSources([legacy],[parse(label)]).changed,[]);
  }
  assert.equal(parse('Check with provider').listedSignupRequirement,'Check with provider');
  assert.deepEqual(diffProviderSources([parse(' no ')],[parse(' CREDIT_CARD ')]).changed[0].fields.sort(),
    ['cardRequired','listedSignupRequirement']);
});

test('credit-only changes survive saving and reloading the catalog snapshots', async () => {
  const {parseProviderSource,diffProviderSources}=await adapter();
  const snapshot=extra=>JSON.parse(JSON.stringify(parseProviderSource('free-llm-com',{
    schema_version:2,updated_at:'2026-12-03',provider_count:1,model_count:1,
    providers:[{slug:'example',models:[{id:'same-model'}],...extra}]
  })));
  const baseline=snapshot({credits:'Monthly credit'});
  const revised=snapshot({credits:'Signup credit only'});
  const missing=snapshot({});
  const change=(before,after)=>diffProviderSources(before,after).changed;
  assert.deepEqual(change(baseline,revised),[{provider:'example',fields:['listedCredits'],
    before:{listedCredits:'Monthly credit'},after:{listedCredits:'Signup credit only'}}]);
  assert.deepEqual(change(revised,missing)[0].after,{listedCredits:null});
  const legacy=structuredClone(missing);
  delete legacy[0].listedCredits;
  assert.deepEqual(change(legacy,missing),[]);
  assert.deepEqual(change(legacy,revised)[0].before,{listedCredits:null});
});

test('public changelog distinguishes additions and ended offers and rejects incomplete feeds', async () => {
  const xml=readFileSync(new URL('./bench/fixtures/free-llm-com.changelog.xml',import.meta.url),'utf8');
  const {parseDiscoveryFeed}=await adapter();
  const entries=parseDiscoveryFeed(xml);
  assert.equal(entries.length,50);
  assert.ok(entries.some(e=>e.title.includes('added to the directory')));
  assert.ok(entries.some(e=>e.title.includes('no longer free')));
  assert.match(entries.find(row=>row.title==='Kimi K3 is no longer free').directoryDescription,/Novita AI/);
  assert.match(entries.find(row=>row.title==='Mistral (La Plateforme) is no longer free').directoryDescription,/community reports/);
  for(const id of ['event\t42','event\n42','event\x7f42','event\ud800','event\udc00']) {
    const invalid=xml.replace(/(<guid\b[^>]*>)[^<]*(<\/guid>)/,(_,open,close)=>open+id+close);
    assert.throws(()=>parseDiscoveryFeed(invalid),/Invalid discovery feed entry/);
  }
  const firstItem=xml.indexOf('<item>');
  const withGuid=value=>xml.replace(/(<guid\b[^>]*>)[^<]*(<\/guid>)/,(_,open,close)=>open+value+close);
  const eventId='release/\u{1f680}';
  for(const source of [eventId,'release&#47;&#128640;','release&#x2f;&#x1F680;'])
    assert.equal(parseDiscoveryFeed(withGuid(source))[0].id,eventId);
  for(const value of ['&amp;#47;', '<![CDATA[&#47;]]>'])
    assert.equal(parseDiscoveryFeed(withGuid(value))[0].id,'&#47;');
  for(const value of ['&#0;', '&#xD800;', '&#65535;', '&#x110000;'])
    assert.throws(()=>parseDiscoveryFeed(withGuid(value)),/Invalid feed character reference in guid/);
  const collision=withGuid(entries[1].id.replace(/^./,ch=>'&#'+ch.codePointAt(0)+';'));
  assert.throws(()=>parseDiscoveryFeed(collision),/Invalid discovery feed entry/);
  const changeDescription=value=>xml.slice(0,firstItem)+xml.slice(firstItem).replace(/<description>[\s\S]*?<\/description>/,value);
  for(const replacement of ['', '<description><b>Nested</b></description>']) {
    assert.equal(parseDiscoveryFeed(changeDescription(replacement))[0].directoryDescription,undefined);
  }
  const long=parseDiscoveryFeed(changeDescription('<description>'+String.fromCodePoint(0x1f600).repeat(513)+'</description>'))[0];
  assert.equal([...long.directoryDescription].length,512);
  assert.equal(long.descriptionTruncated,true);
  assert.throws(()=>parseDiscoveryFeed(xml.replace('</item>','')));
  assert.throws(()=>parseDiscoveryFeed('<rss></rss>'));
  assert.deepEqual(parseDiscoveryFeed(xml.replace('</item>','</item >')),entries);
  for(const extra of ['<item/>','<item />','</item>']) {
    assert.throws(()=>parseDiscoveryFeed(xml.replace('</channel>',extra+'</channel>')),/incomplete discovery feed/);
  }
  const item=xml.replace('<item>','<item class="addition">').replace(entries[0].title,'<![CDATA[A &amp; B </item> <item>]]>');
  const literal=parseDiscoveryFeed(item);
  assert.equal(literal.length,50);
  assert.equal(literal[0].title,'A &amp; B </item> <item>');
  for(const [tag,extra] of [['pubDate','01 Jan 2000 00:00 GMT'],['guid','another-id'],
    ['title','Another title'],['link','https://free-llm.com/changelog?type=model_removed']]) {
    const start=xml.indexOf('<item>');
    const first=xml.slice(start).replace('</'+tag+'>','</'+tag+'><'+tag+'>'+extra+'</'+tag+'>');
    assert.throws(()=>parseDiscoveryFeed(xml.slice(0,start)+first),new RegExp(tag));
  }
  const duplicateDescription=xml.replace(/(<item>[\s\S]*?<\/description>)/,
    '$1<description>Conflicting explanation</description>');
  assert.equal(parseDiscoveryFeed(duplicateDescription)[0].directoryDescription,undefined);
  const changeDate=value=>xml.replace(/<pubDate>[^<]*<\/pubDate>/,'<pubDate>'+value+'</pubDate>');
  for(const value of ['2','garbage Thu, 03 Dec 2026 10:15:50 +0100','31 Feb 2026 10:15:50 GMT','Wed, 03 Dec 2026 10:15:50 +0100','03 Dec 2026 24:00:00 GMT']) {
    assert.throws(()=>parseDiscoveryFeed(changeDate(value)),/pubDate/);
  }
  assert.equal(parseDiscoveryFeed(changeDate('03 Dec 2026 00:15 +0100'))[0].publishedAt,'2026-12-02T23:15:00.000Z');
  assert.equal(parseDiscoveryFeed(changeDate('<![CDATA[  03 Dec 2026 00:15 +0100  ]]>'))[0].publishedAt,'2026-12-02T23:15:00.000Z');
  assert.throws(()=>parseDiscoveryFeed(changeDate('<![CDATA[  31 Feb 2026 00:15 GMT  ]]>')),/pubDate/);
});

test('scouting reuses recent observations and retains independent search evidence after an outage', async t => {
  const {providerScout,communitySources,findModelLeads}=await adapter();
  const home=await mkdtemp(join(tmpdir(),'minions-scout-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  for(const key of ['HOME','USERPROFILE']) {
    const original=process.env[key];
    process.env[key]=home;
    t.after(()=>{ if(original===undefined) delete process.env[key]; else process.env[key]=original; });
  }
  const feed=readFileSync(new URL('./bench/fixtures/free-llm-com.changelog.xml',import.meta.url),'utf8');
  const catalog=JSON.parse(readFileSync(new URL('./bench/fixtures/free-llm-com.catalog.json',import.meta.url),'utf8'));
  let pageMode=null, successorLimits={context_length:"64000",max_completion_tokens:0};
  let promoted='worker', successorPricing={type:'per_token',coefficient:8};
  let corruptLedger=false;
  let groqChange='';
  let requests=0,offline=false,routerOnly=false,largeInventory=false,moved=false;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    requests++;
    assert.equal(options.headers['User-Agent'],'free-sidekick-research/1.0');
    if(offline) return new Response(null,{status:503});
    if(url.endsWith('/quality/free-catalog-evidence.json')) return new Response('  '+JSON.stringify({schemaVersion:1,
      evidence:['sambanova',routerOnly?'fixture-new':'fixture-before'].map(provider=>({provider,modelId:'exact/id',
        ...(routerOnly && {summary:'The directory describes a daily pool.'}),
        checkedAt:'2026-12-01',claim:routerOnly?'recurring-quota':'signup-credit',sourceUrl:'https://example.test/plans?tab=free',
        ...(provider==='sambanova' && {sourceType:'public-page',verifiedBy:'upstream reviewer',limitations:routerOnly?'Shared per account.':'Credits expire after the trial.'})}))})+'\r\n');
    if(url==='https://console.groq.com/docs/deprecations.md') return new Response([
      '| Model ID | Shutdown Date | Recommended Replacement Model ID |','| --- | --- | --- |',
      ...(groqChange==='moved' ? ['| older | 2/6/25 | — |'] : []),
      groqChange==='edited' ? '| older | 1/8/25 | next |' : '| older | 1/6/25 | newer or other (text only) |',
      '| older | 2/6/25 | — |',
      '| newer | 3/6/25 | older |','| old-prefix | 4/6/25 | xyz/newer newer:free NEWER |',
      '', '### [Specific offer](#specific-offer)', 'Enterprise users have separate terms.',
      '| Model ID | Shutdown Date | Recommended Replacement Model ID |','| --- | --- | --- |',
      '| scoped | 1/1/26 | next |', '', '### [External link](https://example.test/other)',
      '| Model ID | Shutdown Date | Recommended Replacement Model ID |','| --- | --- | --- |',
      '| unscoped | 1/2/26 | next |','| qwen/qwen3.8-27b | 1/3/26 | next |',
      '| OPENAI/GPT-OSS-120B | 1/4/26 | next |','| gpt-oss-120b | 1/5/26 | next |'
    ].join('\n'));
    if(url==='https://integrate.api.nvidia.com/v1/models') return Response.json({data:[{id:routerOnly?'nvidia/next':'nvidia/prior'},{id:'nvidia/cosmos-reason2-8b'}]});
    if(url.endsWith('/changelog-feed')) return new Response(feed);
    if(url==='https://api.electronhub.ai/v1/models') {
      const chat={metadata:{function_call:true},endpoints:['/v1/chat/completions'],
        pricing:promoted==='worker' ? {type:'per_request',coefficient:2} : successorPricing};
      return Response.json({data:[{...chat,id:promoted+':free'}, {...chat,id:'paid'},
        {...chat,id:'text:free',metadata:{function_call:false}}, {...chat,id:'image:free',endpoints:['/v1/images']},
        {...chat,id:'missing:free',metadata:{}}, {...chat,id:'unknown:free',metadata:{function_call:'true'}}]});
    }
    if(pageMode && url==='https://router.huggingface.co/v1/models') {
      const row={provider:'fixture',status:'live',is_free:true,supports_tools:true};
      const data=[{id:'first',providers:[row]}];
      if(pageMode==='duplicate' || pageMode==='contradictory') {
        data[0].providers.push({...row,supports_tools:pageMode==='duplicate'});
        return Response.json({data});
      }
      if(pageMode==='foreign') return Response.json({data,next:'https://elsewhere.example/v1/models'});
      if(pageMode==='loop') return Response.json({data,next:url});
      if(pageMode==='truncated') return Response.json({data,has_more:true});
      if(pageMode==='singleQuoted') return Response.json({data},{headers:{link:"<?page=2>; rel='next'"}});
      if(pageMode==='conflict') return Response.json({data,next:'?page=3'},{headers:{link:'<?page=2>; rel=next'}});
      return Response.json({data},{headers:{link:'<?page=2>; title="literal, ; rel=prev"; rel="alternate next"; rel=prev, <?page=0>; rel=prev; rel=next'}});
    }
    if(url==='https://router.huggingface.co/v1/models?page=2') {
      return Response.json({data:[{id:pageMode==='overlap' ? 'first' : 'second',providers:[{provider:'fixture',status:'live',is_free:true,supports_tools:true}]}]}, {headers:{link:'<?cursor=next>; rel=prev; title="next"'}});
    }
    if(url==='https://router.huggingface.co/v1/models') {
      const live={status:'live',is_free:true,supports_tools:true};
      return Response.json({data:[{id:'sample/model',providers:[
        {...live,provider:promoted,pricing:{input:JSON.rawJSON('0e-999'),output:0},supports_structured_output:promoted==='worker',
          ...(promoted==='worker'?{context_length:64000,max_completion_tokens:4096}:successorLimits)}, {...live,provider:'paid',is_free:false},
        {...live,provider:'text',supports_tools:false}, {...live,provider:'soon',status:'staging'},
        {...live,provider:'unverified',is_free:'true'},
        ...[{input:JSON.rawJSON('1e-999')},{output:false},{input_cache_read:'unknown'},[],42].map((pricing,index)=>({
          ...live,provider:'invalid-price-'+index,pricing
        })),
        ...['input','output','input_cache_read','input_cache_write'].map(field=>({
          ...live,provider:'conflict-'+field.replaceAll('_','-'),pricing:{[field]:0.001}
        })),
        {status:'live',is_free:true,provider:'missing-tool-flag'}, {...live,provider:'string-tool-flag',supports_tools:'true'}
      ]}]});
    }
    for(const [file,revision] of [['freeModelCatalog.data.ts',routerOnly?'d':'b'],['freeModelCatalog.retired.data.ts','c']]) {
      const path='open-sse/config/'+file;
      if(url.endsWith('/contents/'+path) && file.includes('.retired.')) {
        const page=routerOnly?'next':'prior';
        const bytes=Buffer.from('evidence: "public-page https://example.test/'+page+' (dated)",\n'+
          '// https://example.test/shared https://example.test/shared https://example.test/path?token=private');
        const sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
        return Response.json({type:'file',path,sha,encoding:'base64',content:corruptLedger?'':bytes.toString('base64')});
      }
      if(url.endsWith('/contents/'+path)) return Response.json({type:'file',path,sha:revision.repeat(40)});
    }
    if(url.endsWith('/FREE_TIERS.md')) return Response.json({type:'file',path:'docs/reference/FREE_TIERS.md',sha:'a'.repeat(40)});
    if(url.startsWith('https://api.github.com/search/')) {
      const params=new URL(url).searchParams;
      if(moved) {
        const items=params.get('q').startsWith('gateway models')
          ? [{full_name:'Second-Page/Late-Hit'},{full_name:'fixture/brand-new'},{full_name:'Fixture/Brand-New'}] : [];
        return Response.json({total_count:items.length,items});
      }
      if(!routerOnly && params.get('q').startsWith('LLM gateway')) {
        assert.match(params.get('q'),/pushed:>=\d{4}-\d{2}-\d{2}$/);
        assert.ok(!params.get('q').includes('created:'));
        return Response.json({total_count:1,items:[{full_name:'fixture/established-gateway'}]});
      }
      if(routerOnly && !params.get('q').startsWith('router models')) return new Response(null,{status:503});
      if(params.get('q').startsWith('router models')) {
        if(largeInventory) {
          const page=Number(params.get('page') ?? 1);
          const items=Array.from({length:100},(_,i)=>({full_name:'fixture/item-'+((page-1)*99+i)}));
          return Response.json({total_count:1200,items});
        }
        const items=params.has('page') ? [{full_name:'second-page/late-hit',description:'😀'.repeat(513),pushed_at:'2024-08-21T07:00:59Z'}] :
          [{full_name:'new-org/new-gateway',description:routerOnly?'Updated service description':null},...Array.from({length:99},(_,i)=>({full_name:'fixture/router-'+i}))];
        return Response.json({total_count:101,items});
      }
      return Response.json({total_count:1,items:[{full_name:'new-org/new-gateway'}]});
    }
    const source=communitySources.find(item=>item.url===url);
    return Response.json(source.id==='free-llm-com'?catalog:data(source.id));
  });
  const {saveProviderFinding}=await import('./discovery.mjs');
  const finding={source:'https://new-gateway.example/pricing',checkedAt:'2026-12-03',claim:'Synthetic public pricing claim'};
  await saveProviderFinding('only-in-web-search',finding);
  await saveProviderFinding('groq',finding);
  const cold=await providerScout();
  const {compareProviderLeads}=await adapter();
  const coldNvidia=await compareProviderLeads('nvidia');
  for(const source of coldNvidia.sources)
    assert.deepEqual(source.nvidiaComparisonUnavailable,{directory:'no_snapshot',inventory:'no_snapshot'});
  assert.equal(cold.groqDeprecations.bundledRouteMatches,null);
  assert.deepEqual(cold.recordedLeads,[{provider:'only-in-web-search',latestFinding:finding,findingCount:1,
    dossierUri:'sidekick://providers/research/only-in-web-search'}]);
  assert.equal(requests,0);
  assert.equal(cold.repositorySearch.observedAt,null);
  assert.equal(cold.searchBrief.modelNameSource,'bundled_routes');
  assert.equal(cold.searchBrief.modelNames.length,3);
  assert.deepEqual(cold.searchBrief.modelTermsQueries,cold.searchBrief.modelNames.map(name=>name+' API free pricing rate limits official documentation'));
  for(const [date,due] of [['2026-12-07',false],['2026-12-08',true],['2026-12-09',true]]) {
    const report=await providerScout({now:new Date(date+'T00:00:00Z'),summary:true});
    const end=report.searchBrief.scheduledOfferEnds.find(row=>row.provider==='hetzner');
    assert.equal(end.scheduledEnd,'2026-12-08');
    assert.equal(end.recheckDue,due);
    assert.match(end.source,/^https:\/\/docs\.hetzner\.com\//);
  }
  for(const name of cold.searchBrief.modelNames) assert.ok(cold.searchBrief.queries.includes('free '+name+' API '+cold.searchBrief.month));
  assert.ok(cold.searchBrief.queries.some(q=>q.includes('rate limits') && q.includes('tool calling') && !q.includes(cold.searchBrief.month)));
  const coldSummary=await providerScout({summary:true});
  assert.equal(coldSummary.nvidiaInventory.count,null);
  assert.equal((await findModelLeads('nvidia/prior')).nvidiaInventory.listing,'no_snapshot');
  assert.equal(coldSummary.electronHubTools.count,null);
  assert.equal(coldSummary.huggingFacePromotions.listedToolModelsByProvider,null);
  assert.equal(coldSummary.changelog.count,null);
  assert.deepEqual(coldSummary.catalogCoverage,{catalogs:4,withSnapshot:0,staleSnapshots:0,failedWithoutSnapshot:0,candidateCount:null});
  assert.deepEqual(cold.catalogCoverage,coldSummary.catalogCoverage);
  const {savedOfferConditions}=await import('./provider-sources.mjs');
  assert.equal((await savedOfferConditions()).groups,null);
  assert.equal(coldSummary.omniRouteEvidence.distinctSourceUrlCount,null);
  assert.equal(coldSummary.repositorySearch.count,null);
  assert.deepEqual(coldSummary.repositorySearch.coverage,{queries:4,withSnapshot:0,failedWithoutSnapshot:0,staleSnapshots:0});
  assert.ok(coldSummary.repositorySearch.searches.every(row=>row.count===null && row.distinctCount===null));
  const fresh=await providerScout({due:true,models:['Example Family','Fixture-2']});
  assert.equal(fresh.repositorySearch.entries[0].queries.length,3);
  assert.deepEqual(fresh.repositorySearch.coverage,{queries:4,withSnapshot:4,failedWithoutSnapshot:0,staleSnapshots:0});
  assert.deepEqual((await providerScout({summary:true})).huggingFacePromotions.listedToolModelsByProvider,{worker:1});
  assert.deepEqual(fresh.catalogCoverage,{catalogs:4,withSnapshot:4,staleSnapshots:0,failedWithoutSnapshot:0,candidateCount:fresh.candidates.length});
  assert.equal(fresh.repositorySearch.entries.find(row=>row.id==='fixture/established-gateway').queries.length,1);
  assert.deepEqual(fresh.huggingFacePromotions.coverage,{models:1,providerRows:16,liveFreeStatus:{listed:4,notFree:1,unknown:1,priceConflict:4,invalidPrice:5},liveFreeToolSupport:{listed:1,unsupported:1,unknown:2}});
  assert.deepEqual(fresh.huggingFacePromotions.entries,[{id:'sample/model:worker',model:'sample/model',provider:'worker',contextLength:64000,maxCompletionTokens:4096,supportsStructuredOutput:true}]);
  assert.equal(fresh.huggingFacePromotions.noLongerListedIds,null);
  assert.equal(fresh.electronHubTools.entries[0].requestCoefficient,2);
  const lateHit=fresh.repositorySearch.entries.find(row=>row.id==='second-page/late-hit');
  assert.equal(lateHit.queries.length,1);
  assert.equal(lateHit.pushedAt,'2024-08-21T07:00:59Z');
  assert.equal(lateHit.description,'😀'.repeat(512));
  assert.equal(lateHit.descriptionTruncated,true);
  assert.ok(fresh.searchBrief.queries.some(q=>q.includes('free Example Family API')));
  assert.equal(fresh.searchBrief.modelNameSource,'requested');
  assert.deepEqual(fresh.searchBrief.modelNames,['Example Family','Fixture-2']);
  assert.deepEqual(fresh.searchBrief.modelTermsQueries,['Example Family API free pricing rate limits official documentation','Fixture-2 API free pricing rate limits official documentation']);
  assert.equal(requests,18);
  const brief=fresh.searchBrief.actions.join(' ');
  assert.match(brief,/follow provider mentions to official pricing or API terms/i);
  assert.match(brief,/unknown for unresolved conflicts or inaccessible terms/i);
  assert.match(brief,/identities found and renewable offers confirmed as separate counts/i);
  assert.match(brief,/providers inspect <id> --offline.*supported provider with a suitable route.*catalog_only.*research_only, not_listed and unknown/);
  const offer=id=>fresh.candidates.find(row=>row.provider===id).offerClaims;
  assert.equal(fresh.candidates.some(row=>row.provider==='orcarouter'),false);
  assert.equal(offer('amd-token-lab')[0].tier,'trial_credits');
  const loopbackSlugs=catalog.providers.filter(row=>row.base_url?.startsWith('http://localhost:')).map(row=>row.slug).sort();
  assert.equal(loopbackSlugs.length,9);
  assert.deepEqual((await providerScout({summary:true})).candidatesWithLoopbackListings,loopbackSlugs);
  assert.equal(offer('ollama')[0].endpointScope,'loopback');
  for(const [slug,id] of [['groq-cloud','groq'],['ovh-ai','ovh'],['z-ai','zai']]) {
    assert.ok(!fresh.candidates.some(row=>row.provider===slug));
    const listed=catalog.providers.find(row=>row.slug===slug);
    const result=await findModelLeads(listed.models[0].id);
    const claim=result.sources.find(row=>row.source==='free-llm-com').claims.find(row=>row.provider===slug);
    assert.equal(claim.dossierUri,'sidekick://providers/research/'+id);
  }
  for(const id of ['sample/model','sample/model:worker']) {
    const report=(await findModelLeads(id)).huggingFacePromotions;
    assert.equal(report.listing,'listed');
    assert.deepEqual(report.offers,fresh.huggingFacePromotions.entries);
  }
  for(const id of ['model','Sample/model','sample/model:paid'])
    assert.equal((await findModelLeads(id)).huggingFacePromotions.listing,'no_matching_promotion');
  const lookup=await findModelLeads('qwen3.8-27b');
  const claims=lookup.sources.find(s=>s.source==='free-llm-com').claims;
  const {savedCreditTerms}=await adapter();
  const credits=await savedCreditTerms();
  assert.equal(credits.providerCount,catalog.provider_count);
  const sailCredit=credits.claims.find(row=>row.provider==='sail-research');
  assert.equal(sailCredit.curatedTermsSource,'https://docs.sailresearch.com/pricing');
  assert.equal(sailCredit.listedProviderUrl,'https://docs.sailresearch.com/pricing');
  const siliconCredit=credits.claims.find(row=>row.provider==='siliconflow');
  assert.equal(siliconCredit.curatedTermsSource,'https://cloud.siliconflow.cn/open/models?types=chat');
  assert.equal(siliconCredit.listedProviderUrl,new URL(catalog.providers.find(row=>row.slug==='siliconflow').website).href);
  assert.equal(credits.sourceUpdatedAt,catalog.updated_at.slice(0,10));
  assert.deepEqual(Object.fromEntries(credits.claims.map(c=>[c.provider,c.listedFreeTier])),
    Object.fromEntries(catalog.providers.filter(p=>p.credits).map(p=>[p.slug,p.free_tier])));
  assert.deepEqual(Object.fromEntries(credits.claims.map(c=>[c.provider,c.creditTerms])),
    Object.fromEntries(catalog.providers.filter(p=>p.credits).map(p=>[p.slug,p.credits])));
  const expected=catalog.providers.filter(p=>p.models.some(m=>m.id==='qwen3.8-27b'));
  assert.equal(expected.length,5);
  assert.deepEqual(claims.map(c=>c.provider).sort(),expected.map(p=>p.slug).sort());
  for(const p of expected) assert.deepEqual(claims.find(c=>c.provider===p.slug).providerOffer,{
    endpointScope:p.base_url?.startsWith('https://') ? 'non_loopback' : 'unknown',
    tier:p.free_tier,category:p.category,signup:p.signup_requirement,...(p.credits && {creditTerms:p.credits})
  });
  assert.ok(!fresh.candidates.some(row=>row.provider==='sail-research'));
  const hf=await compareProviderLeads('hugging-face');
  assert.equal(hf.catalogId,'huggingface');
  assert.match(hf.curatedTerms,/no included monthly inference credits/);
  assert.ok(hf.sources.find(source=>source.source==='free-llm-api-hub').claims.some(row=>row.provider==='huggingface'));
  const zro=await compareProviderLeads('zro');
  assert.match(zro.curatedTerms,/free daily allowance may be retained/);
  assert.ok((await findModelLeads('deepseek-v4.1-flash')).documentedLeads.some(lead=>lead.provider==='zro'));
  const orca=await compareProviderLeads('orcarouter');
  assert.equal(orca.sources.find(s=>s.source==='free-llm-com').claims[0].listedSignupRequirement,'no');
  assert.match(orca.curatedTerms,/chat API uses an account key/);
  const sail=await compareProviderLeads('sail-research');
  assert.match(sail.curatedTerms,/each month after attaching a payment method/);
  assert.equal(sail.sources.find(s=>s.source==='free-llm-com').claims[0].listedCredits,
    '$5 free credits every month (payment method attached)');
  const kimi=await findModelLeads('moonshotai/Kimi-K3.1-Pro');
  assert.ok(kimi.documentedLeads.some(lead=>lead.provider==='sail-research' && lead.status==='research_only'));
  assert.match(offer('cerebrium')[0].creditTerms,/No sign-up credit.*compute billed per second/);
  const freeInference=await compareProviderLeads('freeinference');
  assert.equal(freeInference.catalogId,'freeinference');
  assert.match(freeInference.curatedTerms,/confidential inputs/);
  const deepseek=await findModelLeads('deepseek-v4-flash');
  assert.ok(deepseek.documentedLeads.some(lead=>lead.provider==='freeinference' && lead.status==='research_only'));
  const verifiedSource=deepseek.documentedLeads.find(lead=>lead.provider==='freeinference');
  assert.equal(verifiedSource.source,'https://freeinference.org/v1/models');
  assert.equal(verifiedSource.termsSource,'https://freeinference.org/terms');
  assert.ok(!(await findModelLeads('bge-m3')).documentedLeads?.some(lead=>lead.provider==='freeinference'));
  assert.ok(fresh.repositorySearch.searches.every(search=>search.previousQuery===null));
  assert.equal(fresh.repositorySearch.entries[0].id,'new-org/new-gateway');
  assert.equal(fresh.changelog.entries.length,50);
  const cached=await providerScout({now:new Date('2026-12-03T23:59:59Z')});
  assert.equal(cached.changelog.newIds,null);
  assert.ok(cached.changelog.recentIds.length>0);
  const firstSummary=await providerScout({summary:true,now:new Date('2026-12-03T23:59:59Z')});
  assert.equal(firstSummary.changelog.newIds,null);
  assert.equal(firstSummary.changelog.previousObservedAt,null);
  assert.equal(firstSummary.changelog.latestAnnouncements.length,3);
  assert.deepEqual(firstSummary.changelog.recentEventCounts,
    {provider_added:15,provider_removed:6,model_added:2,model_removed:27,other:0});
  assert.deepEqual(firstSummary.changelog.latestAnnouncements,cached.changelog.entries
    .filter(row=>cached.changelog.recentIds.includes(row.id))
    .toSorted((a,b)=>b.publishedAt.localeCompare(a.publishedAt)).slice(0,3));
  const {savedAnnouncements}=await adapter();
  const removals=await savedAnnouncements('provider_removed',new Date('2026-12-03T23:59:59Z'));
  for(const report of [cached.changelog, firstSummary.changelog, removals]) {
    assert.equal(report.sourceKind,'community_directory');
    assert.equal(report.firstPartyCheck,'not_performed_by_lookup');
  }
  assert.equal(removals.entries.length,6);
  for(const [id,provider] of [['changelog-event-835','Zro'],['changelog-event-833','FreeInference']]) {
    const report=await savedAnnouncements('model_removed',new Date('2026-12-03T23:59:59Z'),id);
    assert.equal(report.entries.length,1);
    assert.equal(report.entries[0].id,id);
    assert.ok(report.entries[0].directoryDescription.includes(provider));
  }
  assert.ok(removals.entries.every(entry=>entry.url.endsWith('type=provider_removed')));
  assert.deepEqual(await savedAnnouncements('provider_removed',new Date('2027-03-01')).then(r=>r.entries),[]);
  await assert.rejects(savedAnnouncements('invalid'),/announcement type/);
  const expired=await providerScout({summary:true,now:new Date('2027-03-01T00:00:00Z')});
  assert.deepEqual(expired.changelog.latestAnnouncements,[]);
  assert.deepEqual(Object.values(expired.changelog.recentEventCounts),[0,0,0,0,0]);
  for(const [model,comparison] of [['nvidia/cosmos-reason2-8b','listed_in_both'],
      ['google/gemma-4-31b-it','directory_only_in_compared_snapshots']]) {
    const lookup=await findModelLeads(model);
    assert.equal(lookup.nvidiaInventory.comparison,comparison);
    const claim=lookup.sources.find(row=>row.source==='free-llm-com');
    assert.deepEqual(lookup.nvidiaInventory.directoryListings,[{source:'free-llm-com',
      observedAt:claim.observedAt,sourceUpdatedAt:claim.sourceUpdatedAt,stale:false}]);
  }
  assert.equal((await findModelLeads('nvidia/prior')).nvidiaInventory.directoryListings,undefined);
  const nvidiaComparison=await compareProviderLeads('nvidia-nim');
  assert.equal(nvidiaComparison.nvidiaInventory.count,2);
  const directory=nvidiaComparison.sources.find(row=>row.source==='free-llm-com');
  assert.equal(directory.nvidiaComparison.listedInBoth,1);
  assert.equal(directory.nvidiaComparison.comparedIds,16);
  assert.equal(directory.nvidiaComparison.directoryOnlyIds.length,15);
  assert.ok(directory.nvidiaComparison.directoryOnlyIds.includes('google/gemma-4-31b-it'));
  assert.equal(directory.nvidiaComparisonUnavailable,undefined);
  const aggregateOnly=nvidiaComparison.sources.find(row=>row.source==='open-free-llm-api');
  assert.equal(aggregateOnly.nvidiaComparison,undefined);
  assert.deepEqual(aggregateOnly.nvidiaComparisonUnavailable,{directory:'no_exact_ids',inventory:'available'});
  assert.deepEqual((await compareProviderLeads('nvidia')).nvidiaInventory,nvidiaComparison.nvidiaInventory);
  assert.equal(hf.nvidiaInventory,undefined);
  assert.equal(cached.omniRouteGuide.entries[0].id,'a'.repeat(40));
  await providerScout({due:true});
  assert.equal(requests,18);
  const {refreshProviderLeads,savedProviderLeads}=await adapter();
  const sourceId='free-llm-com';
  const before=await savedProviderLeads(sourceId);
  const provider=catalog.providers.find(p=>p.models.some(m=>m.id!==null));
  const index=provider.models.findIndex(m=>m.id!==null);
  const [removed]=provider.models.splice(index,1);
  await assert.rejects(refreshProviderLeads(sourceId),/model count/);
  const partial=await savedProviderLeads(sourceId);
  assert.equal(partial.stale,true);
  assert.deepEqual(partial.rows,before.rows);
  catalog.model_count--;
  assert.equal(provider.signup_requirement,'registration');
  provider.signup_requirement='credit_card';
  const recovered=await refreshProviderLeads(sourceId);
  assert.equal(recovered.stale,false);
  assert.deepEqual(recovered.changes.changed.map(r=>r.provider),[provider.slug]);
  assert.ok(!recovered.rows.find(r=>r.provider===provider.slug).models.includes(removed.id));
  offline=true;
  const failed=await providerScout({refresh:true});
  assert.deepEqual(fresh.groqDeprecations.bundledRouteMatches,[{
    route:'groq-vision',model:'qwen/qwen3.8-27b',notices:fresh.groqDeprecations.entries.find(e=>e.id==='qwen/qwen3.8-27b').notices
  }]);
  assert.deepEqual((await providerScout({summary:true})).groqDeprecations.bundledRouteMatches,
    fresh.groqDeprecations.bundledRouteMatches);
  assert.equal(failed.groqDeprecations.stale,true);
  assert.deepEqual(failed.groqDeprecations.bundledRouteMatches,fresh.groqDeprecations.bundledRouteMatches);
  const ledger=(await findModelLeads('exact/id')).omniRouteEvidence;
  assert.equal(ledger.stale,true);
  assert.equal(ledger.listing,'listed');
  const wire='  '+JSON.stringify({schemaVersion:1,evidence:['sambanova','fixture-before'].map(provider=>({
    provider,modelId:'exact/id',checkedAt:'2026-12-01',claim:'signup-credit',sourceUrl:'https://example.test/plans?tab=free',
        ...(provider==='sambanova' && {sourceType:'public-page',verifiedBy:'upstream reviewer',limitations:'Credits expire after the trial.'})}))})+'\r\n';
  assert.equal(ledger.ledgerFile.sha256,createHash('sha256').update(wire).digest('hex'));
  assert.deepEqual(ledger.ledgerFile,fresh.omniRouteEvidence.ledgerFile);
  assert.equal(cold.omniRouteEvidence.ledgerFile,null);
  assert.equal(fresh.omniRouteEvidence.previousLedgerFile,null);
  assert.equal(ledger.observedAt,fresh.omniRouteEvidence.observedAt);
  assert.deepEqual(ledger.claims[0].providerTerms,{
    provider:'sambanova',text:"SambaNova Cloud's Free plan requires a payment method and a credit purchase to run the first API requests.",
    sourceUrl:'https://cloud.sambanova.ai/plans',checkedAt:'2026-12-06'});
  assert.equal(ledger.claims[1].providerTerms,undefined);
  assert.equal(ledger.claims[0].summary,null);
  assert.deepEqual(ledger.claims.map(({providerTerms,summary,...claim})=>claim),['sambanova','fixture-before'].map(provider=>({provider,model:'exact/id',
    claim:'signup-credit',sourceUrl:'https://example.test/plans?tab=free',checkedAt:'2026-12-01',
    ...(provider==='sambanova' && {sourceType:'public-page',verifiedBy:'upstream reviewer',limitations:'Credits expire after the trial.'})})));
  const absentLedger=(await findModelLeads('Exact/id')).omniRouteEvidence;
  assert.deepEqual(absentLedger.claims,[]);
  assert.equal(absentLedger.listing,'absent_from_snapshot');
  const migration=(await findModelLeads('older')).groqDeprecations;
  assert.equal(migration.stale,true);
  assert.deepEqual(migration.notices,[
    {shutdownDate:'2025-01-06',replacementText:'newer or other (text only)',sourceLine:3,
      replacementNotices:[{model:'newer',notices:[{shutdownDate:'2025-03-06',replacementText:'older',sourceLine:5}]}]},
    {shutdownDate:'2025-02-06',replacementText:'—',sourceLine:4}
  ]);
  assert.equal((await findModelLeads('scoped')).groqDeprecations.notices[0].sectionUrl,
    'https://console.groq.com/docs/deprecations#specific-offer');
  assert.equal((await findModelLeads('unscoped')).groqDeprecations.notices[0].sectionUrl,undefined);
  assert.equal((await findModelLeads('old-prefix')).groqDeprecations.notices[0].replacementNotices,undefined);
  assert.deepEqual((await findModelLeads('Older')).groqDeprecations.notices,[]);
  assert.equal(failed.huggingFacePromotions.stale,true);
  assert.deepEqual((await providerScout({summary:true})).huggingFacePromotions.listedToolModelsByProvider,{worker:1});
  assert.deepEqual(failed.huggingFacePromotions.entries,fresh.huggingFacePromotions.entries);
  for(const key of ['omniRouteCatalog','omniRouteRetired']) {
    assert.equal(failed[key].stale,true);
    assert.deepEqual(failed[key].entries,fresh[key].entries);
  }
  const staleNvidia=(await findModelLeads('nvidia/prior')).nvidiaInventory;
  assert.equal(staleNvidia.stale,true);
  assert.equal(staleNvidia.listing,'listed');
  assert.equal(staleNvidia.observedAt,fresh.nvidiaInventory.observedAt);
  assert.equal(failed.changelog.stale,true);
  assert.equal(failed.repositorySearch.stale,true);
  assert.deepEqual(failed.repositorySearch.entries,fresh.repositorySearch.entries);
  assert.deepEqual(failed.changelog.entries,fresh.changelog.entries);
  assert.ok(failed.sources.every(row=>row.stale));
  assert.deepEqual(failed.catalogCoverage,{...fresh.catalogCoverage,staleSnapshots:4,candidateCount:failed.candidates.length});
  const sourceStatus=report=>report.sources.find(row=>row.source===sourceId);
  assert.equal(sourceStatus(fresh).signupChanges,null);
  assert.equal(sourceStatus(fresh).offerChanges,null);
  assert.deepEqual(sourceStatus(failed).offerChanges,[]);
  const changes=sourceStatus(failed).signupChanges;
  assert.deepEqual(changes,[
    {provider:provider.slug,field:'cardRequired',before:null,after:true},
    {provider:provider.slug,field:'listedSignupRequirement',before:'registration',after:'credit_card'},
  ]);
  assert.deepEqual(sourceStatus(await providerScout({summary:true})).signupChanges,changes);
  offline=false;
  routerOnly=true;
  const gateway=catalog.providers.find(p=>p.slug==='vercel-ai-gateway');
  assert.equal(gateway.credits,'$5/month');
  gateway.credits='One-time signup credit';
  const runtime=catalog.providers.find(p=>p.slug==='ollama');
  assert.equal(runtime.daily_limit,'Unlimited');
  runtime.base_url='https://example.test/api';
  const mixed=await providerScout({refresh:true});
  assert.equal(cold.omniRouteEvidence.uncataloguedIds,null);
  assert.deepEqual(fresh.omniRouteEvidence.uncataloguedIds,['fixture-before']);
  assert.equal(fresh.omniRouteEvidence.distinctSourceUrlCount,1);
  assert.equal(failed.omniRouteEvidence.distinctSourceUrlCount,1);
  assert.equal((await providerScout({summary:true})).omniRouteEvidence.distinctSourceUrlCount,1);
  const conditions=await savedOfferConditions();
  assert.deepEqual((await savedOfferConditions('sambanova')).groups,
    conditions.groups.filter(group=>group.provider==='sambanova'));
  assert.deepEqual((await savedOfferConditions('fixture-absent')).groups,[]);
  await assert.rejects(savedOfferConditions('Bad/ID'),/Invalid provider ID/);
  assert.equal(conditions.observedAt,mixed.omniRouteEvidence.observedAt);
  assert.deepEqual(conditions.groups.flatMap(({provider,models,...terms})=>
    models.map(model=>({provider,model,...terms}))),mixed.omniRouteEvidence.entries.flatMap(({id,claims})=>
    claims.map(({model,claim,sourceUrl,checkedAt,limitations=null})=>({provider:id,model,claim,sourceUrl,checkedAt,limitations}))));
  assert.deepEqual(mixed.omniRouteEvidence.newIds,['fixture-new']);
  assert.equal(fresh.omniRouteEvidence.claimChanges,null);
  assert.equal(fresh.omniRouteEvidence.summaryChanges,null);
  assert.deepEqual(mixed.omniRouteEvidence.limitationChanges,[{provider:'sambanova',model:'exact/id',
    before:'Credits expire after the trial.',after:'Shared per account.',beforeSourceUrl:'https://example.test/plans?tab=free',
    sourceUrl:'https://example.test/plans?tab=free',beforeCheckedAt:'2026-12-01',checkedAt:'2026-12-01'}]);
  assert.deepEqual(mixed.omniRouteEvidence.summaryChanges,[{provider:'sambanova',model:'exact/id',
    before:null,after:'The directory describes a daily pool.',beforeSourceUrl:'https://example.test/plans?tab=free',
    sourceUrl:'https://example.test/plans?tab=free',beforeCheckedAt:'2026-12-01',checkedAt:'2026-12-01'}]);
  assert.deepEqual(mixed.omniRouteEvidence.claimChanges,[{provider:'sambanova',model:'exact/id',
    before:'signup-credit',after:'recurring-quota',beforeSourceUrl:'https://example.test/plans?tab=free',
    sourceUrl:'https://example.test/plans?tab=free',beforeCheckedAt:'2026-12-01',checkedAt:'2026-12-01'}]);
  assert.deepEqual((await providerScout({summary:true})).omniRouteEvidence.claimChanges,mixed.omniRouteEvidence.claimChanges);
  const modelUpdate=(await findModelLeads('exact/id')).omniRouteEvidence;
  const otherModel=(await findModelLeads('Exact/id')).omniRouteEvidence;
  assert.equal(ledger.listingChanges,null);
  assert.deepEqual(modelUpdate.listingChanges,{newlyListedBy:['fixture-new'],noLongerListedBy:['fixture-before']});
  assert.deepEqual(otherModel.listingChanges,{newlyListedBy:[],noLongerListedBy:[]});
  assert.equal(modelUpdate.previousObservedAt,mixed.omniRouteEvidence.previousObservedAt);
  assert.deepEqual(modelUpdate.previousLedgerFile,fresh.omniRouteEvidence.ledgerFile);
  assert.deepEqual(modelUpdate.ledgerFile,mixed.omniRouteEvidence.ledgerFile);
  assert.notEqual(modelUpdate.ledgerFile.sha256,modelUpdate.previousLedgerFile.sha256);
  for(const field of ['claimChanges','summaryChanges','limitationChanges']) {
    assert.equal(ledger[field],null);
    assert.deepEqual(modelUpdate[field],mixed.omniRouteEvidence[field]);
    assert.deepEqual(otherModel[field],[]);
  }
  assert.deepEqual((await providerScout({summary:true})).omniRouteEvidence.uncataloguedIds,['fixture-new']);
  assert.equal(failed.omniRouteEvidence.stale,true);
  assert.deepEqual(failed.omniRouteEvidence.entries,fresh.omniRouteEvidence.entries);
  assert.equal(fresh.omniRouteCatalog.previousRevision,null);
  assert.deepEqual(mixed.omniRouteCatalog.previousRevision,fresh.omniRouteCatalog.entries[0]);
  assert.deepEqual(mixed.omniRouteCatalog.newIds,['d'.repeat(40)]);
  assert.deepEqual(mixed.omniRouteGuide.newIds,[]);
  assert.equal(fresh.omniRouteRetired.sourceUrlChanges,null);
  assert.deepEqual(mixed.omniRouteRetired.newIds,[mixed.omniRouteRetired.entries[0].id]);
  assert.deepEqual(mixed.omniRouteRetired.sourceUrlChanges,{
    added:['https://example.test/next'],removed:['https://example.test/prior']
  });
  assert.deepEqual((await providerScout({summary:true})).omniRouteRetired.sourceUrlChanges,mixed.omniRouteRetired.sourceUrlChanges);
  assert.deepEqual((await providerScout({summary:true})).omniRouteCatalog.entries,mixed.omniRouteCatalog.entries);
  assert.deepEqual(mixed.nvidiaInventory.noLongerListedIds,['nvidia/prior']);
  assert.deepEqual(mixed.nvidiaInventory.newIds,['nvidia/next']);
  assert.equal((await findModelLeads('nvidia/prior')).nvidiaInventory.listing,'absent_from_snapshot');
  assert.equal((await findModelLeads('nvidia/next')).nvidiaInventory.listing,'listed');
  assert.equal((await providerScout({summary:true})).nvidiaInventory.count,2);
  const offerEdit=[
    {provider:runtime.slug,field:'listedLoopbackEndpoint',before:true,after:false},
    {provider:gateway.slug,field:'listedCredits',before:'$5/month',after:'One-time signup credit'},
  ];
  assert.deepEqual(sourceStatus(mixed).offerChanges,offerEdit);
  assert.deepEqual(sourceStatus(await providerScout({summary:true})).offerChanges,offerEdit);
  assert.deepEqual(sourceStatus(mixed).signupChanges,[]);
  const hit=mixed.repositorySearch.entries.find(row=>row.id==='new-org/new-gateway');
  const supplyingSearch=mixed.repositorySearch.searches.find(s=>s.query===hit.metadataQuery);
  assert.match(hit.metadataQuery,/^router models/);
  assert.equal(supplyingSearch.stale,false);
  assert.equal(hit.observedAt,supplyingSearch.observedAt);
  assert.equal(hit.description,'Updated service description');
  assert.deepEqual(hit.queries,fresh.repositorySearch.entries[0].queries);
  assert.equal(mixed.repositorySearch.stale,true);
  assert.deepEqual(mixed.repositorySearch.coverage,{queries:4,withSnapshot:4,failedWithoutSnapshot:0,staleSnapshots:3});
  largeInventory=true;
  const nextSearchDay=new Date(Date.now()+2*86400000);
  const capped=await providerScout({refresh:true,now:nextSearchDay});
  assert.deepEqual(sourceStatus(capped).offerChanges,[]);
  runtime.base_url='http://127.0.0.1:11434';
  await refreshProviderLeads(sourceId);
  assert.deepEqual(sourceStatus(await providerScout({summary:true})).offerChanges,[
    {provider:runtime.slug,field:'listedLoopbackEndpoint',before:false,after:true},
  ]);
  const coverage=capped.repositorySearch.searches.find(s=>s.query.startsWith('router models'));
  assert.deepEqual([coverage.firstPageTotal,coverage.count,coverage.distinctCount,coverage.limit],[1200,1000,991,1000]);
  assert.equal(coverage.previousQuery,supplyingSearch.query);
  assert.notEqual(coverage.query,coverage.previousQuery);
  const saved=await providerScout();
  const summary=await providerScout({summary:true});
  const offlineRouter=summary.repositorySearch.searches.find(s=>s.query.startsWith('router models'));
  assert.equal(offlineRouter.query,coverage.query);
  assert.equal(offlineRouter.previousQuery,coverage.previousQuery);
  assert.deepEqual(summary.candidates,saved.candidates.map(row=>row.provider));
  assert.deepEqual(summary.repositorySearch.newIds,saved.repositorySearch.newIds);
  assert.deepEqual(summary.searchBrief,saved.searchBrief);
  assert.equal(summary.repositorySearch.count,saved.repositorySearch.entries.length);
  assert.equal(summary.repositorySearch.entries,undefined);
  assert.equal(summary.changelog.count,saved.changelog.entries.length);
  assert.equal(summary.changelog.entries,undefined);
  assert.ok(JSON.stringify(summary).length<JSON.stringify(saved).length);
  assert.deepEqual(saved.repositorySearch.searches,capped.repositorySearch.searches);
  // Re-establish the first inventory, then move the router-only hit to the gateway search.
  largeInventory=false;
  routerOnly=false;
  await providerScout({refresh:true});
  moved=true;
  promoted='successor';
  const transitioned=await providerScout({refresh:true});
  const emptySearch=transitioned.repositorySearch.searches.find(row=>row.query.startsWith('router models'));
  assert.ok(emptySearch.observedAt);
  assert.deepEqual([emptySearch.count,emptySearch.distinctCount],[0,0]);
  assert.deepEqual(transitioned.electronHubTools.coverage,{models:6,freeIds:5,freeIdEligibility:{listed:1,noChatEndpoint:1,unsupported:1,unknown:2}});
  assert.deepEqual(transitioned.electronHubTools.newIds,['successor:free']);
  assert.deepEqual(transitioned.electronHubTools.noLongerListedIds,['worker:free']);
  const successor=(await findModelLeads('successor:free')).electronHubTools;
  assert.equal(successor.listing,'listed');
  assert.equal(successor.offers[0].requestCoefficient,null);
  assert.equal((await findModelLeads('text:free')).electronHubTools.listing,'no_matching_promotion');
  assert.equal(fresh.electronHubTools.requestCoefficientChanges,null);
  assert.deepEqual(transitioned.electronHubTools.requestCoefficientChanges,[]);
  const promotion=transitioned.huggingFacePromotions;
  assert.deepEqual(promotion.newIds,['sample/model:successor']);
  assert.deepEqual(promotion.noLongerListedIds,['sample/model:worker']);
  assert.ok(promotion.previousObservedAt);
  offline=true;
  assert.equal(promotion.entries[0].supportsStructuredOutput,false);
  assert.ok(!Object.hasOwn(promotion.entries[0],'contextLength'));
  assert.ok(!Object.hasOwn(promotion.entries[0],'maxCompletionTokens'));
  const stalePromotion=(await providerScout({refresh:true,summary:true})).huggingFacePromotions;
  assert.equal(stalePromotion.stale,true);
  assert.equal(stalePromotion.count,1);
  assert.equal(stalePromotion.entries,undefined);
  const electronSummary=(await providerScout({summary:true})).electronHubTools;
  assert.equal(electronSummary.entries,undefined);
  assert.equal(electronSummary.count,transitioned.electronHubTools.entries.length);
  assert.deepEqual(electronSummary.newIds,transitioned.electronHubTools.newIds);
  assert.deepEqual(electronSummary.noLongerListedIds,transitioned.electronHubTools.noLongerListedIds);
  assert.equal(stalePromotion.observedAt,promotion.observedAt);
  assert.deepEqual(stalePromotion.noLongerListedIds,promotion.noLongerListedIds);
  const afterFailure=(await findModelLeads('sample/model:successor')).huggingFacePromotions;
  assert.equal(afterFailure.stale,true);
  assert.deepEqual(afterFailure.offers,promotion.entries);
  assert.equal((await findModelLeads('sample/model:worker')).huggingFacePromotions.listing,'no_matching_promotion');
  offline=false;
  const unchanged=(await providerScout({refresh:true})).huggingFacePromotions;
  assert.deepEqual(unchanged.noLongerListedIds,[]);
  assert.deepEqual(unchanged.newIds,[]);
  for(const [before,after] of [[null,2],[2,3],[3,0],[0,null]]) {
    successorPricing=after===null ? {} : {type:'per_request',coefficient:after};
    const data=(await providerScout({refresh:true,summary:true})).electronHubTools;
    assert.deepEqual(data.newIds,[]);
    assert.deepEqual(data.noLongerListedIds,[]);
    assert.deepEqual(data.requestCoefficientChanges,[{id:'successor:free',before,after}]);
  }
  assert.equal(fresh.huggingFacePromotions.publishedLimitChanges,null);
  assert.deepEqual(promotion.publishedLimitChanges,[]);
  successorLimits={context_length:32000,max_completion_tokens:8192};
  assert.deepEqual((await providerScout({refresh:true})).huggingFacePromotions.publishedLimitChanges,[]);
  successorLimits={context_length:16000};
  const changedLimits=[
    {id:'sample/model:successor',field:'contextLength',before:32000,after:16000},
    {id:'sample/model:successor',field:'maxCompletionTokens',before:8192,after:null}
  ];
  const limitUpdate=(await providerScout({refresh:true,summary:true})).huggingFacePromotions;
  assert.deepEqual(limitUpdate.newIds,[]);
  assert.deepEqual(limitUpdate.publishedLimitChanges,changedLimits);
  offline=true;
  const unavailable=(await providerScout({refresh:true})).huggingFacePromotions;
  assert.equal(unavailable.stale,true);
  assert.deepEqual(unavailable.publishedLimitChanges,changedLimits);
  offline=false;
  assert.deepEqual((await providerScout({refresh:true})).huggingFacePromotions.publishedLimitChanges,[]);
  for(const [context_length,max_completion_tokens,status,exceeded,unknown] of [
    [64000,4000,'withinPublishedLimits',[],[]], [63999,10000,'exceeds',['endpointContext'],[]],
    [90000,null,'unknown',[],['completion']], [null,3999,'exceeds',['completion'],['endpointContext']],
    [64000,4001,'withinPublishedLimits',[],[]]
  ]) {
    successorLimits={context_length,max_completion_tokens};
    await providerScout({refresh:true});
    const report=await findModelLeads('sample/model:successor',{promptTokens:60000,outputTokens:4000});
    assert.deepEqual(report.huggingFacePromotions.offers[0].budgetCheck,{status,exceeded,unknown});
  }
  pageMode='complete';
  const paged=(await providerScout({refresh:true})).huggingFacePromotions;
  assert.equal(paged.stale,false);
  assert.deepEqual(paged.coverage,{models:2,providerRows:2,liveFreeStatus:{listed:2,notFree:0,unknown:0},liveFreeToolSupport:{listed:2,unsupported:0,unknown:0}});
  assert.ok(paged.entries.every(entry=>!Object.hasOwn(entry,'supportsStructuredOutput')));
  assert.deepEqual(paged.newIds,['first:fixture','second:fixture']);
  for(const mode of ['truncated','foreign','loop','conflict','overlap','singleQuoted','duplicate','contradictory']) {
    pageMode=mode;
    const incomplete=(await providerScout({refresh:true})).huggingFacePromotions;
    assert.equal(incomplete.stale,true);
    assert.deepEqual(incomplete.entries,paged.entries);
    assert.deepEqual(incomplete.coverage,paged.coverage);
    assert.deepEqual(incomplete.noLongerListedIds,paged.noLongerListedIds);
  }
  const beforeCorruption=(await providerScout({summary:true})).omniRouteRetired;
  assert.deepEqual(beforeCorruption.sourceUrlChanges,{added:[],removed:[]});
  corruptLedger=true;
  const corrupt=(await providerScout({refresh:true,summary:true})).omniRouteRetired;
  assert.equal(corrupt.stale,true);
  assert.equal(corrupt.observedAt,beforeCorruption.observedAt);
  assert.deepEqual(corrupt.sourceUrlChanges,beforeCorruption.sourceUrlChanges);
  corruptLedger=false;
  const restored=(await providerScout({refresh:true,summary:true})).omniRouteRetired;
  assert.equal(restored.stale,false);
  assert.deepEqual(restored.sourceUrlChanges,{added:[],removed:[]});
  assert.equal(fresh.groqDeprecations.noticeChanges,null);
  groqChange='moved';
  const movedNotice=(await providerScout({refresh:true,summary:true})).groqDeprecations;
  assert.deepEqual(movedNotice.noticeChanges,{added:[],removed:[]});
  groqChange='edited';
  const editedNotice=(await providerScout({refresh:true,summary:true})).groqDeprecations;
  assert.deepEqual(editedNotice.newIds,[]);
  assert.deepEqual(editedNotice.noticeChanges,{
    added:[{model:'older',shutdownDate:'2025-01-08',replacementText:'next',sourceLine:3}],
    removed:[{model:'older',shutdownDate:'2025-01-06',replacementText:'newer or other (text only)',sourceLine:4}]
  });
  offline=true;
  const staleNotice=(await providerScout({refresh:true})).groqDeprecations;
  assert.equal(staleNotice.stale,true);
  assert.deepEqual(staleNotice.noticeChanges,editedNotice.noticeChanges);
  const inventoryDir=join(home,'.free-sidekick','provider-sources','nvidia-inventory');
  const inventoryFile=readdirSync(inventoryDir).filter(name=>!name.endsWith('.failed.json')).sort().at(-1);
  const inventoryPath=join(inventoryDir,inventoryFile), inventoryBytes=readFileSync(inventoryPath);
  const inventorySnapshot=JSON.parse(inventoryBytes);
  for(const entries of [null,[],[null],[{id:42}],[{id:'duplicate'},{id:'duplicate'}]]) {
    await writeFile(inventoryPath,JSON.stringify({...inventorySnapshot,entries}));
    const lookup=await findModelLeads('exact/id');
    assert.equal(lookup.nvidiaInventory.listing,'unreadable_snapshot');
    assert.ok(lookup.nvidiaInventory.readError.includes(inventoryFile));
    assert.equal(lookup.omniRouteEvidence.listing,'listed');
    const comparison=await compareProviderLeads('nvidia');
    assert.equal(comparison.nvidiaInventory.count,null);
    assert.ok(comparison.sources.every(source=>source.nvidiaComparisonUnavailable.inventory==='unreadable_snapshot'));
  }
  await writeFile(inventoryPath,inventoryBytes);
  assert.equal((await compareProviderLeads('nvidia')).nvidiaInventory.count,inventorySnapshot.entries.length);
  for(const [id,field] of [['huggingface-promotions','huggingFacePromotions'],['electronhub-tools','electronHubTools']]) {
    const dir=join(home,'.free-sidekick','provider-sources',id);
    const file=readdirSync(dir).filter(name=>!name.endsWith('.failed.json')).sort().at(-1);
    const path=join(dir,file), saved=readFileSync(path);
    for(const contents of ['{',JSON.stringify({...JSON.parse(saved),entries:[null]})]) {
      await writeFile(path,contents);
      const report=await findModelLeads('exact/id');
      assert.equal(report[field].listing,'unreadable_snapshot');
      assert.equal(report[field].stale,true);
      assert.ok(report[field].readError.includes(file));
      assert.equal(report.omniRouteEvidence.listing,'listed');
    }
    await writeFile(path,saved);
  }
  const ledgerDir=join(home,'.free-sidekick','provider-sources','omniroute-evidence');
  const latestLedger=readdirSync(ledgerDir).filter(name=>!name.endsWith('.failed.json')).sort().at(-1);
  const previousLedger=readdirSync(ledgerDir).filter(name=>!name.endsWith('.failed.json')).sort().at(-2);
  const priorPath=join(ledgerDir,previousLedger);
  const priorBytes=readFileSync(priorPath);
  const prior=JSON.parse(priorBytes);
  for(const entry of prior.entries) for(const claim of entry.claims) delete claim.limitations;
  await writeFile(priorPath,JSON.stringify(prior));
  const limitOnly=(await findModelLeads('exact/id')).omniRouteEvidence;
  assert.deepEqual(limitOnly.claimChanges,[]);
  assert.deepEqual(limitOnly.summaryChanges,[]);
  assert.deepEqual(limitOnly.limitationChanges.map(({before,after})=>[before,after]),[[null,'Credits expire after the trial.']]);
  assert.equal(limitOnly.stale,true);
  delete prior.recordsLimitations;
  await writeFile(priorPath,JSON.stringify(prior));
  assert.equal((await findModelLeads('exact/id')).omniRouteEvidence.limitationChanges,null);
  await writeFile(priorPath,priorBytes);
  const ledgerPath=join(ledgerDir,latestLedger);
  const savedLedger=JSON.parse(readFileSync(ledgerPath,'utf8'));
  for(const field of ['sha256','gitBlob']) {
    const ledgerDigest={...savedLedger.ledgerDigest,[field]:[savedLedger.ledgerDigest[field]]};
    await writeFile(ledgerPath,JSON.stringify({...savedLedger,ledgerDigest}));
    const lookup=(await findModelLeads('exact/id')).omniRouteEvidence;
    assert.equal(lookup.listing,'unreadable_snapshot');
    assert.equal(lookup.claims,null);
    assert.ok(lookup.readError.includes(latestLedger));
  }
  await writeFile(ledgerPath,'{');
  const damagedLedger=(await findModelLeads('exact/id')).omniRouteEvidence;
  assert.equal(damagedLedger.listing,'unreadable_snapshot');
  assert.equal(damagedLedger.claims,null);
  assert.ok(damagedLedger.readError.includes(latestLedger));
  const noticeDir=join(home,'.free-sidekick','provider-sources','groq-deprecations');
  const latestNoticeFile=readdirSync(noticeDir).filter(name=>!name.endsWith('.failed.json')).sort().at(-1);
  const noticePath=join(noticeDir,latestNoticeFile);
  const original=JSON.parse(readFileSync(noticePath,'utf8'));
  const sample=original.entries[0], notice=sample.notices[0];
  for(const entries of [[],[null],[sample,sample],[{id:sample.id,notices:[]}],
    ...[{replacementText:9},{shutdownDate:'2025-02-31'},{sourceLine:0},{sectionUrl:'https://other.example/'}]
      .map(fields=>[{id:sample.id,notices:[{...notice,...fields}]}])]) {
    await writeFile(noticePath,JSON.stringify({...original,entries}));
    const damaged=await providerScout({summary:true});
    assert.equal(damaged.groqDeprecations.bundledRouteMatches,null);
    assert.equal(damaged.groqDeprecations.stale,true);
    assert.ok(damaged.nvidiaInventory.count>0);
    const lookup=(await findModelLeads(sample.id)).groqDeprecations;
    assert.equal(lookup.notices,null);
    assert.equal(lookup.readError,'Invalid Groq notices in saved provider snapshot groq-deprecations/'+latestNoticeFile);
  }
  offline=false;
  const repaired=(await providerScout({refresh:true})).groqDeprecations;
  assert.equal(repaired.stale,false);
  assert.equal(repaired.noticeChanges,null);
  assert.ok(repaired.previousReadError.includes(latestNoticeFile));
  assert.ok(repaired.entries.some(row=>row.id===sample.id));
  const compared=(await providerScout({refresh:true})).groqDeprecations;
  assert.deepEqual(compared.noticeChanges,{added:[],removed:[]});
  assert.equal(compared.previousReadError,undefined);
  const transfer=transitioned.repositorySearch;
  assert.deepEqual(transfer.newIds,['fixture/brand-new']);
  assert.equal(transfer.searches.find(s=>s.query.startsWith('gateway models')).distinctCount,2);
  assert.deepEqual(transfer.searches.find(s=>s.query.startsWith('gateway models')).newIds,
    ['Second-Page/Late-Hit','fixture/brand-new']);
  assert.ok(transfer.searches.every(s=>!Object.hasOwn(s,'baselineIds')));
});

test('model removal lookup preserves destination history through a failed refresh', async t => {
  const {refreshProviderLeads,findModelLeads}=await adapter();
  const home=await mkdtemp(join(tmpdir(),'minions-destination-history-'));
  for(const key of ['HOME','USERPROFILE']) {
    const previous=process.env[key];
    process.env[key]=home;
    t.after(()=>{ if(previous===undefined) delete process.env[key]; else process.env[key]=previous; });
  }
  t.after(()=>rm(home,{recursive:true,force:true}));
  const model='fixture/model';
  const template=data('mnfst').providers[0];
  const provider=(name,id)=>({...template,name,models:[{...template.models[0],id}]});
  let providers=[provider('Old',model),provider('Continuing',model),provider('Expanded','unrelated')];
  let status=200;
  t.mock.method(globalThis,'fetch',async()=>Response.json({lastUpdated:'2026-11-15',providers},{status}));
  const lookup=async()=>{
    const report=await findModelLeads(model);
    return {source:report.sources.find(row=>row.source==='mnfst'),guidance:report.removalGuidance};
  };
  await refreshProviderLeads('mnfst');
  assert.equal((await lookup()).guidance,undefined);
  providers=[provider('Continuing',model),provider('Expanded',model),provider('New directory entry',model)];
  await refreshProviderLeads('mnfst');
  const fresh=await lookup();
  assert.deepEqual(fresh.source.removals,[{provider:'old',quotaHistoryUri:'sidekick://providers/leads/model/fixture%2Fmodel/quota-history/mnfst/old',change:'provider_removed_from_source'}]);
  assert.deepEqual(Object.fromEntries(fresh.source.claims.map(row=>[row.provider,row.listedInPreviousSnapshot])),
    {continuing:true,expanded:false,'new-directory-entry':false});
  assert.match(fresh.guidance,/current provider evidence/);
  status=503;
  await assert.rejects(refreshProviderLeads('mnfst'));
  const stale=await lookup();
  assert.equal(stale.source.stale,true);
  for(const key of ['observedAt','previousObservedAt','removals','claims'])
    assert.deepEqual(stale.source[key],fresh.source[key]);
  status=200;
  await refreshProviderLeads('mnfst');
  const steady=await lookup();
  assert.equal(steady.source.stale,false);
  assert.equal(steady.source.removals,undefined);
  assert.equal(steady.guidance,undefined);
  assert.ok(steady.source.claims.every(row=>!Object.hasOwn(row,'listedInPreviousSnapshot')));
});

test('failure and recovery are scoped to a source and preserve its last good comparison', async t => {
  const {refreshProviderLeads, savedProviderLeads} = await adapter();
  const dir = await mkdtemp(join(tmpdir(),'minions-lead-history-'));
  for (const key of ['HOME','USERPROFILE']) {
    const previous = process.env[key];
    process.env[key] = dir;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  t.after(() => rm(dir,{recursive:true,force:true}));
  let status = 200;
  let doc = data('mnfst');
  t.mock.method(globalThis,'fetch', async () => Response.json(doc,{status}));
  const {savedReplacementCandidates,savedQuotaChanges}=await adapter();
  const {findModelLeads}=await adapter();
  const cold=await findModelLeads('unpublished/fixture');
  assert.ok(cold.sources.every(s=>s.listing==='no_snapshot'));
  assert.equal(cold.refreshCommand,'free-sidekick providers sources refresh');
  assert.equal(cold.documentedLeads,undefined);
  assert.equal(cold.omniRouteEvidence.claims,null);
  assert.equal(cold.omniRouteEvidence.listing,'no_snapshot');
  assert.equal(cold.huggingFacePromotions.listing,'no_snapshot');
  const bundled=await findModelLeads('Qwen/Qwen2.5-7B-Instruct');
  assert.deepEqual(bundled.documentedLeads,[{provider:'siliconflow',status:'research_only',
    source:'https://cloud.siliconflow.cn/open/models?types=chat',checkedAt:'2026-12-05',
    dossierUri:'sidekick://providers/research/siliconflow'}]);
  assert.ok(bundled.sources.every(source=>source.listing==='no_snapshot'));
  assert.equal((await findModelLeads('qwen/Qwen2.5-7B-Instruct')).documentedLeads,undefined);
  for (const source of cold.sources) assert.equal(source.refreshCommand,source.modelInventory
    ? 'free-sidekick providers sources refresh --source '+source.source : undefined);
  assert.equal((await savedQuotaChanges('mnfst')).quotaChanges,null);
  assert.equal((await savedReplacementCandidates('mnfst')).candidates,null);
  const {providerScout}=await adapter();
  status=503;
  await assert.rejects(refreshProviderLeads('mnfst'),/503/);
  const firstFailure=(await providerScout({summary:true})).catalogCoverage;
  assert.deepEqual(firstFailure,{catalogs:4,withSnapshot:0,failedWithoutSnapshot:1,staleSnapshots:0,candidateCount:null});
  status=200;
  const initial = await refreshProviderLeads('mnfst');
  const recovered=(await providerScout()).catalogCoverage;
  assert.equal(recovered.failedWithoutSnapshot,0);
  assert.equal(recovered.withSnapshot,1);
  assert.equal((await savedReplacementCandidates('mnfst')).candidates,null);
  assert.equal(initial.comparison,'baseline');
  // A prior Minions release saved this alias before it knew the curated provider.
  const folder=join(dir,'.free-sidekick','provider-sources','mnfst');
  const snapshot=join(folder,readdirSync(folder).find(name=>!name.endsWith('.failed.json')));
  const old=JSON.parse(readFileSync(snapshot,'utf8'));
  old.rows.find(row=>row.provider==='google-gemini').catalogId=null;
  for(const entry of providerNamed(old.rows,/llm7/i).modelLimits) entry.rateLimit='Not published';
  const oldText=JSON.stringify(old);
  await writeFile(snapshot,oldText);
  const upgraded=await savedProviderLeads('mnfst');
  assert.deepEqual(upgraded.rows,initial.rows);
  assert.ok(upgraded.rows.find(row=>row.provider==='google-gemini').curatedTerms);
  assert.equal(readFileSync(snapshot,'utf8'),oldText);
  const originalDoc=doc;
  for(const [badId,code] of [[doc.providers[0].models[0].id,'duplicate_model_id'],[42,'invalid_model_id']]) {
    doc=structuredClone(originalDoc);
    const models=doc.providers[0].models;
    const pointer='/providers/0/models/'+models.length+'/id';
    models.push({id:badId});
    await assert.rejects(refreshProviderLeads('mnfst'),error=>error.message.includes(pointer));
    const failure=await savedProviderLeads('mnfst');
    assert.deepEqual(failure.lastFailure.validation,{code,pointer});
    assert.deepEqual(failure.rows,initial.rows);
  }
  doc=originalDoc;
  status = 404;
  await assert.rejects(refreshProviderLeads('mnfst'),/404/);
  const stale = await savedProviderLeads('mnfst');
  assert.equal(stale.observedAt,initial.observedAt);
  assert.deepEqual(stale.rows,initial.rows);
  assert.equal(stale.changes,null);
  assert.equal(stale.stale,true);
  assert.equal((await savedReplacementCandidates('mnfst')).stale,true);
  assert.equal(stale.lastFailure.httpStatus,404);
  assert.ok(Number.isFinite(Date.parse(stale.lastFailure.observedAt)));
  assert.equal((await savedProviderLeads('free-llm-api-hub')).comparison,'no_snapshot');
  status = 200;
  doc = {...doc,providers:doc.providers.filter(p=>p.name!=='Groq')};
  const fresh = await refreshProviderLeads('mnfst');
  assert.deepEqual(fresh.changes.removedFromSource,['groq']);
  assert.deepEqual(fresh.changes.changed,[]);
  assert.equal(fresh.previousObservedAt,initial.observedAt);
  assert.equal(fresh.lastFailure,null);
  assert.equal(fresh.stale,false);
  assert.deepEqual((await savedReplacementCandidates('mnfst')).candidates,[]);
  const {savedLeadChanges}=await adapter();
  assert.deepEqual((await savedLeadChanges('mnfst')).changes.removedFromSource,['groq']);
  const {providerLeadChanges}=await adapter();
  const forGroq=await providerLeadChanges('groq');
  const groqSource=forGroq.sources.find(row=>row.source.id==='mnfst');
  assert.deepEqual(groqSource.changes,(await savedLeadChanges('mnfst')).changes);
  const modelLookup=async id=>(await (await adapter()).findModelLeads(id)).sources.find(row=>row.source==='mnfst');
  const disappeared=await modelLookup(groqSource.changes.removedProviderModels[0].models[0]);
  assert.deepEqual(disappeared.removals,[{provider:'groq',quotaHistoryUri:'sidekick://providers/leads/model/'+encodeURIComponent(groqSource.changes.removedProviderModels[0].models[0])+'/quota-history/mnfst/groq',change:'provider_removed_from_source'}]);
  assert.equal(disappeared.previousObservedAt,groqSource.previousObservedAt);
  assert.ok(groqSource.changes.removedProviderModels[0].models.length>0);
  assert.deepEqual(await providerLeadChanges('groq','mnfst'),{provider:'groq',sources:[groqSource]});
  await assert.rejects(providerLeadChanges('groq','invalid-catalog'),/source/i);
  const forOther=await providerLeadChanges('nvidia');
  assert.deepEqual(forOther.sources.find(row=>row.source.id==='mnfst').changes,
    {added:[],removedFromSource:[],changed:[]});
  const fixture=doc.providers.find(p=>p.models.some(m=>m.id));
  fixture.models=[{id:'stable',rateLimit:'5 RPM'},{id:'retired'},{id:'adjusted',rateLimit:'40 RPM'}];
  await refreshProviderLeads('mnfst');
  fixture.models=[{id:'stable',rateLimit:'5 RPM'},{id:'new'},{id:'adjusted',rateLimit:'20 RPM'}];
  await refreshProviderLeads('mnfst');
  const compact=await savedLeadChanges('mnfst');
  assert.deepEqual((await modelLookup('retired')).removals,
    [{provider:compact.changes.changed[0].provider,quotaHistoryUri:'sidekick://providers/leads/model/retired/quota-history/mnfst/'+compact.changes.changed[0].provider,change:'model_removed_from_listing'}]);
  assert.equal((await modelLookup('stable')).removals,undefined);
  assert.equal('rows' in compact,false);
  assert.equal(compact.changes.changed.length,1);
  assert.deepEqual((await savedQuotaChanges('mnfst')).quotaChanges,
    [{provider:compact.changes.changed[0].provider,model:'adjusted',before:'40 RPM',after:'20 RPM'}]);
  assert.deepEqual(compact.changes.changed[0].details,{
    models:{added:['new'],removedFromSource:['retired']},
    modelLimits:[
      {model:'adjusted',before:{rateLimit:'40 RPM'},after:{rateLimit:'20 RPM'}},
      {model:'retired',before:{rateLimit:null},after:null},
      {model:'new',before:null,after:{rateLimit:null}}
    ]
  });
  fixture.models.push({id:null,name:'Shared pool',rateLimit:'100 RPD'});
  await refreshProviderLeads('mnfst');
  fixture.models.at(-1).rateLimit='50 RPD';
  await refreshProviderLeads('mnfst');
  const sharedQuota=await savedQuotaChanges('mnfst');
  assert.deepEqual(sharedQuota.quotaChanges,[]);
  assert.deepEqual(sharedQuota.groupQuotaChanges,[{provider:compact.changes.changed[0].provider,
    before:[{label:'Shared pool',rateLimit:'100 RPD'}],after:[{label:'Shared pool',rateLimit:'50 RPD'}]}]);
  fixture.models=[{id:'a',name:'Solo'},{id:'b',name:'Shared'},{id:'c',name:'Shared'},
    {id:'still-listed',name:'Old ID stays'},{id:'retiring',name:'New ID existed'},{id:'already-listed',name:'Original label'}];
  await refreshProviderLeads('mnfst');
  fixture.models=[{id:'x',name:'Solo'},{id:'y',name:'Shared'},{id:'c',name:'Shared'},
    {id:'still-listed',name:'Changed label'},{id:'fresh',name:'Old ID stays'},{id:'already-listed',name:'New ID existed'}];
  await refreshProviderLeads('mnfst');
  assert.deepEqual((await savedLeadChanges('mnfst')).changes.changed[0].sameNameCandidates,
    [{name:'Solo',removed:'a',added:'x'}]);
  assert.deepEqual((await savedReplacementCandidates('mnfst')).candidates,
    [{provider:(await savedLeadChanges('mnfst')).changes.changed[0].provider,name:'Solo',removed:'a',added:'x'}]);
  doc=data('free-llm-api-hub');
  await refreshProviderLeads('free-llm-api-hub');
  const hubGroq=doc.providers.find(p=>p.id==='groq');
  const originalQuota=hubGroq.limits.summary;
  hubGroq.limits.summary='Shared limit under review';
  await refreshProviderLeads('free-llm-api-hub');
  const providerQuota=await savedQuotaChanges('free-llm-api-hub');
  assert.deepEqual(providerQuota.quotaChanges,[]);
  assert.deepEqual(providerQuota.providerQuotaChanges,[{provider:'groq',before:originalQuota,after:hubGroq.limits.summary}]);
  hubGroq.limits.summary=originalQuota;
  await refreshProviderLeads('free-llm-api-hub');
  t.mock.method(globalThis,'fetch',()=>{throw Error('comparison must use saved data');});
  const {compareProviderLeads,uncataloguedProviderLeads}=await adapter();
  const discovery=await uncataloguedProviderLeads();
  assert.equal(discovery.sources.find(s=>s.source==='open-free-llm-api').observedAt,null);
  assert.ok(discovery.candidates.some(c=>c.provider==='aion-labs'));
  assert.ok(!discovery.candidates.some(c=>['mistral','google-gemini','google-ai-studio'].includes(c.provider)));
  for(const {provider,sources,comparisonUri} of discovery.candidates) {
    assert.equal(comparisonUri,'sidekick://providers/leads/provider/'+provider);
    const detail=await compareProviderLeads(provider);
    assert.deepEqual(detail.sources.filter(s=>s.listing==='listed').map(s=>s.source),sources);
  }
  const modelReport=await findModelLeads('openai/gpt-oss-120b');
  const hubSource=modelReport.sources.find(s=>s.source==='free-llm-api-hub');
  assert.equal(hubSource.claims.find(c=>c.provider==='groq').sourceCheckedAt,'2026-09-25');
  const groqClaim=hubSource.claims.find(c=>c.provider==='groq');
  assert.equal(groqClaim.providerRateLimit,doc.providers.find(p=>p.id==='groq').limits.summary);
  assert.equal(groqClaim.rateLimit,null);
  assert.deepEqual(groqClaim.providerApi,{protocols:['openai-chat'],responsesApi:true});
  assert.equal(groqClaim.unassignedGroupLimits,undefined);
  const scopeLookup=await findModelLeads('Qwen/Qwen3.5-27B');
  const scopeClaim=scopeLookup.sources.find(s=>s.source==='mnfst').claims.find(c=>c.provider==='modelscope');
  assert.equal(scopeClaim.rateLimit,'2,000 RPD total; <=500 RPD/model (dynamic)');
  assert.deepEqual(scopeClaim.unassignedGroupLimits,[
    {label:'+ API-Inference-enabled models',rateLimit:'Dynamic quotas + dynamic concurrency'}
  ]);
  assert.equal(groqClaim.listedLimitsUrl,'https://console.groq.com/docs/rate-limits');
  assert.equal(groqClaim.cardRequired,null);
  assert.equal(groqClaim.quotaHistoryUri,'sidekick://providers/leads/model/openai%2Fgpt-oss-120b/quota-history/free-llm-api-hub/groq');
  assert.equal(groqClaim.dossierUri,'sidekick://providers/research/groq');
  for(const [provider,expected] of [['cerebras',true],['google-ai-studio',false]]) {
    const model=doc.providers.find(row=>row.id===provider).models[0].id;
    const lookup=await findModelLeads(model);
    const source=lookup.sources.find(item=>item.source==='free-llm-api-hub');
    assert.equal(source.claims.find(claim=>claim.provider===provider).cardRequired,expected);
    if (provider==='google-ai-studio') assert.equal(source.claims.find(claim=>claim.provider===provider).dossierUri,'sidekick://providers/research/gemini');
  }
  assert.equal(hubSource.sourceUpdatedAt,null);
  assert.equal(modelReport.sources.find(s=>s.source==='mnfst').sourceUpdatedAt,data('mnfst').lastUpdated);
  assert.equal(modelReport.sources.find(s=>s.source==='open-free-llm-api').sourceUpdatedAt,null);
  assert.equal(modelReport.sources.find(s=>s.source==='open-free-llm-api').modelInventory,false);
  assert.equal(hubSource.listing,'listed');
  assert.equal(hubSource.refreshCommand,undefined);
  assert.equal(modelReport.sources.find(s=>s.source==='open-free-llm-api').listing,'no_snapshot');
  assert.equal(modelReport.refreshCommand,undefined);
  const baseId='nvidia/nemotron-3-ultra-550b-a55b';
  const baseLookup=(await findModelLeads(baseId)).sources.find(s=>s.source==='mnfst');
  assert.equal(baseLookup.listedFreeVariant,baseId+':free');
  const expectedProviders=id=>data('mnfst').providers.filter(p=>p.models.some(m=>m.id===id)).length;
  assert.equal(baseLookup.claims.length,expectedProviders(baseId));
  const freeLookup=(await findModelLeads(baseId+':free')).sources.find(s=>s.source==='mnfst');
  assert.equal(freeLookup.listedFreeVariant,undefined);
  assert.equal(freeLookup.claims.length,expectedProviders(baseId+':free'));
  const inventory=new Set(data('mnfst').providers.flatMap(p=>p.models.map(m=>m.id)).filter(Boolean));
  for(const id of [...inventory].filter(id=>id.endsWith(':free'))) {
    const base=id.slice(0,-5);
    const snapshot=(await findModelLeads(base)).sources.find(s=>s.source==='mnfst');
    assert.equal(snapshot.listedFreeVariant,id);
    assert.equal(snapshot.claims.length,expectedProviders(base));
  }
  const missing=await findModelLeads('unpublished/fixture');
  assert.equal(missing.sources.find(s=>s.source==='free-llm-api-hub').listing,'absent_from_snapshot');
  assert.ok(missing.sources.every(s=>!s.listedFreeVariant && !s.claims.length));
  const typo=await findModelLeads('OPENAI/GPT-OSS-120B');
  assert.ok(typo.sources.every(s=>s.claims.length===0));
  assert.deepEqual(typo.sources.find(s=>s.source==='free-llm-api-hub').caseVariants,['openai/gpt-oss-120b']);
  assert.equal(hubSource.caseVariants,undefined);
  assert.equal(hubSource.qualifiedIds,undefined);
  const bare=(await findModelLeads('gpt-oss-120b')).sources.find(s=>s.source==='free-llm-api-hub');
  assert.deepEqual(bare.qualifiedIds,['@cf/openai/gpt-oss-120b','openai/gpt-oss-120b']);
  assert.deepEqual(bare.claims.map(c=>c.provider),doc.providers.filter(p=>p.models.some(m=>m.id==='gpt-oss-120b')).map(p=>p.id).sort());
  for(const query of ['gpt-oss','gpt-oss-120b:free','absent/gpt-oss-120b','GPT-OSS-120B']) {
    assert.ok((await findModelLeads(query)).sources.every(s=>!s.qualifiedIds));
  }
  assert.ok((await findModelLeads('OPENAI/GPT-OSS')).sources.every(s=>!s.caseVariants && !s.claims.length));
  const summary=await compareProviderLeads('groq');
  assert.deepEqual(summary.sources.map(s=>s.listing),['absent_from_snapshot','listed','no_snapshot','no_snapshot']);
  const aliases=await compareProviderLeads('google-ai-studio');
  assert.equal(summary.apiBaseUrlVariants,undefined);
  assert.deepEqual(aliases.apiBaseUrlVariants,[
    {url:'https://generativelanguage.googleapis.com/v1beta',sources:[{source:'mnfst',stale:false}]},
    {url:'https://generativelanguage.googleapis.com/v1beta/openai/',sources:[{source:'free-llm-api-hub',stale:false}]},
  ]);
  assert.equal(aliases.catalogId,'gemini');
  assert.equal(discovery.sources.find(s=>s.source==='mnfst').sourceUpdatedAt,data('mnfst').lastUpdated);
  assert.equal(discovery.sources.find(s=>s.source==='free-llm-api-hub').sourceUpdatedAt,null);
  assert.ok(discovery.candidates.every(c=>c.staleSources===undefined));
  await assert.rejects(refreshProviderLeads('mnfst'));
  const afterFailure=await uncataloguedProviderLeads();
  const staleModel=(await findModelLeads('gpt-oss:20b')).sources.find(s=>s.source==='mnfst');
  assert.equal(staleModel.stale,true);
  assert.equal(staleModel.refreshCommand,'free-sidekick providers sources refresh --source mnfst');
  assert.ok(discovery.candidates.some(c=>c.sources.includes('mnfst')));
  assert.deepEqual(afterFailure.candidates,discovery.candidates.map(c=>c.sources.includes('mnfst')
    ? {...c,staleSources:['mnfst']} : c));
  assert.deepEqual(aliases.sources.flatMap(s=>s.claims.map(row=>row.provider)),['google-gemini','google-ai-studio']);
  t.mock.method(globalThis,'fetch',async()=>Response.json(data('open-free-llm-api')));
  await refreshProviderLeads('open-free-llm-api');
  const aggregate=(await findModelLeads('unpublished/fixture')).sources.find(s=>s.source==='open-free-llm-api');
  assert.equal(aggregate.listing,'no_model_inventory');
  t.mock.method(globalThis,'fetch',async()=>Response.json(data('mnfst')));
  const damagedName=readdirSync(folder).filter(name=>!name.endsWith('.failed.json')).sort().at(-1);
  const damagedFile=join(folder,damagedName);
  await writeFile(damagedFile,'{broken');
  await assert.rejects(refreshProviderLeads('mnfst'),error=>
    error.message.includes('Saved a new mnfst snapshot') && error.message.includes('mnfst/'+damagedName));
  const scoutDue=async()=>(await providerScout({due:true})).refreshResults.find(row=>row.source==='mnfst');
  assert.equal((await scoutDue()).comparison,'compared');
  assert.equal((await scoutDue()).comparison,'recent_attempt');
  assert.equal(readFileSync(damagedFile,'utf8'),'{broken');
});

test('retired Mistral direct API remains researchable without offering a free route', async t => {
  const {providerDossier}=await import('./discovery.mjs');
  const {delegate}=await import('./worker.mjs');
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network request');});
  const dossier=await providerDossier('mistral',{offline:true});
  assert.equal(dossier.status,'research_only');
  assert.deepEqual(dossier.routes,[]);
  assert.equal(dossier.userActionToEnable,null);
  assert.ok(dossier.curated.officialSources.includes('https://docs.mistral.ai/admin/billing-usage/usage-limits/'));
  await assert.rejects(delegate({onlyRoute:'codestral',nativeFallback:false,task:'Read the fixture',terminalOutput:'sample'}),
    /Unknown onlyRoute ID/);
  assert.equal(network.mock.callCount(),0);
});

test('ambiguous announcement metadata preserves the last verified feed until recovery', async t => {
  const {providerScout,savedAnnouncements}=await adapter();
  const home=await mkdtemp(join(tmpdir(),'minions-feed-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  for(const key of ['HOME','USERPROFILE']) {
    const original=process.env[key];
    process.env[key]=home;
    t.after(()=>{ if(original===undefined) delete process.env[key]; else process.env[key]=original; });
  }
  const valid=readFileSync(new URL('./bench/fixtures/free-llm-com.changelog.xml',import.meta.url),'utf8');
  const ambiguous=valid.replace('</pubDate>','</pubDate><pubDate>Fri, 04 Dec 2026 12:00:00 GMT</pubDate>');
  let feed=ambiguous;
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('/changelog-feed')
    ? new Response(feed) : new Response(null,{status:503}));
  const now=new Date('2026-12-03T23:59:59Z');
  async function scan() {
    const {changelog,searchBrief}=await providerScout({refresh:true,summary:true,now});
    const warning=searchBrief.actions.find(action=>action.startsWith('The directory feed'));
    if(feed===valid) assert.equal(warning,undefined);
    else if(changelog.observedAt) assert.match(warning,/stale.*cached announcements.*observedAt/);
    else assert.match(warning,/unavailable.*count as unknown/);
    return savedAnnouncements('provider_removed',now);
  }
  const first=await scan();
  assert.equal(first.entries,null);
  assert.equal(first.observedAt,null);
  assert.equal(first.lastFailure.reason,'Ambiguous feed pubDate');
  feed=valid;
  const baseline=await scan();
  assert.ok(baseline.entries.length>0);
  feed=ambiguous;
  const stale=await scan();
  assert.equal(stale.stale,true);
  assert.equal(stale.observedAt,baseline.observedAt);
  assert.deepEqual(stale.entries,baseline.entries);
  assert.equal(stale.lastFailure.reason,'Ambiguous feed pubDate');
  feed=valid;
  const recovered=await scan();
  assert.equal(recovered.stale,false);
  assert.equal(recovered.lastFailure,null);
  assert.deepEqual(recovered.entries,baseline.entries);
  const comparison=(await providerScout({now})).changelog;
  assert.equal(comparison.previousObservedAt,baseline.observedAt);
  assert.equal(comparison.observedAt,recovered.observedAt);
  feed=ambiguous;
  await scan();
  const retained=(await providerScout({summary:true,now})).changelog;
  assert.equal(retained.stale,true);
  assert.equal(retained.previousObservedAt,baseline.observedAt);
  assert.equal(retained.observedAt,recovered.observedAt);
  assert.deepEqual(retained.newIds,comparison.newIds);
  const folder=join(home,'.free-sidekick','provider-sources','directory-feed');
  const latest=readdirSync(folder).filter(name=>!name.endsWith('.failed.json')).sort().at(-1);
  await writeFile(join(folder,latest),'{private-corrupt-fixture');
  const summary=await providerScout({summary:true,now});
  const announcements=await savedAnnouncements('provider_removed',now);
  for(const result of [summary.changelog,announcements]) {
    assert.equal(result.stale,true);
    assert.equal(result.observedAt,null);
    assert.equal(result.readError,'Invalid JSON in saved provider snapshot directory-feed/'+latest);
  }
  assert.equal(summary.changelog.recentEventCounts,null);
  assert.deepEqual(summary.repositorySearch.coverage,{queries:4,withSnapshot:0,failedWithoutSnapshot:4,staleSnapshots:0});
  assert.equal(announcements.entries,null);
  assert.ok(summary.searchBrief.queries.length);
  const validEntry=baseline.entries[0];
  for(const entries of [[], [null], [validEntry,validEntry], [{...validEntry,id:'event\t42'}], [{...validEntry,id:'event\ud800'}], [{...validEntry,url:'not a URL'}],
    [{...validEntry,publishedAt:'2'}], [{...validEntry,url:'https://secret@free-llm.com/changelog'}]]) {
    await writeFile(join(folder,latest),JSON.stringify({observedAt:baseline.observedAt,entries}));
    const result=await savedAnnouncements('provider_removed',now);
    assert.equal(result.entries,null);
    assert.equal(result.readError,'Invalid announcements in saved provider snapshot directory-feed/'+latest);
  }
  await writeFile(join(folder,latest),JSON.stringify({observedAt:baseline.observedAt,entries:[validEntry]}));
  assert.deepEqual((await savedAnnouncements('provider_removed',now)).entries,[validEntry]);
});

test('offer notes supersede deadlines only on the same source page', async t=>{
  const {providerScout}=await adapter();
  const {saveProviderFinding}=await import('./discovery.mjs');
  const home=await mkdtemp(join(tmpdir(),'minions-local-deadlines-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  for(const key of ['HOME','USERPROFILE']) {
    const old=process.env[key];
    process.env[key]=home;
    t.after(()=>{ if(old===undefined) delete process.env[key]; else process.env[key]=old; });
  }
  const note=(page,checkedAt,extra)=>saveProviderFinding('fixture-offers',{
    source:'https://example.org/'+page,checkedAt,claim:'Public fixture',...extra});
  const ends=async()=>(await providerScout({summary:true,now:new Date('2026-12-07T00:00:00Z')}))
    .searchBrief.scheduledOfferEnds.filter(row=>row.provider==='fixture-offers')
    .map(row=>[row.source,row.scheduledEnd,row.recheckDue]).sort();
  await note('a','2026-12-01',{offer:'trial',scheduledEnd:'2026-12-04'});
  await note('b','2026-12-02',{offer:'trial',scheduledEnd:'2026-12-09'});
  await note('a','2026-12-03',{});
  await note('b','2026-12-04',{offer:'unknown'});
  assert.deepEqual(await ends(),[['https://example.org/a','2026-12-04',true],['https://example.org/b','2026-12-09',false]]);
  await note('a','2026-12-05',{offer:'paused_or_ended'});
  assert.deepEqual(await ends(),[['https://example.org/b','2026-12-09',false]]);
  const trial={offer:'trial',scheduledEnd:'2026-12-09'};
  assert.equal((await note('b','2026-12-02',{...trial,offerId:'winter'})).saved,true);
  assert.equal((await note('b','2026-12-02',{...trial,offerId:'summer'})).saved,true);
  assert.equal((await note('b','2026-12-02',{...trial,offerId:'winter'})).saved,false);
  await note('b','2026-12-06',{offer:'paused_or_ended',offerId:'winter'});
  const {searchBrief}=await providerScout({summary:true,now:new Date('2026-12-07T00:00:00Z')});
  assert.deepEqual(searchBrief.scheduledOfferEnds.filter(row=>row.provider==='fixture-offers')
    .map(row=>row.offerId ?? 'unlabelled').sort(),['summer','unlabelled']);
  await assert.rejects(note('b','2026-12-06',{...trial,offerId:'Invalid ID'}),/offer ID/);
  await assert.rejects(note('b','2026-12-06',{offerId:'winter'}),/offer type/);
  const {providerDeadlines}=await adapter();
  const {recordedProviderLeads}=await import('./discovery.mjs');
  await note('future-only','9999-12-31',{offer:'paid'});
  const latest=leads=>leads.find(row=>row.provider==='fixture-offers')?.latestFinding;
  assert.notEqual(latest(await recordedProviderLeads())?.checkedAt,'9999-12-31');
  assert.equal(latest(await recordedProviderLeads('9999-12-31')).checkedAt,'9999-12-31');
  await assert.rejects(recordedProviderLeads('2099-02-30'),/valid UTC calendar date/);
  const closures=async day=>(await providerDeadlines(day)).closed
    .filter(row=>row.provider==='fixture-offers').map(row=>row.offerId ?? row.source).sort();
  assert.deepEqual(await closures('2026-12-04'),[]);
  await note('never-scheduled','2026-12-06',{offer:'paid'});
  assert.deepEqual(await closures('2026-12-06'),['https://example.org/a','winter']);
  await note('b','2026-12-07',{offer:'unknown',offerId:'winter'});
  assert.deepEqual(await closures('2026-12-07'),['https://example.org/a','winter']);
  await note('b','2026-12-08',{...trial,offerId:'winter'});
  assert.deepEqual(await closures('2026-12-08'),['https://example.org/a']);
  await note('b','2026-12-08',{offer:'paid',offerId:'winter'});
  const reminders=async day=>{
    const {due,upcoming}=await providerDeadlines(day);
    return [...due,...upcoming].filter(row=>row.provider==='fixture-offers');
  };
  const disputed=(await reminders('2026-12-08')).find(row=>row.offerId==='winter');
  assert.deepEqual(disputed.conflictingFindings.map(note=>note.offer).sort(),['paid','trial']);
  assert.ok((await reminders('2026-12-08')).filter(row=>row.offerId!=='winter').every(row=>!row.conflictingFindings));
  await note('b','2026-12-09',{offer:'unknown',offerId:'winter'});
  assert.ok((await reminders('2026-12-09')).find(row=>row.offerId==='winter').conflictingFindings);
  await note('b','2026-12-10',{...trial,offerId:'winter',scheduledEnd:'2026-12-15'});
  assert.equal((await reminders('2026-12-10')).find(row=>row.offerId==='winter').conflictingFindings,undefined);
  await note('b','2026-12-10',{...trial,offerId:'winter',scheduledEnd:'2026-12-16'});
  await note('b','2026-12-10',{...trial,offerId:'winter',scheduledEnd:'2026-12-15',claim:'Second observation'});
  const ambiguousEnds=(await reminders('2026-12-10')).filter(row=>row.offerId==='winter');
  assert.deepEqual(ambiguousEnds.map(row=>row.scheduledEnd).sort(),['2026-12-15','2026-12-16']);
  for(const row of ambiguousEnds) assert.deepEqual(row.conflictingFindings.map(f=>f.scheduledEnd).sort(),
    ['2026-12-15','2026-12-15','2026-12-16']);
  const scheduled=async(day='2026-12-09')=>{
    const {due,upcoming}=await providerDeadlines(new Date(day+'T00:00:00Z'));
    return [...due,...upcoming].filter(row=>row.provider==='hetzner');
  };
  const [bundled]=await scheduled();
  const update=(checkedAt,extra)=>saveProviderFinding('hetzner',{source:bundled.source,checkedAt,claim:'Synthetic recheck',...extra});
  await update('2026-12-04',{offer:'trial',scheduledEnd:'2026-12-06'});
  assert.deepEqual(await scheduled(),[bundled]);
  await update('2026-12-08',{offer:'unknown'});
  assert.deepEqual(await scheduled(),[bundled]);
  await update('2026-12-09',{offer:'trial',scheduledEnd:'2026-12-12'});
  await update('2026-12-10',{offer:'unknown'});
  assert.deepEqual((await scheduled()).map(row=>row.scheduledEnd),['2026-12-12']);
  await update('2026-12-12',{offer:'paused_or_ended'});
  await update('2026-12-13',{offer:'unknown'});
  assert.deepEqual((await scheduled('2026-12-11')).map(row=>row.scheduledEnd),['2026-12-12']);
  assert.deepEqual(await scheduled('2026-12-13'),[]);
  assert.deepEqual(await scheduled('2026-12-08'),[bundled]);
  assert.deepEqual((await scheduled('2026-12-04')).map(row=>row.scheduledEnd),['2026-12-06']);
  assert.deepEqual(await scheduled('2026-12-03'),[]);
  await update(bundled.checkedAt,{offer:'trial',scheduledEnd:bundled.scheduledEnd});
  const confirmed=await scheduled(bundled.checkedAt);
  assert.equal(confirmed.length,1);
  assert.equal(confirmed[0].scheduledEnd,bundled.scheduledEnd);
  assert.equal(confirmed[0].origin,'local_note');
});

test('exact model lookup scopes a provider shutdown and its recommended successor',async()=>{
  const {findModelLeads}=await adapter();
  const {providerDeprecations}=await findModelLeads('qwen/qwen3.6-27b');
  assert.deepEqual(providerDeprecations.map(n=>[n.provider,n.shutdownDate,n.recommendedModels]),
    [['groq','2026-09-14',['qwen/qwen3.8-27b']]]);
  assert.match(providerDeprecations[0].scope,/committed-spend/);
  assert.equal(providerDeprecations[0].source,'https://console.groq.com/docs/deprecations');
  for(const id of ['qwen/qwen3.8-27b','qwen/Qwen3.6-27b'])
    assert.equal((await findModelLeads(id)).providerDeprecations,undefined);
});
