import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import { checkProposal, previewProposal, editPatch } from '../bin/check-edit.mjs';

test('CRLF source', () => assert.equal(checkProposal('a\r\nb\r\n', { line: 2, before: 'b', after: 'B' }), 'current'));
test('CR lines', () => assert.equal(checkProposal('a\rb', { line: 2, before: 'b', after: 'c' }), 'current'));
test('stale mismatch or missing', () => {
  assert.equal(checkProposal('a\nb', { line: 2, before: 'x', after: 'y' }), 'stale');
  assert.equal(checkProposal('a', { line: 2, before: 'a', after: 'b' }), 'stale');
});
test('invalid CR in before', () => assert.equal(checkProposal('a', { line: 1, before: 'a\r', after: 'b' }), 'invalid'));
test('invalid range length', () => assert.equal(checkProposal('a', { line: 1, before: 'a\nb', after: 'x' }), 'invalid'));
test('empty source has zero lines', () => assert.equal(checkProposal('', { line: 1, before: '', after: 'x' }), 'stale'));
test('no-op rejected', () => assert.equal(checkProposal('a', { line: 1, before: 'a', after: 'a' }), 'invalid'));
test('duplicate lines use exact range', () => {
  const source = 'a\na\n';
  assert.equal(checkProposal(source, { line: 2, before: 'a', after: 'b' }), 'current');
  assert.equal(checkProposal(source, { line: 3, before: 'a', after: 'b' }), 'stale');
});

test('only absent endLine defaults to line', () => {
  for (const endLine of [undefined, null, 0, 1.5, '1', Infinity])
    assert.equal(checkProposal('a', { line: 1, endLine, before: 'a', after: 'b' }), 'invalid');
});

test('never relocate an edit to identical text elsewhere', () => {
  const edit = { line: 2, endLine: 3, before: '  a\nb', after: 'x' };
  assert.equal(checkProposal('x\r\n  a\r\nb\r\n', edit), 'current');
  assert.equal(checkProposal('  a\nb\n  a\nb\n', edit), 'stale');
  assert.equal(checkProposal('x\na\nb\n', edit), 'stale');
});

test('line and block checks enforce worker proposal limits', () => {
  const line = { line: 1, before: 'a', after: 'a\nb' };
  const block = { ...line, endLine: 1 };
  assert.equal(checkProposal('a', line), 'invalid');
  assert.equal(checkProposal('a', block), 'current');
  assert.equal(checkProposal('\n', { ...block, before: '' }), 'invalid');
  assert.equal(checkProposal('\n', { ...line, before: '', after: 'x' }), 'current');
  for (const [edit, limit] of [[line, 4096], [block, 16384]]) {
    const max = 'x'.repeat(limit);
    assert.equal(checkProposal('a', { ...edit, after: max }), 'current');
    assert.equal(checkProposal('a', { ...edit, after: max + 'x' }), 'invalid');
    assert.equal(checkProposal(max + 'x', { ...edit, before: max + 'x', after: 'y' }), 'invalid');
  }
});

test('mixed newline styles', () => {
  assert.equal(previewProposal('a\r\nb\nc\rd', { line: 2, endLine: 3, after: 'X\nY' }), 'a\r\nX\nY\rd');
});
test('final line', () => {
  assert.equal(previewProposal('a\nb\nc', { line: 3, after: 'Z' }), 'a\nb\nZ');
});
test('empty replacement', () => {
  assert.equal(previewProposal('a\nb\nc\n', { line: 2, after: '' }), 'a\n\nc\n');
});
test('literal dollars', () => {
  assert.equal(previewProposal('a\nb\nc', { line: 2, after: "$$$&$1$`$'" }), "a\n$$$&$1$`$'\nc");
});

test('preview preserves BOM, line endings and untouched final text', () => {
  assert.equal(previewProposal('\uFEFFold\r\nlast', {line:1, after:'x\ny'}), '\uFEFFx\r\ny\r\nlast');
  assert.equal(previewProposal('a\rb', {line:2, after:'x\ny'}), 'a\rx\ry');
  assert.equal(previewProposal('a', {line:1, after:'x\ny'}), 'x\ny');
});

test('preview uses first file separator on an unterminated final line', () => {
  const source = 'a\r\nb\nc\rOLD';
  const edit = {line:4, endLine:4, before:'OLD', after:'$&\n$1'};
  assert.equal(checkProposal(source, edit), 'current');
  assert.equal(previewProposal(source, edit), 'a\r\nb\nc\r$&\r\n$1');
});

const apply = (file, source, updated, edit) => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-patch-'));
  try {
    writeFileSync(join(dir, file), source);
    const patch = editPatch(file, source, updated, edit);
    execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', '-'], {cwd: dir, input: patch});
    assert.equal(readFileSync(join(dir, file), 'utf8'), updated);
    return patch;
  } finally { rmSync(dir, {recursive: true, force: true}); }
};
test('applies real git patch and preserves no final newline', () => {
  const source = 'a\nb\nc', updated = 'a\nB\nc';
  const patch = apply('x.txt', source, updated, {line: 2});
  assert.match(patch, /\\ No newline at end of file/);
});

test('patch handles block growth, empty file and changed unterminated lines', () => {
  apply('x.txt','a\r\nb\r\nc\r\n','a\r\nB\r\nc\r\n',{line:2});
  apply('a.txt','old','new',{line:1});
  apply('a.txt','old','',{line:1});
  apply('a.txt','a\nb\nc\n','new\nlast\nc\n',{line:1,endLine:2});
  apply('a.txt','a\nb\nc','a\nend\n',{line:2,endLine:3});
  apply('a.txt','a\nb\nc','a\nb\n',{line:3});
  apply('a.txt','a\nb\nc','a\nb\nc\nd\ne',{line:3});
});

test('patch limits context and excludes unrelated source', () => {
  const source='private\n1\n2\n3\n4\n5\n6\n7\nprivate\n';
  const patch=apply('x.txt',source,source.replace('4','four'),{line:5});
  assert.doesNotMatch(patch,/private/);
  assert.match(patch,/@@ -2,7 \+2,7 @@/);
});
