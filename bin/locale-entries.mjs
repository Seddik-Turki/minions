import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export function localeEntries(file, keys, modulePointer) {
  let path = [];
  if (modulePointer !== undefined && modulePointer !== '') {
    if (!modulePointer.startsWith('/') || /~(?![01])/.test(modulePointer))
      throw Error('Expected an object pointer beginning with / and using ~0 or ~1 for escapes.');
    path = modulePointer.slice(1).split('/').map(part=>part.replace(/~1/g,'/').replace(/~0/g,'~'));
  }
  const bytes = readFileSync(file);
  let text = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  let catalog;
  try { catalog = JSON.parse(text); }
  catch { throw Error('Expected a UTF-8 JSON catalog.'); }
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog))
    throw Error('Expected a top-level object in the locale catalog.');


  let firstLine = 1;
  for (const name of path) {
    const member = locateMembers(text, [name], firstLine).get(name);
    if (!member) throw Error('Requested module was not found in the locale catalog.');
    catalog = catalog[name];
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog))
      throw Error('Each module pointer segment must select an object.');
    text = text.slice(member.start, member.stop);
    firstLine = member.valueLine;
  }
  const entries = locateMembers(text, keys, firstLine);
  return {file, ...(modulePointer === undefined ? {} : {modulePointer}), sha256:createHash('sha256').update(bytes).digest('hex'), entries:keys.map(key => {
    if (!entries.has(key)) return {key, missing:true};
    const value = catalog[key];
    if (typeof value !== 'string' && !(Array.isArray(value) && value.every(item=>typeof item==='string')))
      throw Error('A requested value must be a string or an array of translated forms.');
    const {start, stop, ...source} = entries.get(key);
    return {...source, value};
  })};
}

function locateMembers(text, keys, firstLine) {
  // JSON.parse validates the document. This pass tracks physical source positions,
  // skipping over complete string tokens so punctuation inside messages is literal.
  const wanted = new Set(keys);
  const entries = new Map();
  let depth = 0, line = firstLine, expectingKey = false, selected = null;
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|\r\n|[\r\n]|[{}\[\],:]|[^"\s{}\[\],:]+/g;
  for (const match of text.matchAll(tokens)) {
    const token = match[0];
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
      selected.start ??= match.index;
      selected.stop = match.index + token.length;
      selected.valueLine ??= line;
      selected.endLine = line;
    }
    if (token === '{' || token === '[') {
      if (depth === 0) expectingKey = true;
      depth++;
    } else if (token === '}' || token === ']') depth--;
  }
  return entries;
}
