// Local inference runtimes that expose a tool-capable, OpenAI-compatible chat endpoint on this machine.
// Requests go only to a loopback origin: the built-in default, or a loopback address the user sets in the
// runtime's URL variable. Nothing here accepts a catalog- or model-supplied destination.
import {randomUUID} from 'node:crypto';
import {inspectLocalModel as inspectOllamaModel, ollamaBase, readOllamaInventory} from './ollama.mjs';

export const localRuntimes = {
  ollama: {id:'ollama', label:'Ollama', modelEnv:'SIDEKICK_OLLAMA_MODEL', urlEnv:null, defaultBase:ollamaBase,
    docs:'https://docs.ollama.com/capabilities/tool-calling'},
  lmstudio: {id:'lmstudio', label:'LM Studio', modelEnv:'SIDEKICK_LMSTUDIO_MODEL', urlEnv:'SIDEKICK_LMSTUDIO_URL',
    defaultBase:'http://127.0.0.1:1234', docs:'https://lmstudio.ai/docs/developer/openai-compat/tools'},
  llamacpp: {id:'llamacpp', label:'llama.cpp', modelEnv:'SIDEKICK_LLAMACPP_MODEL', urlEnv:'SIDEKICK_LLAMACPP_URL',
    defaultBase:'http://127.0.0.1:8080', docs:'https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md'}
};
export const localRuntimeIds = Object.keys(localRuntimes);
export const localEnvNames = localRuntimeIds.flatMap(id => [localRuntimes[id].modelEnv, localRuntimes[id].urlEnv]).filter(Boolean);
// Route ID that asks for "any local route, never a hosted one".
export const localOnlyRoute = 'local';
export const isLocalRuntime = id => typeof id === 'string' && Object.hasOwn(localRuntimes, id);

const loopbackHost = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
// The validated origin for a runtime. Throws for anything that is not a plain loopback http origin.
export function localBase(id, env = process.env) {
  const runtime = localRuntimes[id];
  if (!runtime) throw Error('Unknown local runtime ' + id);
  const configured = runtime.urlEnv ? env[runtime.urlEnv] : undefined;
  if (!configured) return runtime.defaultBase;
  let url;
  try { url = new URL(configured); } catch { throw Error(runtime.urlEnv + ' is not a valid URL.'); }
  if (url.protocol !== 'http:' || !loopbackHost.test(url.hostname) || url.username || url.password ||
      !['', '/'].includes(url.pathname) || url.search || url.hash)
    throw Error(runtime.urlEnv + ' must be a plain http://127.0.0.1:PORT origin. Minions sends local-runtime requests only to loopback.');
  return url.origin;
}
export const localChatUrl = (id, env) => localBase(id, env) + '/v1/chat/completions';

const modelName = /^[\w./:@+-]{1,200}$/;
const probeMs = () => Number(process.env.SIDEKICK_LOCAL_PROBE_MS) > 0 ? Number(process.env.SIDEKICK_LOCAL_PROBE_MS) : 30000;
// One request whose single deadline covers the headers and the whole JSON body, so a runtime that sends headers
// and then stalls cannot hang the caller. The caller's signal also cancels while the body is being read.
// "Connection: close" leaves no pooled socket behind when a short-lived CLI process exits.
async function requestLocal(url, signal, init = {}, ms = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  const relay = () => controller.abort(signal.reason);
  if (signal?.aborted) relay(); else signal?.addEventListener('abort', relay, {once: true});
  try {
    const response = await fetch(url, {redirect:'error', ...init, headers:{Connection:'close', ...init.headers}, signal: controller.signal});
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch {}
    return {ok: response.ok, status: response.status, body};
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', relay); }
}
const timedOut = error => error?.name === 'TimeoutError';
// Full inventory entries ({name, size?}) a runtime reports. Ollama's list is the only one that carries sizes.
export async function listLocalEntries(id, signal) {
  const runtime = localRuntimes[id];
  let result;
  try { result = await requestLocal(id === 'ollama' ? ollamaBase + '/api/tags' : localBase(id) + '/v1/models', signal); }
  catch (error) {
    if (signal?.aborted || /must be a plain|not a valid URL/.test(error.message)) throw error;
    if (timedOut(error)) throw Error(runtime.label + ' did not answer the model list request in time.');
    const startHint = {
      ollama: 'Start Ollama (or run ollama serve) and retry.',
      lmstudio: 'Start the local server in LM Studio with a tool-capable model loaded and retry.',
      llamacpp: 'Start llama-server with a tool-capable model and retry.'
    }[id];
    const portHint = runtime.urlEnv
      ? ' If the server uses another local port, set ' + runtime.urlEnv + ' to its loopback origin.'
      : '';
    throw Error(runtime.label + ' is not reachable at ' + localBase(id) +
      '. ' + startHint + portHint + ' Tool setup: ' + runtime.docs);
  }
  if (!result.ok) throw Error(runtime.label + (id === 'ollama' ? ' inventory' : ' model list') + ' returned HTTP ' + result.status);
  if (id === 'ollama') return (await readOllamaInventory({json: async () => result.body})).map(({name, size}) => ({name, size}));
  if (!Array.isArray(result.body?.data)) throw Error(runtime.label + ' returned an unreadable model list.');
  return result.body.data.map(entry => entry?.id).filter(value => typeof value === 'string' && value).map(name => ({name}));
}
// Model IDs a runtime reports.
export async function listLocalModels(id, signal) {
  return (await listLocalEntries(id, signal)).map(entry => entry.name);
}
// Cheap per-round check that the selected model is still served by the runtime.
export const localProbeMs = probeMs;
export function validLocalModelId(model) {
  return typeof model === 'string' && modelName.test(model);
}
export async function inspectLocalRuntimeModel(id, model, signal, listedNames) {
  if (id === 'ollama') return inspectOllamaModel(model, signal);
  const runtime = localRuntimes[id];
  if (!validLocalModelId(model)) throw Error('Select a ' + runtime.label + ' model ID from its model list.');
  const listed = listedNames ? listedNames.has(model) : (await listLocalModels(id, signal)).includes(model);
  if (!listed) throw Error(runtime.label + ' does not list model ' + model + '.');
  return ['text', 'code', 'tools'];
}
const probeTool = {type:'function', function:{name:'record_marker', description:'Record the marker value.',
  parameters:{type:'object', properties:{value:{type:'string'}}, required:['value']}}};
// A runtime counts as connected only after the model actually answers a request by calling a tool.
export async function probeToolUse(id, model, signal) {
  const runtime = localRuntimes[id];
  const marker = randomUUID();
  let result;
  try {
    result = await requestLocal(localChatUrl(id), signal, {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model, temperature:0, max_tokens:512, stream:false, tools:[probeTool], messages:[
        {role:'system', content:'You are a function-calling test. Answer only by calling the provided function.'},
        {role:'user', content:'Call record_marker with value "' + marker + '".'}]})}, probeMs());
  } catch (error) {
    if (signal?.aborted) throw error;
    throw Error(runtime.label + ' did not answer the tool-use probe (' + (timedOut(error) ? 'timed out' : 'connection failed') + ').');
  }
  if (!result.ok) throw Error(runtime.label + ' rejected the tool-use probe with HTTP ' + result.status +
    (id === 'llamacpp' ? '. Start llama-server with a chat template that supports tools (--jinja).' : '.'));
  const call = result.body?.choices?.[0]?.message?.tool_calls?.[0]?.function;
  const source = 'Model ' + model + ' on ' + runtime.label;
  if (call?.name !== 'record_marker') throw Error(source + ' did not make the requested tool call.');
  let args = call.arguments;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); }
    catch { throw Error(source + ' called record_marker with invalid JSON arguments.'); }
  }
  if (args?.value !== marker) throw Error(source + ' called record_marker without the expected marker value.');
}
// Verify a selection: reachable, listed, and able to call tools. Returns the capabilities Minions may claim.
export async function connectLocalRuntime(id, model, signal) {
  const capabilities = await inspectLocalRuntimeModel(id, model, signal);
  if (id !== 'ollama') await probeToolUse(id, model, signal);
  return capabilities;
}
