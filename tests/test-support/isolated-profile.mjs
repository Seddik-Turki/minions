import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after} from 'node:test';

// Node 22.0 exposes fetch through a lazy accessor until first read. Materialize it before tests mock the method.
void globalThis.fetch;

const home = await mkdtemp(path.join(os.tmpdir(), 'minions-test-profile-'));
for (const key of Object.keys(process.env)) {
  if (/^(SIDEKICK_|FREELLMAPI_)/i.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
  XDG_CONFIG_HOME: home, CODEX_HOME: path.join(home, '.codex'),
  SIDEKICK_ENV_FILE: path.join(home, 'absent.env')
});
after(() => rm(home, {recursive: true, force: true, maxRetries: 3}));
