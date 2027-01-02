import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checkOnly = process.argv.includes('--check');
const normalize = s => s.replace(/\r\n/g, '\n');

const modelsOut = normalize(
  execFileSync(process.execPath, [path.join(root, 'bin/free-sidekick.mjs'), 'models'], { encoding: 'utf8' })
);
const canonicalModels = path.join(root, 'skills/free-sidekick/MODELS.md');
const drifted = [];

function syncFile(target, expected, label) {
  let current = null;
  try { current = normalize(readFileSync(target, 'utf8')); } catch {}
  if (current === expected) return;
  drifted.push(label);
  if (!checkOnly) {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, expected, 'utf8');
  }
}

syncFile(canonicalModels, modelsOut, 'skills/free-sidekick/MODELS.md');

for (const name of ['SKILL.md', 'MODELS.md', 'REFERENCE.md']) {
  const source = name === 'MODELS.md'
    ? modelsOut
    : normalize(readFileSync(path.join(root, 'skills/free-sidekick', name), 'utf8'));
  for (const dir of ['.agents/skills/free-sidekick', '.claude/skills/free-sidekick']) {
    syncFile(path.join(root, dir, name), source, `${dir}/${name}`);
  }
}

if (checkOnly) {
  if (drifted.length) {
    console.error('Out of sync:\n' + drifted.map(f => '  - ' + f).join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Skills and MODELS.md are in sync.');
  }
} else {
  console.log(drifted.length
    ? 'Updated:\n' + drifted.map(f => '  - ' + f).join('\n')
    : 'Already in sync.');
}
