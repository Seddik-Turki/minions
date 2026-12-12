// Keys entered in the Claude Code plugin's configuration dialog. Claude Code keeps sensitive options in its credential
// store and passes them to the MCP server as MINIONS_PLUGIN_KEY_<PROVIDER>. An option the user never set arrives as an
// empty string, which is why these names are separate from the provider variables: an empty value must never blank a
// key the user already has. Plugin keys come last: the environment, Free Sidekick's .env, its settings file and keys
// saved with private entry all win. The variables are removed as soon as they are read, so they never reach worker
// or tool child processes; the values wait in memory until the other sources have loaded.
export const pluginKeyVariable = id => 'MINIONS_PLUGIN_KEY_' + String(id).toUpperCase().replace(/[^A-Z0-9]/g, '_');

// Reads and removes the plugin variables. Returns {providerId: key} for usable values only.
export function takePluginKeys(catalog, env = process.env) {
  const taken = {};
  for (const provider of catalog) {
    if (!provider.keyEnv) continue;
    const name = pluginKeyVariable(provider.id);
    const value = typeof env[name] === 'string' ? env[name].trim() : '';
    delete env[name];
    // Reject an unsubstituted placeholder or anything with whitespace inside: neither is a usable key.
    if (value && !/^\$\{.*\}$/.test(value) && !/\s/.test(value)) taken[provider.id] = value;
  }
  return taken;
}

// Fills provider variables that are still empty. Returns the IDs it filled.
export function applyPluginKeys(taken, catalog, env = process.env) {
  const applied = [];
  for (const provider of catalog) {
    if (!provider.keyEnv || !taken[provider.id] || env[provider.keyEnv]) continue;
    env[provider.keyEnv] = taken[provider.id];
    applied.push(provider.id);
  }
  return applied;
}

export const loadPluginKeys = (catalog, env = process.env) => applyPluginKeys(takePluginKeys(catalog, env), catalog, env);
