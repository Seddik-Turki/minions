import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadPluginKeys, pluginKeyVariable} from './bin/plugin-keys.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(readFileSync(path.join(root, 'providers.json'), 'utf8'));
const byId = Object.fromEntries(catalog.map(p => [p.id, p]));

test('a plugin option fills a missing provider key and its variable is removed', () => {
  const env = {[pluginKeyVariable('groq')]: '  gsk_example_value  '};
  assert.deepEqual(loadPluginKeys(catalog, env), ['groq']);
  assert.equal(env[byId.groq.keyEnv], 'gsk_example_value');
  assert.equal(env.MINIONS_PLUGIN_KEY_GROQ, undefined);
});

test('an existing key always wins, and an unset option (empty string) never blanks it', () => {
  const env = {[byId.groq.keyEnv]: 'from-environment', MINIONS_PLUGIN_KEY_GROQ: 'from-plugin', MINIONS_PLUGIN_KEY_GEMINI: ''};
  assert.deepEqual(loadPluginKeys(catalog, env), []);
  assert.equal(env[byId.groq.keyEnv], 'from-environment');
  assert.equal(env[byId.gemini.keyEnv], undefined);
  assert.deepEqual(Object.keys(env).filter(k => k.startsWith('MINIONS_PLUGIN')), []);
});

test('placeholders and values with inner whitespace are ignored', () => {
  const env = {MINIONS_PLUGIN_KEY_GROQ: '${user_config.groq_key}', MINIONS_PLUGIN_KEY_GEMINI: 'two words'};
  assert.deepEqual(loadPluginKeys(catalog, env), []);
  assert.equal(env[byId.groq.keyEnv], undefined);
  assert.equal(env[byId.gemini.keyEnv], undefined);
});

test('every plugin option is sensitive, optional, and maps to a keyed provider through its own variable', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  const env = manifest.mcpServers['free-sidekick'].env;
  assert.ok(Object.keys(manifest.userConfig).length >= 1);
  for (const [key, option] of Object.entries(manifest.userConfig)) {
    assert.equal(option.sensitive, true, key);
    assert.equal(option.required, false, key);
    const id = key.replace(/_key$/, '');
    assert.ok(byId[id]?.keyEnv, `${id} is a keyed provider`);
    assert.equal(env[pluginKeyVariable(id)], '${user_config.' + key + '}');
  }
  for (const name of Object.keys(env)) assert.match(name, /^MINIONS_PLUGIN_KEY_/, 'the manifest never sets a provider variable directly');
});

test('a key in the Minions settings file wins over an older key from the plugin dialog', async t => {
  const {mkdtempSync, mkdirSync, writeFileSync, rmSync} = await import('node:fs');
  const {spawnSync} = await import('node:child_process');
  const {tmpdir} = await import('node:os');
  const {pathToFileURL} = await import('node:url');
  const dir = mkdtempSync(path.join(tmpdir(), 'minions-plugin-order-'));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 5}));
  const home = path.join(dir, 'home'), log = path.join(dir, 'sent.log');
  mkdirSync(path.join(home, '.free-sidekick'), {recursive: true});
  writeFileSync(path.join(dir, 'stub.mjs'), `import {appendFileSync} from 'node:fs';
globalThis.fetch = async (url, init = {}) => {
  const h = init.headers instanceof Headers ? Object.fromEntries(init.headers) : (init.headers || {});
  appendFileSync(${JSON.stringify(log)}, String(h.Authorization || h.authorization || '').replace(/^Bearer /, '') + '\\n');
  return new Response('{"error":{"message":"invalid api key"}}', {status: 401, headers: {'content-type': 'application/json'}});
};`);
  const env = {...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: path.join(home, 'la'), APPDATA: path.join(home, 'ad'),
    SIDEKICK_ENV_FILE: path.join(dir, 'none.env'), MINIONS_PLUGIN_KEY_GROQ: 'plugin-value',
    NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'stub.mjs')).href};
  delete env.GROQ_API_KEY; delete env.SIDEKICK_GROQ_FREE_KEY; delete env.SIDEKICK_MEMORY;
  const connect = () => spawnSync(process.execPath, [path.join(root, 'bin', 'free-sidekick.mjs'), 'connect', 'groq', '--workspace', dir],
    {cwd: dir, env, encoding: 'utf8', timeout: 90000});
  writeFileSync(path.join(home, '.free-sidekick', 'settings.json'), JSON.stringify({[byId.groq.keyEnv]: 'saved-value'}));
  const run = connect();
  const sent = [...new Set(readFileSync(log, 'utf8').trim().split('\n'))];
  assert.deepEqual(sent, ['saved-value'], 'only the settings key is sent');
  assert.match(run.stderr + run.stdout, /"source":"settings"/);
});
