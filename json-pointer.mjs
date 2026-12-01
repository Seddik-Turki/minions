// Resource and worker lookups use slash-prefixed JSON Pointers to fields.
export function validJsonPointer(pointer) {
  return typeof pointer==='string' && pointer.startsWith('/') && !/~(?![01])/.test(pointer);
}

export function readJsonPointer(source,pointer) {
  // Preserve integer precision, exponent notation and negative zero through serialization.
  let value=JSON.parse(source,(_key,item,context)=>typeof item==='number' ? JSON.rawJSON(context.source) : item);
  if(pointer==='') return value;
  for(const token of pointer.slice(1).split('/')) {
    const key=token.replace(/~1/g,'/').replace(/~0/g,'~');
    if(value===null || typeof value!=='object' || JSON.isRawJSON(value) || !Object.hasOwn(value,key)
      || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))) return undefined;
    value=value[key];
  }
  return value;
}

export function findJsonRecords(source,{pointer,field,literal,start=0}) {
  if(pointer!=='' && !validJsonPointer(pointer)) throw Error('Expected a slash-prefixed JSON Pointer');
  if(typeof field!=='string' || typeof literal!=='string') throw Error('Expected a field and JSON scalar literal');
  if(!Number.isSafeInteger(start) || start<0) throw Error('Invalid array start');
  const scalar=JSON.parse(literal);
  if(scalar!==null && typeof scalar==='object') throw Error('Expected a field and JSON scalar literal');
  const rows=readJsonPointer(source,pointer);
  if(!Array.isArray(rows)) throw Error('Expected a JSON array');
  const indices=[];
  let nextStart=null;
  for(let i=start;i<rows.length;i++) {
    const row=rows[i];
    if(!row || typeof row!=='object' || Array.isArray(row) || JSON.isRawJSON(row) || !Object.hasOwn(row,field)) continue;
    const value=row[field];
    const matches=JSON.isRawJSON(value) ? typeof scalar==='number' && value.rawJSON===literal.trim() : value===scalar;
    if(!matches) continue;
    if(indices.length===20) { nextStart=i; break; }
    indices.push(i);
  }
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
