import './test-support/isolated-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {AREAS, buildIssue, createFeedback, defaultRepo, prefillUrl, runFeedback, sanitize} from './feedback.mjs';

const bin = fileURLToPath(new URL('./bin/free-sidekick.mjs', import.meta.url));
const fields = {title: 'Delegate fails with fetch failed on slow links', summary: 'Every route failed on the first request, then succeeded on retry.',
  expected: 'The first request should succeed.', evidence: 'status=unavailable reasonCode=all_routes_failed\nroute groq: fetch failed',
  fix: 'Give connection attempts longer to finish.', area: 'delegation', host: 'claude'};

async function temp(t, prefix) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

test('sanitize removes secrets, credentials, private paths and mentions but keeps diagnostic identifiers', () => {
  const home = path.join(os.tmpdir(), 'someone');
  const workspace = path.join(home, 'client-project');
  const sha = '5c34867'.padEnd(40, 'a');
  const secrets = ['sk-or-v1-0123456789abcdef0123456789abcdef', 'gsk_AbCdEf0123456789AbCdEf', 'ghp_0123456789abcdefghij0123',
    'AIzaSyA-0123456789abcdefghijklmnopqrstu', 'hunter2hunter2', 'eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl', 'a@b-private.example',
    'AbCdEfGh0123456789AbCdEfGh0123456789'];
  const raw = [`SIDEKICK_GROQ_FREE_KEY=${secrets[1]}`, `Authorization: Bearer ${secrets[0]}`, `token: ${secrets[2]}`, `key ${secrets[3]}`,
    `{"password": "${secrets[4]}"}`, `jwt ${secrets[5]}`, `mail ${secrets[6]}`, `blob ${secrets[7]}`,
    `file ${workspace}${path.sep}minions-captures${path.sep}x.stdout and ${JSON.stringify(workspace).slice(1, -1)}`,
    'C:\\Users\\Jane Doe\\Documents\\notes.txt and C:\\Users\\jane\\a\\b\\c\\d.log', '/home/jane/projects/app/src/main.rs', '/usr/local/lib/node/bin/node',
    'url https://user:pass@github.com/o/r?token=abc&x=1#frag', 'ping @octocat about it',
    'capture 2026-11-28T10-15-02-117Z-3f9a1c2b7d4e route oc-nemotron reason rate_limited id 9847ae1d-afe0-4918-b6f7-1af2056f3683 sha ' + sha].join('\n');
  const {text, redactions} = sanitize(raw, {workspace, home, prose: true});
  for (const secret of [...secrets, 'user:pass', 'token=abc', 'jane', 'Jane Doe', 'client-project', home]) assert.ok(!text.includes(secret), `${secret} leaked:\n${text}`);
  assert.match(text, /<workspace>[\\/]minions-captures[\\/]x\.stdout/);
  assert.match(text, /\.\.\/d\.log|…\/c\/d\.log/);
  assert.match(text, /`@octocat`/);
  assert.match(text, /https:\/\/github\.com\/o\/r\b/);
  for (const keep of ['2026-11-28T10-15-02-117Z-3f9a1c2b7d4e', 'oc-nemotron', 'rate_limited', '9847ae1d-afe0-4918-b6f7-1af2056f3683', sha])
    assert.ok(text.includes(keep), `${keep} was removed`);
  assert.ok(redactions.token >= 6 && redactions.secret >= 2 && redactions['private path'] >= 2 && redactions.email >= 1, JSON.stringify(redactions));
  assert.equal(sanitize(text, {workspace, home, prose: true}).text, text, 'sanitizing twice changes nothing');
  assert.deepEqual(sanitize('plain text, no secrets').redactions, {});
});

test('buildIssue is deterministic, sectioned, bounded and bound to the exact text by its consent token', () => {
  const first = buildIssue(fields, {repo: 'o/r'});
  assert.deepEqual(buildIssue(fields, {repo: 'o/r'}), first);
  assert.equal(first.reportKey, 'mfb-' + first.topicKey);
  assert.match(first.consentToken, /^[0-9a-f]{16}$/);
  for (const heading of ['Area', 'Summary', 'Expected behavior', 'Evidence (sanitized)', 'Environment', 'Proposed fix', 'Report key']) assert.ok(first.body.includes(`### ${heading}`), heading);
  assert.ok(first.body.includes('- Host: claude') && first.body.includes('- Minions: '));
  assert.notEqual(buildIssue({...fields, summary: fields.summary + ' More.'}, {repo: 'o/r'}).consentToken, first.consentToken);
  assert.notEqual(buildIssue(fields, {repo: 'o/other'}).consentToken, first.consentToken, 'the destination is part of consent');
  const long = buildIssue({...fields, evidence: Array.from({length: 200}, (_, i) => 'line ' + i + ' ' + 'x'.repeat(100)).join('\n')}, {repo: 'o/r'});
  assert.deepEqual(long.truncated, ['evidence']);
  assert.ok(long.body.length < 12000 && long.body.includes('[truncated]'));
  const fenced = buildIssue({...fields, evidence: 'before\n```\ninside fence\n```\nafter'}, {repo: 'o/r'});
  assert.match(fenced.body, /````text\nbefore/);
  assert.throws(() => buildIssue({...fields, title: 'short'}), /title/);
  assert.throws(() => buildIssue({...fields, summary: 'tiny'}), /Describe/);
  assert.throws(() => buildIssue({...fields, area: 'nope'}), /--area/);
  const bare = buildIssue({title: fields.title, summary: fields.summary}, {repo: 'o/r'});
  assert.ok(!bare.body.includes('### Evidence') && !bare.body.includes('### Proposed fix') && bare.body.includes('Other'));
});

test('the issue form fields match what the prefilled link sets', async () => {
  const form = await readFile(new URL('./.github/ISSUE_TEMPLATE/minions-feedback.yml', import.meta.url), 'utf8');
  const ids = [...form.matchAll(/^\s+id:\s*(\S+)/gm)].map(match => match[1]);
  const link = prefillUrl(buildIssue(fields, {repo: 'o/r'}));
  const params = new URL(link.url).searchParams;
  for (const name of ['area', 'summary', 'expected', 'evidence', 'environment', 'proposed-fix', 'report-key']) {
    assert.ok(ids.includes(name), `the form has no field ${name}`);
    assert.ok(params.has(name), `the link does not set ${name}`);
  }
  assert.equal(params.get('template'), 'minions-feedback.yml');
  assert.ok(form.includes(Object.values(AREAS).at(-1)) && Object.values(AREAS).every(label => form.includes(label)), 'every area is a dropdown option');
  assert.match(form, /type: checkboxes[\s\S]*required: true/, 'the reporter confirms the text themselves');
  const config = await readFile(new URL('./.github/ISSUE_TEMPLATE/config.yml', import.meta.url), 'utf8');
  assert.match(config, /blank_issues_enabled: true/);
  const huge = prefillUrl(buildIssue({...fields, summary: 'word '.repeat(700), evidence: 'e'.repeat(5000)}, {repo: 'o/r'}));
  assert.equal(huge.complete, false);
  assert.ok(huge.url.length < 1500 && new URL(huge.url).searchParams.get('title'));
  assert.equal(defaultRepo(), 'seddik-degla-ai/minions');
});

// A fake `gh` that records each call. `issues` is what any search returns; `auth` and `installed` switch it off.
function fakeGh({issues = [], auth = true, installed = true, createStatus = 0} = {}) {
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    if (!installed) return {status: null, stdout: '', stderr: '', error: Object.assign(Error('spawn gh ENOENT'), {code: 'ENOENT'})};
    const [one, two] = args;
    if (one === '--version') return {status: 0, stdout: 'gh version 2.0.0\n', stderr: ''};
    if (one === 'auth') return {status: auth ? 0 : 1, stdout: '', stderr: ''};
    if (one === 'issue' && two === 'list') return {status: 0, stdout: JSON.stringify(issues), stderr: ''};
    if (one === 'issue' && two === 'create') return createStatus === 0
      ? {status: 0, stdout: 'https://github.com/o/r/issues/42\n', stderr: ''} : {status: 1, stdout: '', stderr: 'GraphQL: no access'};
    return {status: 1, stdout: '', stderr: 'unexpected'};
  };
  return {run, calls, creates: () => calls.filter(call => call[1] === 'issue' && call[2] === 'create')};
}

test('submit sends exactly the previewed text once, remembers it, and refuses an unknown or altered token', async t => {
  const home = await temp(t, 'minions-feedback-home-');
  const gh = fakeGh();
  const feedback = createFeedback({home, run: gh.run, repo: 'o/r'});
  assert.throws(() => feedback.submit({token: 'not-a-token'}), /16-character/);
  assert.throws(() => feedback.submit({token: '0123456789abcdef'}), /No preview matches/);
  assert.equal(gh.calls.length, 0, 'nothing runs before a valid token');

  const issue = feedback.preview(fields, {workspace: home});
  assert.equal(gh.calls.length, 0, 'preview contacts no one');
  const pending = path.join(home, '.free-sidekick', 'feedback', 'pending', issue.consentToken + '.json');
  const stored = JSON.parse(await readFile(pending, 'utf8'));
  await writeFile(pending, JSON.stringify({...stored, body: stored.body + '\nInjected after consent.'}));
  assert.throws(() => feedback.submit({token: issue.consentToken}), /No preview matches/, 'text changed after the preview');
  await writeFile(pending, JSON.stringify(stored));

  const result = feedback.submit({token: issue.consentToken});
  assert.deepEqual(result, {status: 'created', url: 'https://github.com/o/r/issues/42'});
  const [create] = gh.creates();
  assert.deepEqual(create.slice(0, 8), ['gh', 'issue', 'create', '--repo', 'o/r', '--title', issue.title, '--body-file']);
  assert.equal(create.length, 9);
  const ledger = JSON.parse(await readFile(path.join(home, '.free-sidekick', 'feedback', 'filed.json'), 'utf8'));
  assert.deepEqual([ledger.length, ledger[0].url, ledger[0].token, ledger[0].via], [1, 'https://github.com/o/r/issues/42', issue.consentToken, 'gh']);
  assert.deepEqual(feedback.submit({token: issue.consentToken}), {status: 'already_filed', url: 'https://github.com/o/r/issues/42'});
  assert.equal(gh.creates().length, 1, 'a second submit files nothing');

  const again = feedback.preview({...fields, summary: fields.summary + ' It happened again.'}, {workspace: home});
  assert.notEqual(again.consentToken, issue.consentToken);
  assert.equal(again.topicKey, issue.topicKey, 'same title, same topic');
  assert.equal(feedback.submit({token: again.consentToken}).status, 'duplicate', 'the ledger blocks a second issue for the same problem');
  assert.equal(gh.creates().length, 1);
  assert.equal(feedback.submit({token: again.consentToken, allowDuplicate: true}).status, 'created');
});

test('possible duplicates on GitHub block filing until the user says the problem is different', async t => {
  const home = await temp(t, 'minions-feedback-dup-');
  const matches = [{number: 7, title: 'Delegate fetch failed on slow uplink', url: 'https://github.com/o/r/issues/7', state: 'OPEN'}];
  const gh = fakeGh({issues: matches});
  const feedback = createFeedback({home, run: gh.run, repo: 'o/r'});
  const {consentToken, topicKey} = feedback.preview(fields, {workspace: home});
  const blocked = feedback.submit({token: consentToken});
  assert.deepEqual([blocked.status, blocked.source, blocked.matches], ['duplicate', 'github', matches]);
  const searches = gh.calls.filter(call => call[2] === 'list').map(call => call[call.indexOf('--search') + 1]);
  assert.ok(searches.some(query => query.startsWith(topicKey)) && searches.some(query => /in:title$/.test(query)), searches.join(' | '));
  assert.equal(gh.creates().length, 0);
  assert.equal(feedback.submit({token: consentToken, allowDuplicate: true}).status, 'created');
  assert.equal(gh.creates().length, 1);
});

test('without a usable gh, submit hands back a prefilled link and files nothing; a filed issue can be recorded', async t => {
  const home = await temp(t, 'minions-feedback-url-');
  for (const options of [{installed: false}, {auth: false}]) {
    const gh = fakeGh(options);
    const feedback = createFeedback({home, run: gh.run, repo: 'o/r'});
    const {consentToken} = feedback.preview(fields, {workspace: home});
    const result = feedback.submit({token: consentToken});
    assert.equal(result.status, 'browser');
    assert.match(result.reason, /not installed|not signed in/);
    assert.ok(result.url.startsWith('https://github.com/o/r/issues/new?template=minions-feedback.yml&title='));
    assert.match(result.searchUrl, /^https:\/\/github\.com\/o\/r\/issues\?q=/);
    assert.equal(gh.creates().length, 0);
    assert.equal(await readFile(path.join(home, '.free-sidekick', 'feedback', 'filed.json'), 'utf8').catch(() => null), null, 'nothing is recorded as filed');
  }
  const gh = fakeGh();
  const feedback = createFeedback({home, run: gh.run, repo: 'o/r'});
  const {consentToken} = feedback.preview(fields, {workspace: home});
  assert.equal(feedback.submit({token: consentToken, via: 'url'}).status, 'browser');
  assert.equal(gh.calls.length, 0, 'via url never runs gh');
  assert.equal(feedback.submit({token: consentToken, via: 'gh'}).status, 'created');
  const second = createFeedback({home: await temp(t, 'minions-feedback-gh-'), run: fakeGh({installed: false}).run, repo: 'o/r'});
  const preview = second.preview(fields, {workspace: home});
  assert.equal(second.submit({token: preview.consentToken, via: 'gh'}).status, 'failed');
  assert.throws(() => second.record({token: preview.consentToken, url: 'https://github.com/other/r/issues/3'}), /must be an issue in o\/r/);
  assert.throws(() => second.record({token: preview.consentToken, url: 'https://example.com/o/r/issues/3'}), /must be an issue/);
  assert.deepEqual(second.record({token: preview.consentToken, url: 'https://github.com/o/r/issues/3'}), {status: 'recorded', url: 'https://github.com/o/r/issues/3'});
  assert.equal(second.submit({token: preview.consentToken}).status, 'already_filed');
  const sibling = second.preview({...fields, summary: fields.summary + ' Again, with more detail.'}, {workspace: home});
  assert.equal(second.submit({token: sibling.consentToken}).status, 'duplicate');
});

test('failures creating the issue are reported without file paths and are not recorded as filed', async t => {
  const home = await temp(t, 'minions-feedback-fail-');
  const gh = fakeGh({createStatus: 1});
  const feedback = createFeedback({home, run: gh.run, repo: 'o/r'});
  const {consentToken} = feedback.preview(fields, {workspace: home});
  const bodyFolders = async () => (await readdir(os.tmpdir())).filter(name => name.startsWith('minions-feedback-body-')).sort();
  const before = await bodyFolders();
  const result = feedback.submit({token: consentToken});
  assert.equal(result.status, 'failed');
  assert.match(result.error, /no access/);
  assert.equal(await readFile(path.join(home, '.free-sidekick', 'feedback', 'filed.json'), 'utf8').catch(() => null), null);
  assert.deepEqual(await bodyFolders(), before, 'the temporary body file is removed');
});

test('the command line previews exactly what is sent, hides secrets everywhere, and needs the token to submit', async t => {
  const home = await temp(t, 'minions-feedback-cli-');
  const workspace = path.join(home, 'client-project');
  await mkdir(workspace);
  const secret = 'gsk_SyntheticKeyValue0123456789';
  const evidenceFile = path.join(home, 'evidence.txt');
  await writeFile(evidenceFile, `GROQ_KEY=${secret}\nopened ${workspace}${path.sep}build.log\nreasonCode=all_routes_failed\n`);
  const empty = path.join(home, 'empty-path');
  await mkdir(empty);
  const env = {...process.env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, PATH: empty};
  const cli = (...args) => spawnSync(process.execPath, [bin, 'feedback', ...args], {env, encoding: 'utf8', timeout: 30000, cwd: workspace});
  const preview = cli('preview', '--title', fields.title, '--summary', fields.summary, '--evidence-file', evidenceFile, '--area', 'delegation', '--host', 'codex', '--workspace', workspace);
  assert.equal(preview.status, 0, preview.stderr);
  const token = /Consent token: ([0-9a-f]{16})/.exec(preview.stdout)?.[1];
  assert.ok(token);
  assert.match(preview.stdout, /Destination: seddik-degla-ai\/minions\. Nothing has been sent\./);
  assert.match(preview.stdout, /Redacted before preview: .*token/);
  assert.match(preview.stdout, /<workspace>[\\/]build\.log/);
  assert.match(preview.stdout, /reasonCode=all_routes_failed/);
  const everything = preview.stdout + preview.stderr + (await readdir(path.join(home, '.free-sidekick', 'feedback', 'pending')).then(names => Promise.all(names.map(name =>
    readFile(path.join(home, '.free-sidekick', 'feedback', 'pending', name), 'utf8')))).then(parts => parts.join('')));
  for (const leaked of [secret, workspace, 'client-project']) assert.ok(!everything.includes(leaked), `${leaked} leaked`);

  // Windows PowerShell redirection produces BOM-prefixed UTF-16LE evidence.
  const historyFile=path.join(home,'history.ndjson');
  await writeFile(historyFile,JSON.stringify({delegationId:'sample',error:secret,reason:'quota_exhausted',requests:0}));
  const evidence=spawnSync(process.execPath,[bin,'feedback','evidence','sample'],{
    env:{...env,SIDEKICK_MEMORY:historyFile},cwd:workspace,encoding:'utf8'});
  assert.equal(evidence.status,0,evidence.stderr);
  await writeFile(evidenceFile,Buffer.from('\ufeff'+evidence.stdout,'utf16le'));
  const inputFile=path.join(home,'input.json');
  await writeFile(inputFile,'\ufeff'+JSON.stringify({title:fields.title,summary:fields.summary}));
  const encoded=cli('preview','--input',inputFile,'--evidence-file',evidenceFile,'--json');
  assert.equal(encoded.status,0,encoded.stderr);
  const body=JSON.parse(encoded.stdout).body;
  assert.match(body,/quota_exhausted/);
  assert.ok(!body.includes('\0') && !body.includes(secret));

  const pending=path.join(home,'.free-sidekick','feedback','pending');
  const existing=await readdir(pending);
  for (const option of ['--evidence-file','--input','--workspace']) {
    const incomplete=cli('preview','--title',fields.title,'--summary',fields.summary,option,'--json');
    assert.equal(incomplete.status,1,option);
    assert.equal(incomplete.stdout,'');
    assert.ok(incomplete.stderr.includes(option+' requires a path'),incomplete.stderr);
  }
  assert.deepEqual(await readdir(pending),existing);

  const missing = cli('preview', '--input', path.join(home, 'missing.json'), '--json');
  assert.equal(missing.status, 1, 'a missing input file is an error, not a preview');
  assert.equal(missing.stdout, '');
  assert.ok(!missing.stderr.includes(home), 'the error names no private path: ' + missing.stderr);

  assert.equal(cli('submit').status, 1);
  assert.match(cli('submit').stderr, /--consent/);
  const wrong = cli('submit', '--consent', '0123456789abcdef');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /No preview matches/);
  const browser = cli('submit', '--consent', token);
  assert.equal(browser.status, 0, browser.stderr);
  assert.match(browser.stdout, /Not filed from here \(gh is not installed\)/);
  assert.match(browser.stdout, /issues\/new\?template=minions-feedback\.yml/);
  assert.match(browser.stdout, new RegExp(`feedback record --consent ${token}`));
  const asJson = JSON.parse(cli('submit', '--consent', token, '--via', 'url', '--json').stdout);
  assert.equal(asJson.status, 'browser');
  assert.equal(cli('record', '--consent', token, '--url', 'https://github.com/seddik-degla-ai/minions/issues/9').status, 0);
  assert.match(cli('submit', '--consent', token).stdout, /Already filed: https:\/\/github\.com\/seddik-degla-ai\/minions\/issues\/9/);
  assert.equal(cli('bogus').status, 1);
  assert.match(cli('bogus').stderr, /Usage:/);
  assert.equal(cli('preview', '--title', 'short', '--summary', 'tiny').status, 1);
  assert.equal(cli('preview', '--title', fields.title, '--summary', fields.summary, '--repo', 'not a repo').status, 1);
});

test('runFeedback maps results to exit codes without touching the network', async () => {
  const logs = [], errors = [];
  const io = feedback => ({feedback, log: text => logs.push(text), error: text => errors.push(text)});
  const duplicate = {submit: () => ({status: 'duplicate', source: 'github', matches: [{url: 'https://github.com/o/r/issues/7', title: 'Same bug'}]})};
  assert.equal(await runFeedback({_: ['submit'], consent: '0123456789abcdef'}, io(duplicate)), 2);
  assert.match(logs.at(-1), /Possible duplicate \(github\); nothing was filed[\s\S]*issues\/7[\s\S]*--allow-duplicate/);
  assert.equal(await runFeedback({_: ['submit'], consent: '0123456789abcdef'}, io({submit: () => ({status: 'failed', error: 'gh could not create the issue'})})), 1);
  assert.match(errors.at(-1), /gh could not create/);
  assert.equal(await runFeedback({_: ['submit'], consent: '0123456789abcdef', json:true}, io({submit: () => ({status:'failed'})})), 1);
  assert.equal(await runFeedback({_: ['submit'], consent: 'x', 'allow-duplicate': true}, io({submit: ({allowDuplicate}) => ({status: allowDuplicate ? 'created' : 'duplicate', url: 'https://github.com/o/r/issues/1', matches: []})})), 0);
});
