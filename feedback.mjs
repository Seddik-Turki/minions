// User-consented GitHub feedback for Minions.
//
// `preview` sanitizes the agent's evidence and builds the exact issue text without contacting anyone. Its consent
// token is a digest of that text, so `submit` can only send what the user was shown. `submit` checks for duplicates
// (a local ledger, then GitHub through `gh`), creates the issue through `gh`, or hands back a prefilled browser link
// the user submits themselves. Nothing is filed without a matching token, and nothing here reads project files.
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const packageInfo = () => { try { return JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8')); } catch { return {}; } };
export const defaultRepo = () => /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(packageInfo().repository?.url ?? '')?.[1] ?? 'seddik-degla-ai/minions';
const validRepo = repo => typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo);
const TEMPLATE = 'minions-feedback.yml';

export const AREAS = {
  delegation: 'Delegation and routing',
  providers: 'Providers and onboarding',
  capture: 'Capture and reminder hooks',
  usage: 'Usage dashboard',
  install: 'Installer and host registration',
  docs: 'Skill and documentation',
  other: 'Other'
};

// ---------- Sanitizing ----------
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mark = kind => `[redacted:${kind}]`;
const SAFE_LONG_TOKEN = [/^\d{4}-\d{2}-\d{2}T/, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, /^[0-9a-f]{40}$/i];

// Removes what an issue must never carry: keys and tokens, credentials in URLs, the user's name, home and workspace
// paths, absolute paths (kept as their last two segments), emails and URL query strings. Returns the clean text and
// how many items of each kind were removed. `prose` also defuses @mentions, which would notify real GitHub users.
export function sanitize(text, {workspace, home = os.homedir(), prose = false} = {}) {
  const counts = {};
  let out = String(text ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  const sub = (pattern, kind, replacement) => {
    out = out.replace(pattern, (...match) => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      // A function callback does not expand $1, so string replacements are expanded here.
      return typeof replacement === 'function' ? replacement(...match) : replacement.replace(/\$(\d)/g, (_, group) => match[Number(group)] ?? '');
    });
  };
  sub(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, 'private key', mark('private key'));
  sub(/(\bhttps?:\/\/)[^\s/@]+@/gi, 'url credentials', '$1');
  sub(/(\bhttps?:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/gi, 'url query', '$1');
  for (const [root, tag] of [[workspace, '<workspace>'], [home, '<home>']].filter(([root]) => root && String(root).length > 3)) {
    const base = String(root).replace(/[\\/]+$/, '');
    for (const variant of new Set([base, base.replace(/\\/g, '\\\\'), base.replace(/\\/g, '/')]))
      sub(new RegExp(escapeRegExp(variant), 'gi'), 'private path', tag);
  }
  sub(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/"'`<>|:*?\n]+/gi, 'private path', '<home>'); // folder names may contain spaces
  sub(/(?<![\w.-])\/(?:Users|home)\/[^/\s"'`<>]+/g, 'private path', '<home>');
  sub(/<home>([\\/][^\s"'`<>|*?]*)/g, 'private path', (_, rest) => {
    const parts = rest.split(/[\\/]+/).filter(Boolean);
    return parts.length > 2 ? '<home>/…/' + parts.slice(-2).join('/') : '<home>/' + parts.join('/');
  });
  sub(/\b[A-Za-z]:[\\/]+(?:[^\\/\s"'`<>|*?]+[\\/]+)+[^\\/\s"'`<>|*?]+/g, 'path', m => '…/' + m.split(/[\\/]+/).slice(-2).join('/'));
  sub(/(?<=^|[\s"'(=])\/(?:[\w.@+()~-]+\/)+[\w.@+()~-]+/g, 'path', m => '…/' + m.split('/').slice(-2).join('/'));
  sub(/\b(?:sk|gsk|nvapi|pplx|xai|hf|ghp|gho|ghu|ghs|ghr|glpat)[_-][A-Za-z0-9_-]{16,}/g, 'token', mark('token'));
  sub(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, 'token', mark('token'));
  sub(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, 'token', mark('token'));
  sub(/\bAIza[0-9A-Za-z_-]{30,}/g, 'token', mark('token'));
  sub(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, 'token', mark('token'));
  sub(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'token', m => m.split(/\s+/)[0] + ' ' + mark('token'));
  sub(/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|ACCOUNT_ID)[A-Z0-9_]*\s*[:=]\s*["']?)(?!\[redacted)[^\s"',;}\]]{3,}/g, 'secret', '$1' + mark('secret'));
  sub(/\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization)["']?\s*[:=]\s*["']?)(?!\[redacted)[^\s"',;}\]]{4,}/gi, 'secret', '$1' + mark('secret'));
  sub(/[A-Za-z0-9_-]{32,}/g, 'token', m => /\d/.test(m) && /[A-Za-z]/.test(m) && !SAFE_LONG_TOKEN.some(safe => safe.test(m)) ? mark('token') : m);
  sub(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'email', mark('email'));
  let user = '';
  try { user = os.userInfo().username; } catch { /* no user database */ }
  if (user.length >= 3 && !/^(user|admin|root|test|node|runner|ubuntu|runneradmin)$/i.test(user))
    sub(new RegExp('\\b' + escapeRegExp(user) + '\\b', 'gi'), 'username', '<user>');
  if (prose) out = out.replace(/(^|[^\w`/@.])@([A-Za-z0-9][A-Za-z0-9-]{0,38})\b/g, '$1`@$2`');
  return {text: out, redactions: counts};
}

function clip(text, maxChars, maxLines) {
  let lines = text.split('\n');
  let truncated = false;
  if (lines.length > maxLines) { lines = lines.slice(0, maxLines); truncated = true; }
  let out = lines.join('\n');
  if (out.length > maxChars) { out = out.slice(0, maxChars); truncated = true; }
  return {text: truncated ? out.replace(/\s+$/, '') + '\n[truncated]' : out, truncated};
}

const digest = value => createHash('sha256').update(value).digest('hex');
const fenceFor = text => '`'.repeat(Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length)) + 1);
const titleWords = title => [...new Set(title.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])].sort((a, b) => b.length - a.length || a.localeCompare(b));

export function environmentInfo(host) {
  return {minions: packageInfo().version ?? 'unknown', node: process.versions.node, platform: `${process.platform} ${process.arch}`,
    host: typeof host === 'string' && /^[\w .-]{1,40}$/.test(host) ? host : 'unspecified'};
}

// The exact issue text. Every free-text field is sanitized and bounded; the consent token is a digest of
// destination, title and body, so any change to the text changes the token.
export function buildIssue(fields, {workspace, home, repo = defaultRepo()} = {}) {
  const redactions = {}, truncated = [];
  const clean = (name, value, {prose, maxChars, maxLines = 40}) => {
    const result = sanitize(value, {workspace, home, prose});
    for (const [kind, count] of Object.entries(result.redactions)) redactions[kind] = (redactions[kind] ?? 0) + count;
    const bounded = clip(result.text.trim(), maxChars, maxLines);
    if (bounded.truncated) truncated.push(name);
    return bounded.text;
  };
  const title = clean('title', fields.title, {prose: true, maxChars: 200, maxLines: 1}).replace(/\s+/g, ' ').trim();
  if (title.length < 8 || title.length > 120) throw Error('The title must be 8 to 120 characters.');
  const summary = clean('summary', fields.summary, {prose: true, maxChars: 3000});
  if (summary.length < 15) throw Error('Describe what happened in at least a sentence (--summary).');
  const area = fields.area === undefined ? 'other' : fields.area;
  if (!Object.hasOwn(AREAS, area)) throw Error('--area must be one of: ' + Object.keys(AREAS).join(', '));
  const expected = fields.expected ? clean('expected', fields.expected, {prose: true, maxChars: 1500}) : '';
  const fix = fields.fix ? clean('fix', fields.fix, {prose: true, maxChars: 3000}) : '';
  const evidence = fields.evidence ? clean('evidence', fields.evidence, {prose: false, maxChars: 6000, maxLines: 80}) : '';
  const environment = environmentInfo(fields.host);
  const environmentText = `- Minions: ${environment.minions}\n- Node: ${environment.node}\n- Platform: ${environment.platform}\n- Host: ${environment.host}`;
  const topicKey = digest(area + '|' + titleWords(title).slice(0, 8).sort().join(' ')).slice(0, 12);
  const sections = [['Area', AREAS[area]], ['Summary', summary], ['Expected behavior', expected]];
  if (evidence) { const fence = fenceFor(evidence); sections.push(['Evidence (sanitized)', `${fence}text\n${evidence}\n${fence}`]); }
  sections.push(['Environment', environmentText], ['Proposed fix', fix], ['Report key', 'mfb-' + topicKey]);
  const body = sections.filter(([, text]) => text).map(([heading, text]) => `### ${heading}\n\n${text}`).join('\n\n') +
    '\n\n<sub>Prepared with `free-sidekick feedback`: review the report for private information before sharing.</sub>\n';
  return {repo, title, body, area, topicKey, reportKey: 'mfb-' + topicKey, consentToken: digest(JSON.stringify({repo, title, body})).slice(0, 16),
    redactions, truncated, fields: {summary, expected, evidence, fix, environment: environmentText}};
}

const issuesUrl = (repo, query) => `https://github.com/${repo}/issues?q=${encodeURIComponent(query)}`;
export const duplicateSearchUrl = issue => issuesUrl(issue.repo, `is:issue ${titleWords(issue.title).slice(0, 3).join(' ')}`);

// A link that opens GitHub's issue form with every field filled in. The user reviews, ticks the confirmation box
// and presses Submit. Very long text is left out of the link; the full text stays in the local preview file.
export function prefillUrl(issue) {
  const params = {template: TEMPLATE, title: issue.title, area: AREAS[issue.area], summary: issue.fields.summary,
    expected: issue.fields.expected, evidence: issue.fields.evidence, environment: issue.fields.environment,
    'proposed-fix': issue.fields.fix, 'report-key': issue.reportKey};
  const build = entries => `https://github.com/${issue.repo}/issues/new?` + entries.filter(([, value]) => value).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  const full = build(Object.entries(params));
  if (full.length <= 7500) return {url: full, complete: true};
  return {url: build([['template', TEMPLATE], ['title', issue.title], ['area', params.area], ['report-key', issue.reportKey]]), complete: false};
}

// ---------- Local state, duplicates and submission ----------
function defaultRun(command, args, {input} = {}) {
  const result = spawnSync(command, args, {encoding: 'utf8', input, timeout: 30000, windowsHide: true});
  return {status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error};
}
const tokenPattern = /^[0-9a-f]{16}$/;
const issueUrlPattern = repo => new RegExp('^https://github\\.com/' + escapeRegExp(repo) + '/issues/\\d+$', 'i');

export function createFeedback({home = os.homedir(), run = defaultRun, now = () => new Date(), repo = defaultRepo()} = {}) {
  const dir = path.join(home, '.free-sidekick', 'feedback');
  const pendingDir = path.join(dir, 'pending');
  const ledgerFile = path.join(dir, 'filed.json');
  const pendingFile = token => path.join(pendingDir, token + '.json');
  const writeAtomic = (file, text) => {
    mkdirSync(path.dirname(file), {recursive: true});
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, text, {mode: 0o600});
    renameSync(temp, file);
  };
  const readLedger = () => { try { const rows = JSON.parse(readFileSync(ledgerFile, 'utf8')); return Array.isArray(rows) ? rows : []; } catch { return []; } };
  const loadPending = token => {
    if (!tokenPattern.test(token ?? '')) throw Error('The consent token must be the 16-character value printed by feedback preview.');
    let saved;
    try { saved = JSON.parse(readFileSync(pendingFile(token), 'utf8')); } catch { saved = null; }
    if (!saved || digest(JSON.stringify({repo: saved.repo, title: saved.title, body: saved.body})).slice(0, 16) !== token)
      throw Error('No preview matches that consent token. Run feedback preview and show the user its exact text first.');
    return saved;
  };
  const record = (entry) => writeAtomic(ledgerFile, JSON.stringify([...readLedger(), {...entry, at: now().toISOString()}], null, 2) + '\n');
  const ghReady = () => {
    const version = run('gh', ['--version']);
    if (version.error || version.status !== 0) return 'gh is not installed';
    const auth = run('gh', ['auth', 'status', '--hostname', 'github.com']);
    return auth.status === 0 ? null : 'gh is not signed in to github.com';
  };
  const search = (target, query) => {
    const result = run('gh', ['issue', 'list', '--repo', target, '--state', 'all', '--search', query, '--json', 'number,title,url,state', '--limit', '10']);
    if (result.error || result.status !== 0) return null;
    try { const rows = JSON.parse(result.stdout || '[]'); return Array.isArray(rows) ? rows : null; } catch { return null; }
  };

  function preview(fields, {workspace = process.cwd()} = {}) {
    const issue = buildIssue(fields, {workspace, home, repo});
    mkdirSync(pendingDir, {recursive: true});
    writeAtomic(pendingFile(issue.consentToken), JSON.stringify({version: 1, repo: issue.repo, title: issue.title, body: issue.body,
      topicKey: issue.topicKey, reportKey: issue.reportKey, area: issue.area, createdAt: now().toISOString()}));
    for (const name of readdirSync(pendingDir)) {
      const file = path.join(pendingDir, name);
      try { if (Date.now() - statSync(file).mtimeMs > 14 * 86400000) rmSync(file, {force: true}); } catch { /* raced with another process */ }
    }
    return {...issue, searchUrl: duplicateSearchUrl(issue)};
  }

  function submit({token, via = 'auto', allowDuplicate = false}) {
    const saved = loadPending(token);
    const issue = {repo: saved.repo, title: saved.title, body: saved.body, topicKey: saved.topicKey, reportKey: saved.reportKey, area: saved.area};
    const ledger = readLedger();
    const done = ledger.find(row => row.token === token);
    if (done) return {status: 'already_filed', url: done.url};
    const sameTopic = ledger.filter(row => row.repo === saved.repo && row.topicKey === saved.topicKey);
    if (sameTopic.length && !allowDuplicate) return {status: 'duplicate', source: 'ledger', matches: sameTopic.map(row => ({url: row.url, title: row.title}))};
    const fallback = reason => {
      const link = prefillUrl({repo: saved.repo, title: saved.title, area: saved.area, reportKey: saved.reportKey, fields: fieldsFromBody(saved.body)});
      return {status: 'browser', reason, url: link.url, complete: link.complete, searchUrl: issuesUrl(saved.repo, `is:issue ${titleWords(saved.title).slice(0, 3).join(' ')}`),
        previewFile: link.complete ? undefined : pendingFile(token)};
    };
    if (via === 'url') return fallback('requested');
    const unavailable = ghReady();
    if (unavailable) return via === 'gh' ? {status: 'failed', error: unavailable + '.'} : fallback(unavailable);
    if (!allowDuplicate) {
      const byKey = search(saved.repo, `${saved.topicKey} in:body`);
      const byTitle = search(saved.repo, `${titleWords(saved.title).slice(0, 3).join(' ')} in:title`);
      if (byKey === null && byTitle === null) return fallback('GitHub search was not available, so duplicates could not be checked');
      const seen = new Map([...(byKey ?? []), ...(byTitle ?? [])].map(row => [row.url, row]));
      if (seen.size) return {status: 'duplicate', source: 'github', matches: [...seen.values()]};
    }
    const folder = mkdtempSync(path.join(os.tmpdir(), 'minions-feedback-body-'));
    try {
      const bodyFile = path.join(folder, 'body.md');
      writeFileSync(bodyFile, saved.body);
      const created = run('gh', ['issue', 'create', '--repo', saved.repo, '--title', saved.title, '--body-file', bodyFile]);
      const url = /https:\/\/github\.com\/\S+\/issues\/\d+/.exec(created.stdout ?? '')?.[0];
      if (created.error || created.status !== 0 || !url)
        return {status: 'failed', error: 'gh could not create the issue: ' + sanitize((created.stderr || created.error?.message || 'no URL returned').split('\n')[0], {home}).text};
      record({token, topicKey: saved.topicKey, repo: saved.repo, title: saved.title, url, via: 'gh'});
      return {status: 'created', url};
    } finally { rmSync(folder, {recursive: true, force: true}); }
  }

  // The host filed the previewed issue itself (for example through a GitHub connector): remember it so the same
  // problem is not filed twice.
  function recordFiled({token, url, via = 'host'}) {
    const saved = loadPending(token);
    if (!issueUrlPattern(saved.repo).test(url ?? '')) throw Error(`The URL must be an issue in ${saved.repo}, like https://github.com/${saved.repo}/issues/12.`);
    if (!readLedger().some(row => row.token === token)) record({token, topicKey: saved.topicKey, repo: saved.repo, title: saved.title, url, via});
    return {status: 'recorded', url};
  }

  return {preview, submit, record: recordFiled};
}

// The prefilled form needs the separate fields; they are read back from the saved body's own headings.
function fieldsFromBody(body) {
  const sections = {};
  for (const part of body.split(/^### /m).slice(1)) {
    const [heading, ...rest] = part.split('\n');
    sections[heading.trim()] = rest.join('\n').replace(/<sub>[\s\S]*$/, '').trim();
  }
  const evidence = (sections['Evidence (sanitized)'] ?? '').replace(/^`{3,}text\n/, '').replace(/\n`{3,}$/, '');
  return {summary: sections.Summary ?? '', expected: sections['Expected behavior'] ?? '', evidence, environment: sections.Environment ?? '', fix: sections['Proposed fix'] ?? ''};
}

// ---------- Command line ----------
const usage = `Usage:
  free-sidekick feedback preview --title T --summary S [--expected E] [--evidence TEXT | --evidence-file F] [--fix F]
                                 [--area ${Object.keys(AREAS).join('|')}] [--host claude|codex] [--input FILE.json] [--workspace DIR] [--json]
  free-sidekick feedback submit --consent TOKEN [--via auto|gh|url] [--allow-duplicate] [--json]
  free-sidekick feedback record --consent TOKEN --url ISSUE_URL [--json]`;

const readLimited = (file, limit, label) => {
  if (statSync(file).size > limit) throw Error(`${label} is larger than ${limit} bytes.`);
  const bytes = readFileSync(file);
  const bom = bytes.length >= 2 ? bytes.readUInt16BE(0) : 0;
  const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(bytes);
};

// Returns the process exit code: 0 success, 2 possible duplicate, 1 any other problem.
export async function runFeedback(options, {feedback, log = console.log, error = console.error} = {}) {
  const [command, ...extra] = options._;
  const json = options.json !== undefined && options.json !== 'false';
  const fail = message => { error('free-sidekick feedback: ' + message); return 1; };
  const repo = options.repo ?? process.env.MINIONS_FEEDBACK_REPO ?? defaultRepo();
  if (!validRepo(repo)) return fail('The destination must look like owner/repo.');
  if (!['preview', 'submit', 'record'].includes(command) || extra.length) return fail(usage);
  const service = feedback ?? createFeedback({repo});
  try {
    if (command === 'preview') {
      for (const name of ['input','evidence-file','workspace']) {
        if (options[name] !== undefined && (typeof options[name] !== 'string' || !options[name].trim()))
          return fail('--' + name + ' requires a path.');
      }
      let fields = {};
      if (options.input) fields = JSON.parse(readLimited(options.input, 131072, 'The input file'));
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return fail('The input file must hold a JSON object.');
      for (const name of ['title', 'summary', 'expected', 'fix', 'area', 'host', 'evidence'])
        if (typeof options[name] === 'string') fields[name] = options[name];
      if (typeof options['evidence-file'] === 'string') fields.evidence = readLimited(options['evidence-file'], 1048576, 'The evidence file');
      const workspace = typeof options.workspace === 'string' ? path.resolve(options.workspace) : process.cwd();
      const issue = service.preview(fields, {workspace});
      if (json) { log(JSON.stringify({repo: issue.repo, title: issue.title, body: issue.body, consentToken: issue.consentToken, reportKey: issue.reportKey,
        redactions: issue.redactions, truncated: issue.truncated, searchUrl: issue.searchUrl}, null, 2)); return 0; }
      const redacted = Object.entries(issue.redactions).map(([kind, count]) => `${kind} ${count}`).join(', ');
      log([`Minions feedback preview. Destination: ${issue.repo}. Nothing has been sent.`,
        'Show the user this exact text and ask whether to file this issue.', '', `Title: ${issue.title}`, '-'.repeat(60), issue.body.trimEnd(), '-'.repeat(60),
        `Redacted before preview: ${redacted || 'nothing found'}${issue.truncated.length ? `. Shortened: ${issue.truncated.join(', ')}` : ''}.`,
        `Consent token: ${issue.consentToken}`, `Check for duplicates: ${issue.searchUrl}`,
        `After the user agrees to this exact text: free-sidekick feedback submit --consent ${issue.consentToken}`].join('\n'));
      return 0;
    }
    if (typeof options.consent !== 'string') return fail('Pass --consent with the token from feedback preview.');
    if (command === 'record') {
      const result = service.record({token: options.consent, url: options.url});
      log(json ? JSON.stringify(result) : `Recorded ${result.url}; Minions will not file this problem again.`);
      return 0;
    }
    const result = service.submit({token: options.consent, via: typeof options.via === 'string' ? options.via : 'auto', allowDuplicate: options['allow-duplicate'] === true || options['allow-duplicate'] === 'true'});
    if (json) log(JSON.stringify(result));
    else if (result.status === 'created') log(`Filed: ${result.url}`);
    else if (result.status === 'already_filed') log(`Already filed: ${result.url}`);
    else if (result.status === 'duplicate') log([`Possible duplicate (${result.source}); nothing was filed. Show these to the user:`,
      ...result.matches.map(match => `- ${match.url ?? ''} ${match.title ?? ''}`.trimEnd()),
      'If it is the same problem, add to that issue instead. If the user says this is different, rerun with --allow-duplicate.'].join('\n'));
    else if (result.status === 'browser') log([`Not filed from here (${result.reason}). Give the user this link; they review the form, tick the confirmation box and press Submit:`,
      result.url, result.complete ? '' : `The text was too long for a link: only the title was prefilled. The full text is in ${result.previewFile} (the "body" field).`,
      `Check for duplicates first: ${result.searchUrl}`,
      `After they file it: free-sidekick feedback record --consent ${options.consent} --url <issue URL>`].filter(Boolean).join('\n'));
    else return fail(result.error ?? 'The issue was not filed.');
    return result.status === 'duplicate' ? 2 : result.status === 'failed' ? 1 : 0;
  } catch (problem) {
    return fail(sanitize(problem.message, {workspace: process.cwd()}).text);
  }
}
