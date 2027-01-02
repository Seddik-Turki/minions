import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const normalize = s => s.replace(/\r\n/g, '\n');

test('skill copies stay identical to skills/free-sidekick', async () => {
  for (const name of ['SKILL.md', 'MODELS.md', 'REFERENCE.md']) {
    const canonical = normalize(await readFile(path.join(root, 'skills/free-sidekick', name), 'utf8'));
    for (const hostDir of ['.agents/skills/free-sidekick', '.claude/skills/free-sidekick']) {
      const copy = normalize(await readFile(path.join(root, hostDir, name), 'utf8'));
      assert.equal(copy, canonical, `${hostDir}/${name} drifted from skills/free-sidekick/${name}`);
    }
  }
});

test('MODELS.md matches free-sidekick models output', async () => {
  const committed = normalize(await readFile(path.join(root, 'skills/free-sidekick/MODELS.md'), 'utf8')).trim();
  const generated = normalize(execFileSync(process.execPath, [path.join(root, 'bin/free-sidekick.mjs'), 'models'], { encoding: 'utf8' })).trim();
  assert.equal(committed, generated);
});

test('plugin manifest matches package version and declares all direct provider hosts', async () => {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const plugin = JSON.parse(await readFile(path.join(root, '.claude-plugin/plugin.json'), 'utf8'));
  const providers = JSON.parse(await readFile(path.join(root, 'providers.json'), 'utf8'));
  assert.equal(plugin.version, pkg.version);
  const declared = new Set(plugin.network?.hosts ?? []);
  for (const provider of providers) {
    if (!provider.url) continue;
    const host = new URL(provider.url.replace('{account}', 'account')).hostname;
    assert.ok(declared.has(host), `Missing ${host} (${provider.id}) in .claude-plugin/plugin.json network.hosts`);
  }
});

test('active docs do not link to moved root files', async () => {
  const moved = /\((?:server|worker|jobs|usage|feedback|cli-worker|discovery|local-runtimes|ollama|public-docs)\.mjs\)|\((?:pilot|build-log-pilot|codex-retry-edit-pilot|retry-delay-pilot|retry-edit-pilot)\.json\)/;
  for (const doc of ['README.md', 'GUIDE.md', 'BENCHMARK.md', 'docs/MANUAL.md', 'docs/NOTES.md']) {
    const text = await readFile(path.join(root, doc), 'utf8');
    const match = text.match(moved);
    assert.equal(match, null, `${doc} still links to moved root file ${match?.[0]}`);
  }
});

test('sync-skills --check passes and long-session simulation is deterministic', async () => {
  const syncOut = execFileSync(process.execPath, [path.join(root, 'scripts/sync-skills.mjs'), '--check'], { encoding: 'utf8' });
  assert.match(syncOut, /in sync/);
  const sim = JSON.parse(execFileSync(process.execPath, [path.join(root, 'bench/long-session-sim.mjs'), '--steps', '12', '--json'], { encoding: 'utf8' }));
  assert.equal(sim.simulation, true);
  assert.equal(sim.billingMeasured, false);
  assert.equal(sim.direct.exactMatches, 12);
  assert.equal(sim.minions.exactMatches, 12);
  assert.ok(sim.delta.resentTokensReductionPct > 0);
  assert.ok(sim.delta.largeDumpsReductionPct === 100);
});
