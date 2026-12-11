import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export function localeEntries(file, keys) {
  const bytes = readFileSync(file);
  const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  let catalog;
  try { catalog = JSON.parse(text); }
  catch { throw Error('Expected a UTF-8 JSON catalog.'); }
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog))
    throw Error('Expected a top-level object in the locale catalog.');

  // JSON.parse validates the document. This pass tracks physical source positions,
  // skipping over complete string tokens so punctuation inside messages is literal.
  const wanted = new Set(keys);
  const entries = new Map();
  let depth = 0, line = 1, expectingKey = false, selected = null;
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|\r\n|[\r\n]|[{}\[\],:]|[^"\s{}\[\],:]+/g;
  for (const [token] of text.matchAll(tokens)) {
    if (token === '\n' || token === '\r' || token === '\r\n') { line++; continue; }
    if (depth === 1 && expectingKey && token.startsWith('"')) {
      const key = JSON.parse(token);
      expectingKey = false;
      if (wanted.has(key)) {
        if (entries.has(key)) throw Error('A requested key occurs twice in the catalog.');
        selected = {key, keyLine:line};
        entries.set(key, selected);
      }
      continue;
    }
    if (depth === 1 && (token === ',' || token === '}')) {
      selected = null;
      expectingKey = token === ',';
    }
    if (selected && token !== ':') {
      if (selected.valueLine === undefined && token === '[') selected.formLines = [];
      if (selected.formLines && depth === 2 && token.startsWith('"')) selected.formLines.push(line);
      selected.valueLine ??= line;
      selected.endLine = line;
    }
    if (token === '{' || token === '[') {
      if (depth === 0) expectingKey = true;
      depth++;
    } else if (token === '}' || token === ']') depth--;
  }
  return {file, sha256:createHash('sha256').update(bytes).digest('hex'), entries:keys.map(key => {
    if (!entries.has(key)) return {key, missing:true};
    const value = catalog[key];
    if (typeof value !== 'string' && !(Array.isArray(value) && value.every(item=>typeof item==='string')))
      throw Error('A requested value must be a string or an array of translated forms.');
    return {...entries.get(key), value};
  })};
}
