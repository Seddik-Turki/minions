import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

// UTF-8 PO text. A field can continue across several physical lines.
function decodeLiteral(literal, line) {
  if (!/^"(?:[^"\\\x00-\x08\x0a-\x1f]|\\.)*"$/.test(literal)) throw Error('Invalid PO string at line '+line);
  // Preserve C escape semantics, including byte escapes in UTF-8 messages.
  const chunks = [];
  const escapes = {a:7,b:8,t:9,n:10,v:11,f:12,r:13,'"':34,"'":39,'?':63,'\\':92};
  for (const [part] of literal.slice(1,-1).matchAll(/[^\\]+|\\(?:[0-7]{1,3}|x[0-9a-fA-F]+|.)/g)) {
    if (!part.startsWith('\\')) { chunks.push(Buffer.from(part)); continue; }
    const code = part.slice(1);
    const byte = Object.hasOwn(escapes,code) ? escapes[code]
      : /^[0-7]+$/.test(code) ? parseInt(code,8) : /^x[\da-f]+$/i.test(code) ? parseInt(code.slice(1),16) : NaN;
    if (!Number.isInteger(byte) || byte > 255) throw Error('Unsupported PO escape at line '+line);
    chunks.push(Buffer.from([byte]));
  }
  return Buffer.concat(chunks);
}

export function poEntry(file, id, context) {
  const bytes = readFileSync(file);
  const utf8 = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  const lines = utf8.decode(bytes).replace(/^\uFEFF/,'').split(/\r\n|[\r\n]/);
  let fields = new Map(), comments = [], current = null, match;
  function finish() {
    if (fields.size) {
      const source = fields.get('msgid');
      if (!source || ![...fields.keys()].some(name=>name.startsWith('msgstr')))
        throw Error('Incomplete PO entry at line '+current.line);
      for (const field of fields.values()) {
        field.text = utf8.decode(Buffer.concat(field.parts));
        delete field.parts;
      }
      const entryContext = fields.get('msgctxt')?.text ?? null;
      if (source.text === id && (context === undefined || entryContext === context)) {
        if (match) throw Error('Ambiguous message ID. Use --context TEXT or --no-context to select a unique entry.');
        match = {comments, fields:Object.fromEntries(fields)};
      }
    }
    fields = new Map(); comments = []; current = null;
  }
  for (const [index,raw] of lines.entries()) {
    const line = index+1, text = raw.trimStart();
    if (!text) continue;
    if (text.startsWith('#')) {
      if (fields.size) finish();
      if (text.startsWith('#~')) { comments = []; continue; }
      comments.push({line,text});
      continue;
    }
    const field = /^(msgctxt|msgid_plural|msgid|msgstr(?:\[\d+\])?)[ \t]+(.*)$/.exec(text);
    if (field) {
      const [,name,literal] = field;
      if ((name === 'msgid' && fields.has('msgid')) || (name === 'msgctxt' && fields.size)) finish();
      if (fields.has(name)) throw Error('Duplicate PO field at line '+line);
      if (name !== 'msgctxt' && name !== 'msgid' && !fields.has('msgid'))
        throw Error('PO field precedes its message ID at line '+line);
      if ((name === 'msgid_plural' && fields.has('msgstr')) ||
          (name.startsWith('msgstr') && fields.has('msgid_plural') !== name.startsWith('msgstr[')))
        throw Error('Inconsistent singular and plural PO fields at line '+line);
      current = {line,endLine:line,parts:[decodeLiteral(literal.trimEnd(),line)]};
      fields.set(name,current);
    } else if (current && text.startsWith('"')) {
      current.parts.push(decodeLiteral(text.trimEnd(),line));
      current.endLine = line;
    } else throw Error('Unexpected PO syntax at line '+line);
  }
  finish();
  if (!match) throw Error('Requested message was not found in the active PO entries.');
  return {file,sha256:createHash('sha256').update(bytes).digest('hex'),...match};
}
