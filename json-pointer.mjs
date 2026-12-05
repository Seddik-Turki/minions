// Resource and worker lookups use slash-prefixed JSON Pointers to fields.
export function validJsonPointer(pointer) {
  return typeof pointer==='string' && pointer.startsWith('/') && !/~(?![01])/.test(pointer);
}

export const ambiguousJsonField='Ambiguous JSON field: duplicate member name. Read the raw source lines.';

// JSON.parse validates syntax and preserves numeric spellings below, but discards earlier
// members with the same decoded name. Scan the original tokens before using its projection.
function checkProjection(source,path,{outline=false,fields,start,end}={}) {
  const frames=[];
  const tokens=/"(?:[^"\\]|\\.)*"|[{}\[\],:]/g;
  let member;
  for(const match of source.matchAll(tokens)) {
    const token=match[0];
    const frame=frames.at(-1);
    if(token==='{' || token==='[') {
      let depth=frame?.depth ?? 0;
      if(frame && depth>=0 && depth<path.length) {
        depth=String(frame.key)===path[depth] ? depth+1 : -1;
      } else if(frame && depth>=path.length) {
        if(outline) depth=-1;
        else if(fields && depth===path.length) {
          const selectedRow=depth===path.length && typeof frame.key==='number' &&
            frame.key>=start && frame.key<=end && token==='{';
          depth=selectedRow ? depth+1 : -1;
        } else if(fields) {
          const index=depth-path.length-1;
          depth=index<fields.length-1 && String(frame.key)===fields[index] ? depth+1 : -1;
        }
      }
      frames.push({depth,key:token==='[' ? 0 : null,seen:null});
    } else if(token==='}' || token===']') {
      frames.pop();
    } else if(token===',') {
      if(typeof frame.key==='number') frame.key++;
    } else if(token===':') {
      if(frame.depth<0) continue;
      const key=JSON.parse(member);
      frame.key=key;
      if(frame.depth<path.length && path[frame.depth]!==key) continue;
      if(fields && frame.depth>path.length && key!==fields[frame.depth-path.length-1]) continue;
      frame.seen??=new Set();
      if(frame.seen.has(key)) throw Error(ambiguousJsonField);
      frame.seen.add(key);
    } else {
      member=token;
    }
  }
}

function parseProjection(source,pointer) {
  // Preserve integer precision, exponent notation and negative zero through serialization.
  const value=JSON.parse(source,(_key,item,context)=>typeof item==='number' ? JSON.rawJSON(context.source) : item);
  const path=pointerKeys(pointer);
  return {path,value:lookup(value,path)};
}

function pointerKeys(pointer) {
  return pointer==='' ? [] : pointer.slice(1).split('/').map(token=>token.replace(/~1/g,'/').replace(/~0/g,'~'));
}

function lookup(value,path) {
  for(const key of path) {
    if(value===null || typeof value!=='object' || JSON.isRawJSON(value) || !Object.hasOwn(value,key)
      || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))) return undefined;
    value=value[key];
  }
  return value;
}

export function readJsonPointer(source,pointer,options) {
  const {path,value}=parseProjection(source,pointer);
  checkProjection(source,path,options);
  return value;
}

export function receiptOutline(value,rootBytes) {
  const root=rootBytes!==undefined;
  const shape=root ? {bytes:rootBytes} : {};
  if(Array.isArray(value)) {
    if(!root) shape.type='array';
    shape.length=value.length;
  } else if(value!==null && typeof value==='object' && !JSON.isRawJSON(value)) {
    if(!root) shape.type='object';
    shape.keys=Object.keys(value);
  } else {
    shape.type=JSON.isRawJSON(value) ? 'number' : value===null ? 'null' : typeof value;
  }
  return shape;
}

export function findJsonRecords(source,{pointer,field,fieldPointer,literal,start=0}) {
  if(pointer!=='' && !validJsonPointer(pointer)) throw Error('Expected a slash-prefixed JSON Pointer');
  if((field===undefined)===(fieldPointer===undefined)) throw Error('Supply exactly one of field or fieldPointer');
  if(fieldPointer!==undefined && !validJsonPointer(fieldPointer)) throw Error('Expected a slash-prefixed record field pointer');
  const fields=fieldPointer===undefined ? [field] : pointerKeys(fieldPointer);
  if(typeof fields[0]!=='string' || typeof literal!=='string') throw Error('Expected a field and JSON scalar literal');
  if(!Number.isSafeInteger(start) || start<0) throw Error('Invalid array start');
  const scalar=JSON.parse(literal);
  if(scalar!==null && typeof scalar==='object') throw Error('Expected a field and JSON scalar literal');
  const {path,value:rows}=parseProjection(source,pointer);
  if(!Array.isArray(rows)) {
    checkProjection(source,path,{outline:true});
    throw Error('Expected a JSON array');
  }
  const indices=[];
  let nextStart=null;
  for(let i=start;i<rows.length;i++) {
    const row=rows[i];
    if(!row || typeof row!=='object' || Array.isArray(row) || JSON.isRawJSON(row)) continue;
    const value=lookup(row,fields);
    const matches=JSON.isRawJSON(value) ? typeof scalar==='number' && value.rawJSON===literal.trim() : value===scalar;
    if(!matches) continue;
    if(indices.length===20) { nextStart=i; break; }
    indices.push(i);
  }
  // Validate the search path and every examined row, including the lookahead match.
  checkProjection(source,path,{fields,start,end:nextStart ?? rows.length-1});
  return {indices,nextStart};
}

// A null slot means the key is too long for a bounded preview. JSON keys themselves are strings.
export function jsonKeyPage(value,start) {
  if(!Number.isSafeInteger(start) || start<0) throw Error('Invalid object key start');
  if(value===null || typeof value!=='object' || Array.isArray(value) || JSON.isRawJSON(value)) {
    throw Error('Expected a JSON object');
  }
  const names=Object.keys(value);
  const keys=names.slice(start,start+20).map(key=>key.length<=128 && JSON.stringify(key).length<=128 ? key : null);
  const end=start+keys.length;
  return {type:'object',fields:names.length,keys,nextKeyStart:end<names.length ? end : null};
}

export function receiptKeyCounts(value) {
  if (!Array.isArray(value)) throw new TypeError('Key counts require an array of objects');
  const keys = Object.create(null);
  for (const row of value) {
    if (row === null || typeof row !== 'object' || Array.isArray(row) || JSON.isRawJSON(row))
      throw new TypeError('Key counts require an array of objects');
    for (const [key,item] of Object.entries(row)) {
      const counts = keys[key] ??= {present:0,nulls:0};
      counts.present++;
      if (item === null) counts.nulls++;
    }
  }
  return {rows:value.length,keys};
}
