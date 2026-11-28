// Only the loopback Ollama service may receive local worker evidence.
export const ollamaBase = 'http://127.0.0.1:11434';

export async function readOllamaInventory(response) {
  const inventory = await response.json().catch(()=>null);
  if (!Array.isArray(inventory?.models)) throw Error('Ollama returned an unreadable model list.');
  return inventory.models.filter(entry=>typeof entry?.name==='string');
}

export async function inspectLocalModel(model, signal) {
  if (typeof model !== 'string' || !/^[\w./-]+:[\w.-]+$/.test(model) || /(?:^|[:-])cloud(?:$|-)/i.test(model))
    throw Error('Select an installed local Ollama model with an explicit tag.');
  const timeout = AbortSignal.timeout(5000);
  const response = await fetch(ollamaBase + '/api/show', {
    method: 'POST', redirect: 'error', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({model}), signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  if (!response.ok) throw Error('Ollama model lookup returned HTTP ' + response.status);
  const info = await response.json();
  if (info.remote_model || info.remote_host || !(info.model_info?.['general.parameter_count'] > 0))
    throw Error('Ollama did not confirm locally installed model weights.');
  if (!info.capabilities?.includes('tools')) throw Error('Ollama model does not advertise tool calls.');
  return ['text','code','tools', ...(info.capabilities.includes('vision') ? ['vision'] : [])];
}
