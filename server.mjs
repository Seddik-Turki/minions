import {benchmarkUri,manualPrefix,manualSectionText,readmePrefix,readmeSectionText,receiptPrefix,receiptFiles,linkedUris,replayPrefix,replayFiles,sourcePrefix,sourceFiles,benchmarkSourceLine,referenceSections,searchReference,benchmarkSections,benchmarkChildren,benchmarkPage,benchmarkOverview,nestedTopicUri,matchingBenchmarks,suggestBenchmarks,findBenchmarks} from './benchmark-catalog.mjs';
import {isUtf8} from 'node:buffer';
import {ambiguousJsonField,findJsonRecords,readJsonPointer,receiptKeyCounts,receiptOutline,validJsonPointer} from './json-pointer.mjs';
import {formatUsage,readAnswerReviews,readFailureReasons,readProviderModelUsage,usageSummary} from './usage.mjs';
import readline from 'node:readline';
import {readRuntimeIdentity,runtimeFingerprint} from './runtime-identity.mjs';
import {randomUUID} from 'node:crypto';
import {observations} from './bin/history.mjs';
import {compareLogFixtures,coverageProbeFixture,logProbeFixture,qualifyLogFixtures} from './probe-fixture.mjs';
import {readFile} from 'node:fs/promises';
import {workerHistoryPath,delegate,workerNamePattern,probeVerificationFailure,capabilityReport,remember,routes,applyFallbackPolicy,reviewAnswer,listWorkspace,modelRoster,catalog} from './worker.mjs';
import {countCaptureText,readCaptureRows,captureMetadata,listCaptures,validCaptureId} from './bin/capture-output.mjs';
import {createJobs,servedAttemptUsage} from './jobs.mjs';
import {openRouterDiscoveryReport,openRouterFreeModelId,providerSummary,providerResearchIndex,providerSetup,providerDossier,realDate,validProviderId,savedProviderChanges} from './discovery.mjs';
import {savedOfferConditions,providerDeadlines,providerScout,savedAnnouncements,validAnnouncementId,announcementTypes,communitySources,findModelLeads,validListedModel,compareProviderLeads,providerLeadChanges,savedLeadChanges,savedCreditTerms,quotaCutoffTime,savedModelQuotaHistory,savedQuotaChanges,savedReplacementCandidates,savedProviderLeads,uncataloguedProviderLeads} from './provider-sources.mjs';
import {discoverDocs} from './public-docs.mjs';
import {ignoredAddressTimeoutOverride} from './bin/network-defaults.mjs';
import {getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';

const jobs=createJobs();
const receiptEvidence=' Verify claims against sourceLines copied by Minions from the input. Read more if needed.';
let notifySink=message=>process.stdout.write(JSON.stringify(message)+'\n');
// Keep the startup snapshot even if the checkout changes under this server.
// An oversized row cannot fit even before UTF-8 replacement expands it.
function fittingCaptureRadius(records,line,requested) {
  const ringBytes=Array(requested+1).fill(0);
  for(const row of records) {
    const size=row.bytes.length;
    ringBytes[Math.abs(row.line-line)]+=size>4096 ? size : Buffer.byteLength(row.bytes.toString('utf8'));
  }
  let total=0;
  for(let radius=0;radius<=requested;radius++) {
    total+=ringBytes[radius];
    if(total>4096) return radius===0 ? null : radius-1;
  }
  return requested;
}

const runtimeIdentity = await readRuntimeIdentity();
const {version} = runtimeIdentity;
const servingRuntime=runtimeFingerprint(runtimeIdentity);
const referenceUri='sidekick://reference';
const resources=[
  {uri:referenceUri,name:'Index of delegation reference sections',mimeType:'application/json'},
  {uri:benchmarkUri+'/page/1',name:'Browse benchmark topics, ten per page',mimeType:'application/json'},
  {uri:benchmarkUri,name:'Full index of packaged benchmark topics and evidence',mimeType:'application/json'},
  {uri:'sidekick://providers/free/vision',name:'Hosted candidates advertising image input, tool calling and zero listed prices; account access unverified',mimeType:'application/json'},
  {uri:'sidekick://providers/free',name:'Zero-price model listings grouped by access requirements; refreshed daily on read',mimeType:'application/json'},
  {uri:'sidekick://providers/research',name:'Bundled public research on provider eligibility, with dates and dossier links',mimeType:'application/json'},
  {uri:'sidekick://providers/deadlines',name:'Due and upcoming provider offer checks',mimeType:'application/json'},
  {uri:'sidekick://providers/offer-conditions',name:'Saved OmniRoute conditions grouped by exact terms',mimeType:'application/json'},
  {uri:'sidekick://providers/scout/summary',name:'Compact provider discovery report',mimeType:'application/json'},
  {uri:'sidekick://providers/scout',name:'New provider leads and host web-search brief',mimeType:'application/json'},
  {uri:'sidekick://providers/leads/uncatalogued',name:'Providers outside the Minions catalog found in saved community sources',mimeType:'application/json'},
  {uri:'sidekick://providers/leads/free-llm-com/credits',name:'Saved publisher credit wording from free-llm.com',mimeType:'application/json'},
  ...communitySources.map(({id})=>({uri:'sidekick://providers/leads/'+id+'/quotas',name:'Changed quota claims for retained models from '+id,mimeType:'application/json'})),
  ...communitySources.map(({id})=>({uri:'sidekick://providers/leads/'+id+'/replacements',name:'Possible model ID replacements from '+id,mimeType:'application/json'})),
  ...communitySources.map(({id})=>({uri:'sidekick://providers/leads/'+id+'/changes',name:'Compact saved listing changes from '+id,mimeType:'application/json'})),
  ...communitySources.map(({id})=>({uri:'sidekick://providers/leads/'+id,name:'Saved community leads from '+id,mimeType:'application/json'})),
  {uri:'sidekick://providers/leads',name:'Community free-tier leads and changes from saved snapshots; refresh explicitly and verify official terms before use',mimeType:'application/json'},
  {uri:'sidekick://providers/changes',name:'What the last saved catalog refresh added, removed or changed; read from the saved snapshot, never refreshed',mimeType:'application/json'},
  {uri:'sidekick://workspace/captures',name:'Recent retained stdout and stderr capture paths in this workspace',mimeType:'application/json'},
  {uri:'sidekick://session/network',name:'Running server address selection settings',mimeType:'application/json'},
  {uri:'sidekick://session/runtime/fingerprint',name:'Compact startup fingerprint for benchmark receipts',mimeType:'application/json'},
  {uri:'sidekick://session/runtime',name:'Running package version and startup hashes of shipped root and bin modules and routing catalogs',mimeType:'application/json'},
  {uri:'sidekick://session/capabilities',name:'Enabled workers, supported tasks and recent performance by task',mimeType:'application/json'},
  {uri:'sidekick://usage/summary',name:'Local worker usage and estimated capture token equivalents',mimeType:'application/json'},
  {uri:'sidekick://session/usage',name:'Sidekick session usage and last observed quota',mimeType:'application/json'},
  {uri:'skill://sidekick-usage/SKILL.md',name:'Minions usage dashboard guide',mimeType:'text/markdown'},
  {uri:'skill://free-sidekick/SKILL.md',name:'Free sidekick delegation guide',mimeType:'text/markdown'},
  {uri:'skill://free-sidekick/MODELS.md',name:'Free model capabilities and provider policies',mimeType:'text/markdown'},
  {uri:'skill://free-sidekick/REFERENCE.md',name:'Free sidekick reference: inputs, receipts, status codes',mimeType:'text/markdown'}
];
// Read-only provider dossier, the same JSON as free-sidekick providers inspect <id>. Discovered through
// resources/templates/list rather than tools/list, so the tool surface stays lean.
const captureIdPrefix='sidekick://workspace/captures/id/';
const captureBeforePrefix='sidekick://workspace/captures/before/';
const announcementPrefix='sidekick://providers/announcements/';
const leadModelPrefix='sidekick://providers/leads/model/';
const leadProviderPrefix='sidekick://providers/leads/provider/';
const offerConditionsPrefix='sidekick://providers/offer-conditions/';
const setupPrefix='sidekick://providers/setup/';
const deadlinePrefix='sidekick://providers/deadlines/';
const researchPrefix='sidekick://providers/research/';
const inspectPrefix='sidekick://providers/inspect/';
// The last saved comparison, from disk only (no refresh, no request). The local snapshot path is left out.
// comparison: no_snapshot (nothing saved yet), baseline (first refresh, nothing earlier to compare),
// unknown (saved before change tracking, so a missing list is not zero), or compared (empty lists mean no change).
async function savedChangesResource() {
  const saved=await savedProviderChanges();
  if(!saved) return {available:false,comparison:'no_snapshot',
    reason:'No readable saved provider catalog. Run free-sidekick providers refresh (a public catalog request) to create one.'};
  const age=Date.now()-Date.parse(saved.observedAt);
  const lists={added:saved.added,removed:saved.removed,changed:saved.changed};
  const complete=Object.values(lists).every(Array.isArray);
  const baseline=saved.previousObservedAt===null;
  return {available:true,comparison:baseline?'baseline':complete?'compared':'unknown',source:saved.source,observedAt:saved.observedAt,
    ...(Object.hasOwn(saved,'previousObservedAt')?{previousObservedAt:saved.previousObservedAt}:{}),
    stale:!(age>=0 && age<86400000),
    counts:Object.fromEntries(Object.entries(lists).map(([k,v])=>[k,Array.isArray(v)?v.length:null])),
    ...lists,
    ...(complete?{}:{note:'This snapshot was saved before every comparison was recorded; null means unknown, not zero. The next refresh records a full comparison.'})};
}
const usagePeriodPrefix='sidekick://usage/summary/';
const usageReviewsPrefix='sidekick://usage/reviews/';
const usageReasonsPrefix='sidekick://usage/reasons/';
const providerUsagePrefix='sidekick://usage/models/';
const usagePanelPrefix='sidekick://usage/panel/';
const logComparisonPrefix='sidekick://session/compare-logs/';
const logQualificationPrefix='sidekick://session/qualify-logs/';
const resourceTemplates=[
  {uriTemplate:logQualificationPrefix+'{provider}/{model}/{required}/since/{utc}',name:'qualify-log-fixtures-since',description:'Qualify one worker using saved log reviews dated at or after the UTC cutoff.',mimeType:'application/json'},
  {uriTemplate:logQualificationPrefix+'{provider}/{model}/{required}',name:'qualify-log-fixtures',description:'Check one worker against a minimum of 1 through 4 accepted log probes per answer position. Encode each provider and model ID as one segment.',mimeType:'application/json'},
  {uriTemplate:logComparisonPrefix+'{leftProvider}/{leftModel}/{rightProvider}/{rightModel}/since/{utc}',name:'compare-log-fixtures-since',description:'Compare both workers on saved reviews at or after the same UTC cutoff.',mimeType:'application/json'},
  {uriTemplate:logComparisonPrefix+'{leftProvider}/{leftModel}/{rightProvider}/{rightModel}',name:'compare-log-fixtures',description:'Compare latest reviewed answers on shared log fixtures. Encode each exact model ID as one URI segment.',mimeType:'application/json'},
  {uriTemplate:referenceUri+'/related/{query}',name:'related-delegation-workflows',description:'Find up to ten workflows containing every query word, with title matches first.',mimeType:'application/json'},
  {uriTemplate:referenceUri+'/find/{literal}',name:'delegation-reference-search',description:'Find a literal phrase in installed workflow guidance and return matching section titles and URIs.',mimeType:'application/json'},
  {uriTemplate:referenceUri+'/{id}/{subsection}',name:'delegation-reference-subsection',description:'Read one subsection of a delegation workflow.',mimeType:'text/markdown'},
  {uriTemplate:referenceUri+'/{id}',name:'delegation-reference-section',description:'Open one section of the installed delegation reference with its subsections.',mimeType:'text/markdown'},
  {uriTemplate:benchmarkUri+'/page/{page}',name:'benchmark-index-page',description:'Browse the catalog in document order, ten topics per page starting at page 1.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/find-page/{page}/{literal}',name:'benchmark-text-search-page',description:'Find a literal in benchmark sections, ten matches per page starting at page 1.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/find/{literal}',name:'benchmark-text-search',description:'Find a literal package name, diagnostic or phrase anywhere in a benchmark section.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/whole-words-page/{page}/{query}',name:'benchmark-whole-word-topics-page',description:'Find topics containing every whole query word, ten per page starting at page 1.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/related-page/{page}/{query}',name:'benchmark-related-topics-page',description:'Page through ranked related topics, ten per page starting at page 1.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/suggest-replays/{question}',name:'benchmark-question-with-replays',description:'Suggest up to five matching studies with linked packaged replay scripts.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/suggest-receipts/{question}',name:'benchmark-question-with-receipts',description:'Suggest up to five matching studies with linked packaged receipts.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/suggest/{question}',name:'benchmark-question',description:'Suggest up to five benchmark topics from words in a question. Each result shows the matched terms.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/related/{query}',name:'benchmark-related-topics',description:'Find up to ten benchmark sections containing every query word across title and text. Results favor title matches.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/search/{query}',name:'benchmark-search',description:'Find benchmark titles by words in any order.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/topic-children/{page}/{id}',name:'benchmark-topic-children',description:'List up to ten child study IDs and their Markdown byte sizes. Start at page 1 and follow nextPage.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/topic-overview/{id}/{subsection}',name:'benchmark-subsection-overview',description:'Read a nested study with its evidence links.',mimeType:'text/markdown'},
  {uriTemplate:benchmarkUri+'/topic-overview/{id}',name:'benchmark-topic-overview',description:'Read the opening section and follow links to individual subtopics.',mimeType:'text/markdown'},
  {uriTemplate:benchmarkUri+'/topic-replays/{id}/{subsection}',name:'benchmark-subsection-replays',description:'List linked packaged replay scripts in a nested study.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/topic-replays/{id}',name:'benchmark-topic-replays',description:'List linked packaged replay scripts in a study.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/topic-receipts/{id}/{subsection}',name:'benchmark-subsection-receipts',description:'List packaged receipt URIs linked by a nested study in link order.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/topic-receipts/{id}',name:'benchmark-topic-receipts',description:'List packaged receipt URIs linked by a study in link order.',mimeType:'application/json'},
  {uriTemplate:benchmarkUri+'/topics/{id}/{subsection}',name:'benchmark-subsection',description:'Read one nested benchmark study.',mimeType:'text/markdown'},
  {uriTemplate:benchmarkUri+'/topics/{id}',name:'benchmark-topic',description:'Read one indexed benchmark section.',mimeType:'text/markdown'},
  {uriTemplate:manualPrefix+'{id}',name:'manual-section',description:'Read one section of the packaged Minions manual offline.',mimeType:'text/markdown'},
  {uriTemplate:readmePrefix+'{id}',name:'benchmark-readme-section',description:'Read a linked section of the packaged README offline.',mimeType:'text/markdown'},
  {uriTemplate:sourcePrefix+'{path}/line/{line}',name:'benchmark-source-line',description:'Read one numbered line of a packaged source.',mimeType:'text/plain'},
  {uriTemplate:sourcePrefix+'{path}',name:'benchmark-source',description:'Read a packaged benchmark fixture or accounting helper using its percent-encoded package path.',mimeType:'text/plain'},
  {uriTemplate:replayPrefix+'{file}',name:'benchmark-replay',description:'Read the source of a packaged benchmark replay.',mimeType:'text/plain'},
  {uriTemplate:receiptPrefix+'{file}/records-by-path/{start}/{pointer}/{fieldPointer}/{literal}',name:'benchmark-receipt-nested-record-search',description:'Find row indices by a nested scalar. Percent-encode the array pointer, row-relative JSON Pointer and JSON scalar separately. Start at zero.',mimeType:'application/json'},
  {uriTemplate:receiptPrefix+'{file}/records/{start}/{pointer}/{field}/{literal}',name:'benchmark-receipt-record-search',description:'Find matching row indices in a receipt array. Start at zero. Percent-encode each segment, including the JSON scalar literal. Empty pointer selects the root. Continue at nextStart.',mimeType:'application/json'},
  {uriTemplate:receiptPrefix+'{file}/key-counts',name:'benchmark-receipt-key-counts',description:'Count rows, key presence and explicit nulls in an array of objects.',mimeType:'application/json'},
  {uriTemplate:receiptPrefix+'{file}/key-counts/{pointer}',name:'benchmark-receipt-field-key-counts',description:'Count rows, key presence and explicit nulls in an array of objects. Percent-encode the JSON Pointer.',mimeType:'application/json'},
  {uriTemplate:receiptPrefix+'{file}/outline',name:'benchmark-receipt-outline',description:'Receipt byte size and top-level object keys, array length or scalar type.',mimeType:'application/json'},
  {uriTemplate:receiptPrefix+'{file}/outline/{pointer}',name:'benchmark-receipt-field-outline',description:'Inspect a nested receipt field by encoded JSON Pointer. Returns object keys, array length or scalar type.',mimeType:'application/json'},
  {uriTemplate:receiptPrefix+'{file}/value/{pointer}',name:'benchmark-receipt-value',description:'Read one value using a percent-encoded JSON Pointer.',mimeType:'application/json'},
  {uriTemplate:receiptPrefix+'{file}',name:'benchmark-receipt',description:'Read packaged JSON evidence linked by a benchmark topic.',mimeType:'application/json'},
  {uriTemplate:announcementPrefix+'{type}/{id}',name:'directory-announcement-by-id',description:'Read one recent saved announcement by type and exact encoded event ID.',mimeType:'application/json'},
  {uriTemplate:announcementPrefix+'{type}',name:'directory-announcements',description:'Read saved announcements from the last 30 days by type: '+announcementTypes.join(', '),mimeType:'application/json'},
  {uriTemplate:leadModelPrefix+'{model}/budget/{promptTokens}/{outputTokens}',name:'saved-huggingface-budget',description:'Check published endpoint limits offline. Encode the exact model ID as one segment and supply positive input and output token counts.',mimeType:'application/json'},
  {uriTemplate:leadModelPrefix+'{model}/quota-history/{source}/{provider}/as-of/{utc}',name:'saved-model-quota-history-as-of',description:'Read saved observations through the inclusive UTC timestamp.',mimeType:'application/json'},
  {uriTemplate:leadModelPrefix+'{model}/quota-history/{source}/{provider}/as-of/{utc}/summary',name:'saved-model-quota-history-as-of-summary',description:'Summarize saved quota observations through the inclusive UTC timestamp.',mimeType:'application/json'},
  {uriTemplate:leadModelPrefix+'{model}/quota-history/{source}/{provider}/summary',name:'saved-model-quota-history-summary',description:'Read the latest quota transition and listing history summary for an exact provider/model pair.',mimeType:'application/json'},
  {uriTemplate:leadModelPrefix+'{model}/quota-history/{source}/{provider}',name:'saved-model-quota-history',description:'Read chronological quota observations for one exact model and provider from a saved community catalog. Encode the model as one path segment.',mimeType:'application/json'},
  {uriTemplate:leadModelPrefix+'{model}',name:'exact-model-community-claims',description:'Find an exact model across saved catalogs. Percent-encode the model ID as one path segment.',mimeType:'application/json'},
  {uriTemplate:leadProviderPrefix+'{id}/changes/{source}',name:'provider-changes-in-source',description:'Latest listing changes for one provider in a named saved catalog.',mimeType:'application/json'},
  {uriTemplate:leadProviderPrefix+'{id}/changes',name:'provider-community-changes',description:'Latest listing changes for one provider across saved community sources.',mimeType:'application/json'},
  {uriTemplate:leadProviderPrefix+'{id}',name:'provider-community-claims',description:'Compare source-attributed claims for one provider across saved listings, offline.',mimeType:'application/json'},
  {uriTemplate:offerConditionsPrefix+'{id}',name:'provider-offer-conditions',description:'Saved OmniRoute offer conditions for one provider and its known aliases.',mimeType:'application/json'},
  {uriTemplate:setupPrefix+'{id}',name:'provider-setup',description:'Read offline signup, terms and private key entry instructions for a supported provider.',mimeType:'application/json'},
  {uriTemplate:deadlinePrefix+'{date}',name:'provider-deadlines-by-date',description:'Due and upcoming checks using saved evidence dated on or before the given UTC date (YYYY-MM-DD).',mimeType:'application/json'},
  {uriTemplate:researchPrefix+'{id}',name:'offline-provider-dossier',description:'Read bundled research, local findings and the saved catalog for one provider without refreshing.',mimeType:'application/json'},
  {uriTemplate:inspectPrefix+'{id}',name:'provider-dossier',title:'Provider dossier',
    description:'Public facts for one provider ID: curated signup and selectable routes, public catalog listings (marked stale when old), and research still needed. Read-only: reads no keys, runs no inference, enables nothing.',
    mimeType:'application/json'},
  {uriTemplate:captureIdPrefix+'{id}/{stream}/count/{literal}/first-line',name:'capture-count-first-line',description:'Count a literal and return its first matching source line (up to 4096 UTF-8 bytes).',mimeType:'application/json'},
  {uriTemplate:captureIdPrefix+'{id}/{stream}/count/{literal}',name:'capture-count',description:'Count a percent-encoded literal in a saved stream locally, with first and last matching line numbers.',mimeType:'application/json'},
  {uriTemplate:captureIdPrefix+'{id}/{stream}/line/{number}/context/{radius}',name:'capture-line-context',description:'Read a capture line and up to three neighbors on either side. Combined row text is limited to 4096 UTF-8 bytes.',mimeType:'application/json'},
  {uriTemplate:captureIdPrefix+'{id}/{stream}/line/{number}',name:'capture-line',description:'Read one original stdout or stderr record up to 4096 UTF-8 bytes, using the capture hook’s line numbering.',mimeType:'application/json'},
  {uriTemplate:captureIdPrefix+'{id}',name:'capture-metadata',description:'Get retained stream paths and sizes for one workspace capture ID.',mimeType:'application/json'},
  {uriTemplate:captureBeforePrefix+'{id}',name:'older-captures',title:'Older workspace captures',
    description:'Read the next page using the last capture ID from the previous page.',mimeType:'application/json'},
  {uriTemplate:providerUsagePrefix+'{period}/{provider}',name:'provider-model-usage',title:'Usage by model for one provider',
    description:'Model attempt, token and answer review counts from the selected period. A null models list means session attribution is unavailable.',mimeType:'application/json'},
  {uriTemplate:usagePeriodPrefix+'{period}',name:'usage-summary-period',title:'Usage detail for one period',
    description:'Measured and estimated usage, including every model, for session, today, 7d, 30d, or all.',mimeType:'application/json'},
  {uriTemplate:usageReviewsPrefix+'{period}',name:'usage-answer-reviews',title:'Review coverage of completed turns',
    description:'Completed, accepted, incorrect and unreviewed counts for one period. Null means session attribution is unavailable.',mimeType:'application/json'},
  {uriTemplate:usageReasonsPrefix+'{period}',name:'usage-failure-reasons',title:'Unsuccessful attempts by reason',
    description:'All recorded unsuccessful-attempt reason counts for one period. Null means session attribution is unavailable.',mimeType:'application/json'},
  {uriTemplate:usagePanelPrefix+'{period}',name:'usage-panel',title:'Minions usage dashboard',
    description:'CLI panel for session, today, 7d, 30d, or all.',mimeType:'text/plain'}
];
const compact={type:'boolean',description:'Set false for full attempts, tool use and token counts.'};
const workerName={type:'string',pattern:workerNamePattern.source,description:'Optional worker name shown in receipts.'};
const initialWait={type:'integer',minimum:0,maximum:60000,description:'Initial wait in ms. Collect running jobs with wait_many. Omit to wait for completion.'};
const nativeFallback={type:'boolean',default:true,description:'False disables native handoff.'};
const maxRouteAttempts={type:'integer',minimum:1,description:'Maximum started routes per turn. Hitting the cap with untried routes returns unavailable. Set nativeFallback:false for free-only work even after exhaustion.'};
const onlyRoute={type:'string',description:'Pin a route ID from the model list (oc-nemotron) or publisher/model:free when the user names a model, provider or keyless route. No native fallback. The ID local means any connected local runtime; the task never reaches a hosted provider.'};
const tools=[
  {name:'delegate',description:'Free-tier worker subagent. Prefer it over a native Agent/Explore/spawn_agent child for read-only investigation: large logs, raw terminal output, big source files, screenshots and public docs. The worker picks a fitting free model, reads the inputs with its own tools and retries other free providers. Handle a question locally when one short read settles it, unless the user requests delegation. Supply only files authorized for transmission to a free provider. Returns completed, native_fallback or unavailable.'+receiptEvidence,inputSchema:{type:'object',required:['task'],properties:{
    compact,timeoutMs:initialWait,name:workerName, task:{type:'string',maxLength:6000}, files:{type:'array',maxItems:20,items:{type:'string'},description:'For a question about a named local file, pass its workspace-relative path here. A filename in task alone gives the worker no file contents.'},
    images:{type:'array',maxItems:3,items:{type:'string'},description:'Relative PNG or JPEG paths. Selects a vision model. Three images total across images and files.'}, terminalOutput:{type:'string',maxLength:250000,description:'Raw captured terminal output. For long runs pass a log path in files.'},
    publicDocs:{type:'array',maxItems:3,items:{type:'string'},description:'Public GitHub repository URLs for READMEs or blob/raw URLs for text documents or line-anchored Python source, Python stub or XML files. Append #L10 or #L10-L15 to expose just those lines with original numbering. Use a commit URL for reproducible evidence.'},
    requestKey:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,96}$',description:'Choose a unique key once per assignment. Repeat it with the same arguments on a retry to reuse the original work in this MCP session.'},
    requires:{type:'array',items:{type:'string'},description:'Omit for publicDocs, source, screenshots and logs. The harness fetches publicDocs and supplies their text to the worker. Use web only when the task requires open-ended web discovery.'},
    proposeEdit:{type:'boolean',description:'Request one source-line replacement in the authorized files. In task, state the desired behavior and what must still work. Returns proposedEdit with file, line, before and after for parent review.'},
    editFile:{type:'string',description:'Optional single edit target for proposeEdit. Use a path listed in files. Other supplied files remain available for inspection.'},
    excludeModels:{type:'array',items:{type:'string'},description:'For a second opinion, exclude exact served.model IDs from earlier answers.'},
    prefer:{type:'string',enum:routes.map(r=>r.id)},onlyRoute,maxRouteAttempts,nativeFallback,confidential:{type:'boolean',description:'Set for private or proprietary inputs. Uses only providers documented not to train on free-tier inputs; fewer models qualify.'}
  },additionalProperties:false}},
  {name:'remember_capability',description:'Save a sourced model capability observation. Negative notes filter future matches. Positive notes cannot enable tools absent from the harness.',inputSchema:{type:'object',required:['model','capability','supported','source'],properties:{model:{type:'string'},capability:{type:'string'},supported:{type:'boolean'},source:{type:'string'}}}},
  {name:'capabilities',description:'For provider counts, configured models, cooldowns and observed performance by task, request the summary. Full view includes capability sources, reviews and observed tool usage. Ready to try means enabled with no known cooldown.',inputSchema:{type:'object',properties:{view:{type:'string',enum:['summary','full'],default:'full'}},additionalProperties:false}}
];
const handle={type:'string',description:'ID returned by delegate or spawn'};
tools.push(
  {name:'list_workspace',description:'List immediate filenames and subdirectories locally, optionally filtering by a filename substring. Pass selected authorized paths to delegate in files. Returns at most 100 entries. When truncated, pass nextAfter as after with the same directory and query.',inputSchema:{type:'object',additionalProperties:false,properties:{directory:{type:'string',default:'.'},query:{type:'string',maxLength:200},after:{type:'string',minLength:1}}}},
  {name:'discover_docs',description:'Find readable document paths in one public GitHub repository. Select a release tag, branch or commit with revision. Optionally scope to a repository-relative directory for large trees. All space-separated query terms must appear in the path. Pass returned commit URLs to delegate in publicDocs.',inputSchema:{type:'object',required:['repository'],additionalProperties:false,properties:{repository:{type:'string'},revision:{type:'string',minLength:1,maxLength:256},directory:{type:'string',maxLength:512},query:{type:'string',maxLength:200},limit:{type:'integer',minimum:1,maximum:10,default:3}}}},
  {name:'discover_openrouter',description:'Look up explicit free model variants with tool support and zero listed inference prices at OpenRouter endpoints. Returns published metadata and matching route IDs. No key or inference call needed.',inputSchema:{
    type:'object',additionalProperties:false,
    properties:{
      vision:{type:'boolean',description:'Include only models advertising image input in each queried catalog.'},
      summary:{type:'boolean',description:'Return compact model and provider rows. With a budget, list the providers within published limits for each model.'},
      model:{type:'string',pattern:openRouterFreeModelId.source,description:'Limit both catalogs to one publisher/model:free ID.'},
      promptTokens:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER,description:'Complete prompt size for a metadata-only budget check. Supply with outputTokens.'},
      outputTokens:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER,description:'Reserved output size for the budget check. Supply with promptTokens.'},
      compare:{type:'boolean',description:'Also compare the public models.dev directory. A directory outage returns the endpoint results with comparisonError.'}
    },
    dependentRequired:{promptTokens:['outputTokens'],outputTokens:['promptTokens']}
  }},
  {name:'session_usage',description:'List active workers and their current routes, worker tokens for this MCP process, and the latest observed Groq daily request and per-minute token quotas by model.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'review_answer',description:'Record an independently checked answer as accepted or incorrect. Identify its delegation and turn. A revised verdict replaces the earlier one in route scoring.',inputSchema:{type:'object',required:['delegationId','turn','verdict'],additionalProperties:false,properties:{delegationId:handle,turn:{type:'integer',minimum:1},verdict:{type:'string',enum:['accepted','incorrect']}}}},
  {name:'spawn',description:'Start an independent free worker and return its ID immediately. Use for parallel work while the parent continues.',inputSchema:tools[0].inputSchema},
  {name:'wait',description:'Get the latest result or progress. Pass turn to retrieve that exact retained result, including full attempts after a follow-up. timeoutMs 0 polls immediately.',inputSchema:{type:'object',required:['delegationId'],properties:{compact,delegationId:handle,turn:{type:'integer',minimum:1},timeoutMs:{type:'integer',minimum:0,maximum:60000}}}},
  {name:'wait_many',description:'Wait for any of up to eight parallel workers to finish. Returns every requested status in input order. Pass only still-running IDs on the next wait. timeoutMs 0 polls immediately.',inputSchema:{type:'object',required:['delegationIds'],additionalProperties:false,properties:{compact,delegationIds:{type:'array',items:handle,minItems:1,maxItems:8,uniqueItems:true},timeoutMs:{type:'integer',minimum:0,maximum:60000}}}},
  {name:'follow_up',description:'Ask a related question within the original file and cost scope. The worker sees the previous answer and proposed edit. Defaults to an explanation. Set proposeEdit to request a replacement line this turn.',inputSchema:{type:'object',required:['delegationId','afterTurn','task'],additionalProperties:false,properties:{delegationId:handle,afterTurn:{type:'integer',minimum:1},task:{type:'string',minLength:1,maxLength:6000},proposeEdit:tools[0].inputSchema.properties.proposeEdit,reuseModel:{type:'boolean',description:'Prefer the provider and model that answered the previous turn, including after failover. Original exact-route and cost restrictions still apply.'},compact}}},
  {name:'cancel',description:'Stop a worker by ID.',inputSchema:{type:'object',required:['delegationId'],properties:{delegationId:handle,turn:{type:'integer',minimum:1}}}}
);
// Hosts resend every tool definition on every model request, so the default surface is small:
// four tools with short schemas (~1K tokens instead of ~4K). SIDEKICK_TOOLS=full exposes all 13.
// Hidden tools still work when called by name.
const files={type:'array',items:{type:'string'},maxItems:20,description:'Workspace-relative paths the worker should read (logs, source).'};
const id={type:'string'};
const leanTools=[
  {name:'delegate',inputSchema:{type:'object',required:['task'],additionalProperties:false,properties:{
    name:workerName,task:{type:'string',maxLength:6000,description:'A bounded, verifiable question.'},files,compact,timeoutMs:initialWait,
    terminalOutput:{type:'string',maxLength:250000,description:'Short capture. Pass long output in files.'},
    images:{type:'array',items:{type:'string'},maxItems:3,description:'PNG/JPEG paths. Three images total across images and files.'},
    publicDocs:{type:'array',items:{type:'string'},maxItems:3,description:'Public GitHub documents or Python source, Python stub or XML excerpts (#L10-L20).'},
    background:{type:'boolean',description:'Return an ID immediately; collect with wait_many.'},
    prefer:{type:'string',description:'Route ID to try first; other providers may take over.'},onlyRoute,maxRouteAttempts,nativeFallback,
    confidential:{type:'boolean',description:'Private code: only providers that do not train on inputs.'},
    proposeEdit:{type:'boolean',description:'Ask for one source-line replacement.'},editFile:{type:'string'},
    requestKey:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,96}$',description:'Unique per assignment; replay safely.'}}}},
  {name:'wait_many',description:'Results or status of background workers.',inputSchema:{type:'object',required:['delegationIds'],additionalProperties:false,properties:{
    delegationIds:{type:'array',items:id,minItems:1,maxItems:8,uniqueItems:true},timeoutMs:{type:'integer',minimum:0,maximum:60000},compact}}},
  {name:'follow_up',description:'Ask a related question on the same inputs.',inputSchema:{type:'object',required:['delegationId','afterTurn','task'],additionalProperties:false,properties:{
    delegationId:id,afterTurn:{type:'integer',minimum:1},task:{type:'string',minLength:1,maxLength:6000},proposeEdit:{type:'boolean'},compact}}},
  {name:'review_answer',description:'After checking an answer against source, record accepted or incorrect (tunes routing).',inputSchema:{type:'object',required:['delegationId','turn','verdict'],additionalProperties:false,properties:{
    delegationId:id,turn:{type:'integer',minimum:1},verdict:{type:'string',enum:['accepted','incorrect']}}}}
];
const lean=process.env.SIDEKICK_TOOLS!=='full';
async function respond(msg){
  if(msg.id===undefined) return;
  if(lean && msg.method==='tools/call' && msg.params?.arguments) {
    const args=msg.params.arguments;
    // Lean surface: compact receipts by default, and delegate+background stands in for spawn.
    if(['delegate','wait_many','follow_up','spawn','wait'].includes(msg.params.name) && args.compact===undefined) args.compact=true;
    if(msg.params.name==='delegate' && args.background) { delete args.background; msg.params.name='spawn'; }
    else if(msg.params.name==='delegate') delete args.background;
  }
  let result;
  switch(msg.method){
    case 'initialize': result={protocolVersion:['2025-11-25','2025-06-18','2025-03-26','2024-11-05'].includes(msg.params.protocolVersion)?msg.params.protocolVersion:'2025-06-18',instructions:'Use delegate for independent file, image and terminal investigations. Send narrow tasks and relative input paths. Use follow_up with the returned ID and turn for a related question. Inspect attempts for provider failures. Read sidekick://session/capabilities for per-task performance history.',capabilities:{tools:{},resources:{}},serverInfo:{name:'free-sidekick',version}};break;
    case 'ping':result={};break;
    case 'resources/list':result={resources};break;
    case 'resources/templates/list':result={resourceTemplates};break;
    case 'resources/read':{
      const uri=msg.params?.uri;
      const qualification=typeof uri==='string' && uri.startsWith(logQualificationPrefix);
      if (qualification || (typeof uri==='string' && uri.startsWith(logComparisonPrefix))) {
        const path=uri.slice(qualification ? logQualificationPrefix.length : logComparisonPrefix.length);
        let parts=[];
        try { parts=path.split('/').map(decodeURIComponent); } catch {}
        const requiredSegments=qualification ? 3 : 4;
        const dated=parts.length===requiredSegments+2 && parts[requiredSegments]==='since' && Number.isFinite(quotaCutoffTime(parts.at(-1)));
        if ((!dated && parts.length!==requiredSegments) || parts.some(part=>!part) || /[?#]/.test(path) || (qualification && !/^[1-4]$/.test(parts[2])))
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:qualification ? 'Expected provider, model and required passes from 1 through 4.' : 'Expected four percent-encoded provider and model segments.'}};
        if (qualification) {
          const [provider,model,required]=parts;
          const history=await observations(workerHistoryPath,{strict:true});
          const report=qualifyLogFixtures(history,{provider,model},Number(required),parts[4]);
          result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(report)}]};
          break;
        }
        const [leftProvider,leftModel,rightProvider,rightModel]=parts;
        if (leftProvider===rightProvider && leftModel===rightModel)
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Supply two distinct provider/model pairs'}};
        const history=await observations(workerHistoryPath,{strict:true});
        const comparison=compareLogFixtures(history,{provider:leftProvider,model:leftModel},{provider:rightProvider,model:rightModel},parts[5]);
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(comparison)}]};
        break;
      }
      if(uri===referenceUri || (typeof uri==='string' && uri.startsWith(referenceUri+'/'))) {
        const sections=await referenceSections();
        if(uri===referenceUri) {
          result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(sections.map(({title,uri,subsections})=>({title,uri,
            ...(subsections.length ? {subsections:subsections.map(({title,uri})=>({title,uri}))} : {})})))}]};
        } else if(uri.startsWith(referenceUri+'/find/') || uri.startsWith(referenceUri+'/related/')) {
          const related=uri.startsWith(referenceUri+'/related/');
          const encoded=uri.slice((referenceUri+(related ? '/related/' : '/find/')).length);
          let phrase='';
          try { phrase=decodeURIComponent(encoded).trim().normalize('NFC').toLowerCase(); } catch {}
          if(!phrase || phrase.length>512 || encoded.includes('/'))
            return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a percent-encoded search phrase in one URI segment.'}};
          let matches;
          try { matches=searchReference(sections,phrase,related); }
          catch { return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected search words in one URI segment.'}}; }
          result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(matches)}]};
        } else {
          const section=sections.flatMap(s=>[s,...s.subsections]).find(s=>s.uri===uri);
          if(!section) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown reference section'}};
          result={contents:[{uri,mimeType:'text/markdown',text:section.markdown}]};
        }
        break;
      }
      if(uri===benchmarkUri || (typeof uri==='string' && uri.startsWith(benchmarkUri+'/'))) {
        let text;
        let mimeType='application/json';
        if(uri.startsWith(manualPrefix)) {
          text=await manualSectionText(uri.slice(manualPrefix.length));
          if(text===null) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown manual section'}};
          mimeType='text/markdown';
        } else if(uri.startsWith(readmePrefix)) {
          text=await readmeSectionText(uri.slice(readmePrefix.length));
          if(text===null) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown README section'}};
          mimeType='text/markdown';
        } else if(uri.startsWith(replayPrefix) || uri.startsWith(sourcePrefix)) {
          const file=replayFiles.get(uri) ?? sourceFiles.get(uri);
          text=file ? await readFile(new URL('./'+file,import.meta.url),'utf8') : await benchmarkSourceLine(uri);
          if(text===null) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown benchmark resource or line'}};
          mimeType='text/plain';
        } else if(uri.startsWith(receiptPrefix)) {
          const projection=uri.startsWith(receiptPrefix) && uri.slice(receiptPrefix.length).match(/^([a-z0-9-]+\.json)\/(outline|key-counts|(?:outline|key-counts|value)\/([^/]+))$/);
          const search=uri.slice(receiptPrefix.length).match(/^([\w.-]+\.json)\/(records|records-by-path)\/([^/]*)\/([^/]*)\/([^/]*)\/([^/]*)$/);
          const selector=search ?? projection;
          const file=receiptFiles.get(selector ? receiptPrefix+selector[1] : uri);
          if(!file) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown benchmark resource'}};
          const bytes=await readFile(new URL('./'+file,import.meta.url));
          if(!isUtf8(bytes)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Benchmark receipt contains invalid UTF-8'}};
          if(search) {
            try {
              if(!/^(0|[1-9]\d*)$/.test(search[3])) throw Error('Invalid array start');
              const [pointer,field,literal]=search.slice(4).map(segment=>decodeURIComponent(segment));
              const page=findJsonRecords(bytes.toString('utf8'),{pointer,...(search[2]==='records' ? {field} : {fieldPointer:field}),literal,start:Number(search[3])});
              result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(page)}]};
            } catch(error) {
              const ambiguous=error.message===ambiguousJsonField;
              const message=error instanceof SyntaxError || error instanceof URIError ? 'Invalid receipt or search encoding' : error.message;
              return {jsonrpc:'2.0',id:msg.id,error:{code:ambiguous ? -32002 : -32602,message}};
            }
            break;
          }
          if(projection) {
            const source=bytes.toString('utf8');
            const rootOutline=projection[2]==='outline';
            const outline=rootOutline || projection[2].startsWith('outline/');
            let pointer='';
            if(projection[3]!==undefined) {
              try { pointer=decodeURIComponent(projection[3]); } catch { /* invalid pointer */ }
              if(!validJsonPointer(pointer)) {
                return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a percent-encoded JSON Pointer'}};
              }
            }
            let value;
            try { value=readJsonPointer(source,pointer,{outline}); }
            catch(error) {
              if(error.message===ambiguousJsonField) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:ambiguousJsonField}};
              throw error;
            }
            if(value===undefined) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown receipt field'}};
            if(projection[2].split('/')[0]==='key-counts') {
              try { value=receiptKeyCounts(value); }
              catch(error) { return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:error.message}}; }
            }
            if(outline) value=receiptOutline(value,rootOutline ? bytes.length : undefined);
            result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(value)}]};
            break;
          }
          text=bytes.toString('utf8');
        } else {
          const sections=await benchmarkSections();
          if(uri===benchmarkUri) text=JSON.stringify(sections.map(({uri,title})=>({uri,title})));
          else if(uri.startsWith(benchmarkUri+'/page/')) {
            const prefix=benchmarkUri+'/page/';
            const number=uri.slice(prefix.length);
            const page=Number(number);
            if(!/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(page)) {
              return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a positive catalog page number.'}};
            }
            const start=(page-1)*10;
            const items=sections.slice(start,start+10).map(({uri,title})=>({uri,title}));
            text=JSON.stringify({total:sections.length,items,next:start+10<sections.length ? prefix+(page+1) : null});
          }
          else if(uri.startsWith(benchmarkUri+'/topic-children/')) {
            const path=uri.slice((benchmarkUri+'/topic-children/').length);
            const slash=path.indexOf('/');
            if(slash<1) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a page number and topic ID.'}};
            const topic=sections.find(row=>row.uri===benchmarkUri+'/topics/'+path.slice(slash+1));
            if(!topic) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown benchmark topic'}};
            try { text=JSON.stringify(benchmarkPage(benchmarkChildren(sections,topic),path.slice(0,slash)))+'\n'; }
            catch(error) { return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:error.message}}; }
            mimeType='application/json';
          }
          else if(uri.startsWith(benchmarkUri+'/find/') || uri.startsWith(benchmarkUri+'/find-page/')) {
            const paged=uri.startsWith(benchmarkUri+'/find-page/');
            const prefix=benchmarkUri+(paged ? '/find-page/' : '/find/');
            const path=uri.slice(prefix.length);
            const slash=path.indexOf('/');
            const page=paged ? Number(path.slice(0,slash)) : 1;
            if(paged && (slash<1 || !/^[1-9]\d*$/.test(path.slice(0,slash)) || !Number.isSafeInteger(page))) {
              return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a positive page number before the search phrase.'}};
            }
            const encoded=paged ? path.slice(slash+1) : path;
            let matches;
            try {
              if(encoded.includes('/')) throw new Error('Unescaped slash');
              matches=findBenchmarks(sections,decodeURIComponent(encoded));
            } catch {
              return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a percent-encoded search phrase in one URI segment.'}};
            }
            const start=paged ? (page-1)*10 : 0;
            const items=(paged ? matches.slice(start,start+10) : matches).map(({uri,title})=>({uri,title}));
            text=JSON.stringify(paged ? {total:matches.length,items,next:start+10<matches.length ? prefix+(page+1)+'/'+encoded : null} : items);
          }
          else if(uri.startsWith(benchmarkUri+'/suggest/') || uri.startsWith(benchmarkUri+'/suggest-receipts/') || uri.startsWith(benchmarkUri+'/suggest-replays/')) {
            const requireReceipts=uri.startsWith(benchmarkUri+'/suggest-receipts/');
            const requireReplays=uri.startsWith(benchmarkUri+'/suggest-replays/');
            const prefix=uri.slice(0,uri.indexOf('/',benchmarkUri.length+1)+1);
            const encoded=uri.slice(prefix.length);
            try {
              if(encoded.includes('/')) throw Error('Expected one question segment');
              text=JSON.stringify(suggestBenchmarks(sections,decodeURIComponent(encoded),{requireReceipts,requireReplays}));
            } catch {
              return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected one percent-encoded question of up to 512 characters.'}};
            }
          }
          else if(['search','related','related-page','whole-words-page'].some(mode=>uri.startsWith(benchmarkUri+'/'+mode+'/'))) {
            const prefix=uri.slice(0,uri.indexOf('/',benchmarkUri.length+1)+1);
            const wholeWordsOnly=prefix.endsWith('/whole-words-page/');
            const paged=wholeWordsOnly || prefix.endsWith('/related-page/');
            const related=paged || prefix.endsWith('/related/');
            const path=uri.slice(prefix.length);
            const slash=path.indexOf('/');
            const page=paged ? Number(path.slice(0,slash)) : 1;
            if(paged && (slash<1 || !/^[1-9]\d*$/.test(path.slice(0,slash)) || !Number.isSafeInteger(page))) {
              return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a positive page number before the query.'}};
            }
            const encoded=paged ? path.slice(slash+1) : path;
            let query='';
            if(encoded.includes('/')) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected one percent-encoded query segment.'}};
            try {query=decodeURIComponent(encoded);} catch {}
            let matches;
            try {matches=matchingBenchmarks(sections,query,related,{wholeWordsOnly});} catch(error) {
              return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:error.message}};
            }
            if(related) {
              const start=(page-1)*10;
              const result={total:matches.length,items:matches.slice(start,start+10).map(({uri,title})=>({uri,title}))};
              if(paged) result.next=start+10<matches.length ? prefix+(page+1)+'/'+encoded : null;
              text=JSON.stringify(result);
            } else {
              text=JSON.stringify(matches.map(({uri,title})=>({uri,title})));
            }
          } else {
            const view=/^sidekick:\/\/benchmarks\/topic-(receipts|replays|overview)\/(.*)$/.exec(uri);
            const topicUri=view ? benchmarkUri+'/topics/'+view[2] : uri;
            const topic=sections.find(s=>s.uri===topicUri);
            if(!topic) {
              const canonical=nestedTopicUri(sections,topicUri);
              const suggestedUri=canonical && view ? canonical.replace('/topics/','/topic-'+view[1]+'/') : canonical;
              const error={code:-32002,message:'Unknown benchmark resource'};
              if(suggestedUri) {
                error.message+='. Use '+suggestedUri;
                error.data={suggestedUri};
              }
              return {jsonrpc:'2.0',id:msg.id,error};
            }
            if(view && view[1]!=='overview') {
              mimeType='application/json';
              text=JSON.stringify(linkedUris(topic.text,view[1]==='receipts' ? receiptFiles : replayFiles));
            } else {
              mimeType='text/markdown';
              text=view ? benchmarkOverview(topic,true) : topic.text;
            }
          }
        }
        result={contents:[{uri,mimeType,text}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(providerUsagePrefix)) {
        const match=/^(session|today|7d|30d|all)\/([a-z0-9][a-z0-9_-]{0,63})$/.exec(uri.slice(providerUsagePrefix.length));
        if(!match) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a usage period and provider ID'}};
        const [,period,provider]=match;
        const report=await readProviderModelUsage(provider,{memory:workerHistoryPath,since:period});
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(report)}]};
        break;
      }
      const usagePrefix = [usagePeriodPrefix,usagePanelPrefix,usageReasonsPrefix,usageReviewsPrefix].find(prefix => typeof uri === 'string' && uri.startsWith(prefix));
      if (usagePrefix) {
        const since=uri.slice(usagePrefix.length);
        if(!['session','today','7d','30d','all'].includes(since)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid dashboard period'}};
        const options={memory:workerHistoryPath,since,selectedOnly:true};
        const readUsage = {[usageReasonsPrefix]:readFailureReasons,[usageReviewsPrefix]:readAnswerReviews};
        const detail=await (readUsage[usagePrefix] ?? usageSummary)(options);
        const panel = usagePrefix === usagePanelPrefix;
        result={contents:[{uri,mimeType:panel ? 'text/plain' : 'application/json',
          text:panel ? formatUsage(detail) : JSON.stringify(detail)}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(captureIdPrefix)) {
        const parts=uri.slice(captureIdPrefix.length).split('/');
        const [id,stream,view,number]=parts;
        if(!validCaptureId(id)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid capture ID'}};
        if(view==='count') {
          let literal;
          try { literal=decodeURIComponent(parts[3]); } catch { /* invalid encoding */ }
          const firstLine=parts.length===5 && parts[4]==='first-line';
          if((parts.length!==4 && !firstLine) || !['stdout','stderr'].includes(stream) || /[?#]/.test(parts[3]) ||
              !literal || /[\r\n]/.test(literal))
            return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected one encoded nonempty single-line literal'}};
          let counts;
          try { counts=await countCaptureText(process.env.SIDEKICK_ROOT,id,stream,literal,{locations:true,firstLine}); }
          catch { return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Workspace capture stream unavailable'}}; }
          const textBytes=counts.firstMatch ? Buffer.byteLength(counts.firstMatch.text) : 0;
          if(textBytes>4096) {
            const {firstMatch,...summary}=counts;
            return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'First matching line exceeds 4096 bytes; use captures line locally',
              data:{line:firstMatch.line,textBytes,maxTextBytes:4096,counts:summary}}};
          }
          result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(counts)}]};
          break;
        }
        if(parts.length>1) {
          const context=parts.length===6 && parts[4]==='context' && /^[0-3]$/.test(parts[5]);
          if((parts.length!==4 && !context) || !['stdout','stderr'].includes(stream) || view!=='line' ||
              !/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(Number(number)))
            return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a positive line number and optional /context/0..3'}};
          const line=Number(number);
          let records;
          try { records=await readCaptureRows(process.env.SIDEKICK_ROOT,id,stream,line,context?Number(parts[5]):0); }
          catch { return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Workspace capture stream unavailable'}}; }
          if(!records) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Record outside the saved stream'}};
          const recordBytes=records.reduce((sum,row)=>sum+row.bytes.length,0);
          const rows=recordBytes<=4096 ? records.map(row=>({line:row.line,text:row.bytes.toString('utf8')})) : undefined;
          const textBytes=rows?.reduce((sum,row)=>sum+Buffer.byteLength(row.text),0);
          if(!rows || textBytes>4096) {
            const label=context?'Context window':rows?'Decoded record text':'Record';
            const maxFittingRadius=context ? fittingCaptureRadius(records,line,Number(parts[5])) : undefined;
            const hint=Number.isInteger(maxFittingRadius) ? 'retry with /context/'+maxFittingRadius : 'use captures line locally';
            return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:label+' exceeds 4096 bytes; '+hint,
              data:{line,recordBytes,textBytes,maxTextBytes:4096,maxFittingRadius}}};
          }
          result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(context?{line,rows}:rows[0])}]};
          break;
        }
        const metadata=await captureMetadata(process.env.SIDEKICK_ROOT,id);
        if(!metadata) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown workspace capture'}};
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(metadata)}]};
        break;
      }
      if(uri==='sidekick://workspace/captures' || (typeof uri==='string' && uri.startsWith(captureBeforePrefix))) {
        const before=uri.startsWith(captureBeforePrefix) ? uri.slice(captureBeforePrefix.length) : undefined;
        if(before!==undefined && !validCaptureId(before)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a capture ID after /before/.'}};
        const page=await listCaptures(process.env.SIDEKICK_ROOT,{before});
        if(page.truncated) page.next=captureBeforePrefix+page.captures.at(-1).id;
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(page)}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(announcementPrefix)) {
        const [type,encoded,...extra]=uri.slice(announcementPrefix.length).split('/');
        let id;
        try { if(encoded!==undefined) id=decodeURIComponent(encoded); }
        catch { return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid announcement ID encoding'}}; }
        if(extra.length || (id!==undefined && !validAnnouncementId(id))) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid announcement ID'}};
        if(!announcementTypes.includes(type)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Unknown announcement type'}};
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(await savedAnnouncements(type,undefined,id))}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(leadModelPrefix)) {
        const parts=uri.slice(leadModelPrefix.length).split('/');
        const [part,view,prompt,output]=parts;
        let model;
        try { if(!/[/?#]/.test(part)) model=decodeURIComponent(part); } catch {}
        if(!validListedModel(model)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected an encoded model ID'}};
        if(view==='quota-history') {
          const [, , source,provider]=parts;
          const summary=parts.length>4 && parts.at(-1)==='summary';
          const pathLength=parts.length-Number(summary);
          let asOf;
          if(pathLength===6 && parts[4]==='as-of') {
            try { asOf=decodeURIComponent(parts[5]); } catch {}
            if(!Number.isFinite(quotaCutoffTime(asOf)))
              return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a UTC quota-history cutoff'}};
          }
          if((pathLength!==4 && asOf===undefined) || !communitySources.some(item=>item.id===source) || !validProviderId(provider))
            return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected quota-history/{source}/{provider}'}};
          result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(await savedModelQuotaHistory(source,provider,model,{summary,asOf}))}]};
          break;
        }
        let budget;
        if(parts.length>1) {
          if(parts.length!==4 || view!=='budget' || ![prompt,output].every(n=>/^[1-9]\d*$/.test(n) && Number.isSafeInteger(Number(n))))
            return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected budget/{promptTokens}/{outputTokens} with positive safe integers'}};
          budget={promptTokens:Number(prompt),outputTokens:Number(output)};
        }
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(await findModelLeads(model,budget))}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(offerConditionsPrefix)) {
        const id=uri.slice(offerConditionsPrefix.length);
        if(!validProviderId(id)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid provider ID'}};
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(await savedOfferConditions(id))}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(leadProviderPrefix)) {
        const parts=uri.slice(leadProviderPrefix.length).split('/');
        const [id,view,source]=parts;
        const changes=view==='changes';
        if((parts.length>1 && !changes) || parts.length>3 ||
           (source!==undefined && !communitySources.some(item=>item.id===source))) {
          return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid provider changes path or catalog'}};
        }
        if(!validProviderId(id)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid provider ID'}};
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(changes ? await providerLeadChanges(id,source) : await compareProviderLeads(id))}]};
        break;
      }
      if(typeof uri==='string' && uri.startsWith(deadlinePrefix)) {
        const date=uri.slice(deadlinePrefix.length);
        if(!realDate(date)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Expected a valid UTC calendar date YYYY-MM-DD'}};
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(await providerDeadlines(date))}]};
        break;
      }
      const offlineDossier=typeof uri==='string' && uri.startsWith(researchPrefix);
      const setup=typeof uri==='string' && uri.startsWith(setupPrefix);
      if(setup || offlineDossier || (typeof uri==='string' && uri.startsWith(inspectPrefix))) {
        // One exact lowercase provider ID: no extra path segments, query, fragment or percent-encoding.
        const prefix=setup ? setupPrefix : offlineDossier ? researchPrefix : inspectPrefix;
        const providerId=uri.slice(prefix.length);
        if(!validProviderId(providerId)) return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'Invalid provider ID: use '+prefix+'{id} with a lowercase ID of letters, digits, ".", "_" or "-".'}};
        result={contents:[{uri,mimeType:'application/json',text:JSON.stringify(setup ? await providerSetup(providerId) : await providerDossier(providerId,{offline:offlineDossier}))}]};
        break;
      }
      const resource=resources.find(r=>r.uri===uri);
      if(!resource) return {jsonrpc:'2.0',id:msg.id,error:{code:-32002,message:'Unknown resource'}};
      const text=resource.uri==='sidekick://session/usage' ? JSON.stringify(jobs.session_usage())
        : resource.uri==='sidekick://usage/summary' ? JSON.stringify(await usageSummary({memory:workerHistoryPath}))
        : resource.uri==='sidekick://session/network' ? JSON.stringify({
          autoSelectFamily:getDefaultAutoSelectFamily(), addressAttemptTimeoutMs:getDefaultAutoSelectFamilyAttemptTimeout(),
          ...(ignoredAddressTimeoutOverride && {ignoredAddressTimeoutOverride:true})
        })
        : resource.uri==='sidekick://session/runtime/fingerprint' ? JSON.stringify(servingRuntime)
        : resource.uri==='sidekick://session/runtime' ? JSON.stringify(runtimeIdentity)
        : resource.uri==='sidekick://session/capabilities' ? JSON.stringify(await capabilityReport({view:'summary'}))
        : resource.uri==='sidekick://providers/free/vision' ? JSON.stringify(await providerSummary({vision:true}))
        : resource.uri==='sidekick://providers/free' ? JSON.stringify(await providerSummary())
        : resource.uri==='sidekick://providers/research' ? JSON.stringify(providerResearchIndex())
        : resource.uri==='sidekick://providers/deadlines' ? JSON.stringify(await providerDeadlines())
        : resource.uri==='sidekick://providers/offer-conditions' ? JSON.stringify(await savedOfferConditions())
        : resource.uri==='sidekick://providers/scout/summary' ? JSON.stringify(await providerScout({summary:true}))
        : resource.uri==='sidekick://providers/scout' ? JSON.stringify(await providerScout())
        : resource.uri==='sidekick://providers/leads/uncatalogued' ? JSON.stringify(await uncataloguedProviderLeads())
        : resource.uri==='sidekick://providers/leads/free-llm-com/credits' ? JSON.stringify(await savedCreditTerms())
        : resource.uri.startsWith('sidekick://providers/leads/') && resource.uri.endsWith('/quotas') ? JSON.stringify(await savedQuotaChanges(resource.uri.split('/').at(-2)))
        : resource.uri.startsWith('sidekick://providers/leads/') && resource.uri.endsWith('/replacements') ? JSON.stringify(await savedReplacementCandidates(resource.uri.split('/').at(-2)))
        : resource.uri.startsWith('sidekick://providers/leads/') && resource.uri.endsWith('/changes') ? JSON.stringify(await savedLeadChanges(resource.uri.split('/').at(-2)))
        : resource.uri.startsWith('sidekick://providers/leads/') ? JSON.stringify(await savedProviderLeads(resource.uri.split('/').at(-1)))
        : resource.uri==='sidekick://providers/leads' ? JSON.stringify(await savedProviderLeads())
        : resource.uri==='sidekick://providers/changes' ? JSON.stringify(await savedChangesResource())
        : resource.uri==='skill://sidekick-usage/SKILL.md' ? await readFile(new URL('./codex/skills/sidekick-usage/SKILL.md',import.meta.url),'utf8')
        : await readFile(new URL('./skills/free-sidekick/'+resource.uri.split('/').pop(),import.meta.url),'utf8');
      result={contents:[{uri:resource.uri,mimeType:resource.mimeType,text}]};
      break;
    }
    case 'tools/list':{
      if(lean){
        const roster=await modelRoster({compact:true});
        result={tools:leanTools.map(tool=>tool.name==='delegate'?{...tool,description:'Use instead of a native subagent for broad reads. Read short inputs locally unless asked.'+receiptEvidence+' '+roster}:tool)};
      } else {
        const snapshot=await catalog();
        const detailed=await modelRoster({},snapshot);
        const compact=await modelRoster({compact:true},snapshot);
        result={tools:tools.map(tool=>{
          if(tool.name==='delegate') return {...tool,description:tool.description+' '+detailed};
          if(tool.name==='spawn') return {...tool,description:tool.description+' '+compact};
          return tool;
        })};
      }
      break;
    }
    case 'tools/call':{
      try{
        let value;
        if(msg.params.name==='delegate') {
          const token=msg.params._meta?.progressToken;
          let progress=0;
          const notify=typeof token==='string' || Number.isInteger(token)
            ? route=>notifySink({jsonrpc:'2.0',method:'notifications/progress',params:{
                progressToken:token,progress:++progress,message:`Trying ${route.provider} / ${route.model}`}})
            : undefined;
          value=await jobs.delegate(msg.params.arguments,notify);
        }
        else if(msg.params.name==='wait_many') value={workers:await Promise.all((await jobs.wait_many(msg.params.arguments)).map(applyFallbackPolicy))};
        else if(['spawn','follow_up','wait','cancel','session_usage'].includes(msg.params.name)) value=await jobs[msg.params.name](msg.params.arguments);
        else if(msg.params.name==='remember_capability') value=await remember(msg.params.arguments);
        else if(msg.params.name==='review_answer') value=await reviewAnswer(msg.params.arguments);
        else if(msg.params.name==='capabilities') value=await capabilityReport(msg.params.arguments);
        else if(msg.params.name==='discover_openrouter') value=await openRouterDiscoveryReport(msg.params.arguments);
        else if(msg.params.name==='discover_docs') value=await discoverDocs(msg.params.arguments);
        else if(msg.params.name==='list_workspace') value=await listWorkspace(msg.params.arguments);
        else throw Error('Unknown tool');
        if(msg.params.arguments?.compact===false &&
            ['delegate','spawn','follow_up','wait','wait_many'].includes(msg.params.name)) {
          value={...value,servingRuntime};
        }
        result={content:[{type:'text',text:JSON.stringify(await applyFallbackPolicy(value))}]};
      }catch(e){result={isError:true,content:[{type:'text',text:e.message}]};}
      break;
    }
    default:return {jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'Method not found'}};
  }
  return {jsonrpc:'2.0',id:msg.id,result};
}
async function runProbe(onlyRoute) {
  const logCheck=process.argv[4]==='--log-check';
  const fixture=logCheck ? logProbeFixture(process.argv[5]) : process.argv[4]==='--coverage-check' ? coverageProbeFixture(process.argv[5]) : null;
  const probe=logCheck ? {check:'unrecovered_job',fixtureSeed:process.argv[5] ?? null}
    : fixture ? {check:'search_coverage',fixtureSeed:process.argv[5] ?? null} : {check:'verification_code'};
  const code=fixture?.code ?? randomUUID();
  const task=fixture?.task ?? 'Read the terminal capture and return the verification code exactly.';
  const terminalOutput=fixture?.terminalOutput ?? 'Worker verification code: '+code;
  const result=await delegate({task,terminalOutput,nativeFallback:false,onlyRoute});
  const failure=probeVerificationFailure(result,code,{exactAnswer:Boolean(fixture)});
  const verified=failure===null;
  const attributable=result.status==='completed' && failure!=='probe_serving_evidence_missing';
  const review=attributable
    ? await reviewAnswer({delegationId:result.delegationId,turn:1,verdict:verified?'accepted':'incorrect'},
      probe)
    : null;
  const usage=attributable && servedAttemptUsage(result.attempts.at(-1));
  let coverageAnswer;
  if (probe.check === 'search_coverage' && typeof result.answer === 'string') {
    const words = new Set(result.answer.match(/[A-Za-z0-9_-]+/g) ?? []);
    coverageAnswer = {
      expectedId:code,
      mentionedIds:fixture.requestIds.filter(id => words.has(id)),
      exactAnswer:result.answer.trim() === code
    };
  }
  console.log(JSON.stringify({...result,...(fixture ? {check:probe.check,checkInput:terminalOutput} : {}),...(coverageAnswer ? {coverageAnswer} : {}),...(failure && result.status==='completed' ? {reasonCode:failure} : {}),...(usage ? {servedAttemptUsage:usage} : {}),...(onlyRoute?{onlyRoute}:{}),verified,review}));
  if(!verified) process.exitCode=1;
}
if(process.argv[2]==='--probe-openrouter'){
  try {
    const model=process.argv[3];
    if(!model?.endsWith(':free')) throw Error('Supply an exact OpenRouter :free model ID');
    await runProbe(model);
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}else if(process.argv[2]==='--probe'){
  await runProbe(process.argv[3]);
}else{
  // stdout carries JSON-RPC only. Anything else printed there corrupts the host's stream,
  // so route ordinary logging to stderr for the life of the server.
  // Set once the host stops reading our output: nothing more is written and the server winds down.
  let outputBroken=false;
  const send=message=>{ if(outputBroken) return; try { process.stdout.write(JSON.stringify(message)+'\n'); } catch {} };
  console.log=console.info=console.debug=console.warn=(...args)=>process.stderr.write(args.map(String).join(' ')+'\n');
  notifySink=send;
  // A crash removes every sidekick tool from the host for the rest of its session.
  // Log unexpected failures and keep serving.
  process.on('uncaughtException',error=>process.stderr.write(`free-sidekick: unexpected error: ${error?.stack ?? error}\n`));
  process.on('unhandledRejection',error=>process.stderr.write(`free-sidekick: unhandled rejection: ${error?.stack ?? error}\n`));
  // One shutdown for every way the host goes away. Workers still running (background jobs nobody can wait on)
  // are cancelled, and given up to 2 s to stop their CLI process, remove staged input copies and record the
  // cancel. Replies already written are handed to the OS before exit (up to 1 s). Called again, it does nothing.
  let shuttingDown=false;
  async function within(promise, ms) {
    let timer;
    try { return await Promise.race([promise,new Promise(resolve=>{timer=setTimeout(resolve,ms);})]); }
    finally { clearTimeout(timer); }
  }
  async function shutdown() {
    if(shuttingDown) return;
    shuttingDown=true;
    await within(jobs.cancelAll(),2000);
    if(!outputBroken) await within(new Promise(resolve=>process.stdout.write('',()=>resolve())),1000);
    // Give the runtime a turn to close network handles before forced termination on Windows.
    process.stdin.destroy();
    process.exitCode=0;
    setTimeout(()=>process.exit(0),2000).unref();
  }
  // Host closed the pipe: no answer can reach it.
  process.stdout.on('error',()=>{
    if(outputBroken) return;
    outputBroken=true;
    shutdown();
  });
  const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  let pending=0, closed=false;
  input.on('line',async line=>{
    if(!line.trim() || outputBroken) return;
    let msg;
    try { msg=JSON.parse(line); }
    catch { return send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}}); }
    pending++;
    try {
      const response=await respond(msg);
      if(response) send(response);
    } catch(error) {
      // Always answer with the request's id, or the host waits until its own timeout.
      if(msg?.id!==undefined) {
        const detail=error?.code==='BENCHMARK_CATALOG_MISSING' ? {code:-32002,message:error.message}
          : {code:-32603,message:'Internal error: '+(error?.message ?? String(error))};
        send({jsonrpc:'2.0',id:msg.id,error:detail});
      }
    } finally {
      pending--;
      // Input ended and the last accepted request has been answered: shut down (after broken output the
      // shutdown is already under way).
      if(closed && !pending && !outputBroken) shutdown();
    }
  });
  input.on('close',()=>{
    // Input ended: answer requests already received, then exit so no orphan
    // process keeps spending free quota. Background workers nobody can wait on stop now.
    closed=true;
    if(outputBroken) return;
    if(!pending) return shutdown();
    // Requests still being answered get a bounded grace period; the last one to finish shuts down sooner.
    setTimeout(shutdown,Number(process.env.SIDEKICK_CLOSE_GRACE_MS)||120000).unref();
  });
}



