// Resource and worker lookups use slash-prefixed JSON Pointers to fields.
export function validJsonPointer(pointer) {
  return typeof pointer==='string' && pointer.startsWith('/') && !/~(?![01])/.test(pointer);
}

export function readJsonPointer(source,pointer) {
  // Preserve integer precision, exponent notation and negative zero through serialization.
  let value=JSON.parse(source,(_key,item,context)=>typeof item==='number' ? JSON.rawJSON(context.source) : item);
  for(const token of pointer.slice(1).split('/')) {
    const key=token.replace(/~1/g,'/').replace(/~0/g,'~');
    if(value===null || typeof value!=='object' || JSON.isRawJSON(value) || !Object.hasOwn(value,key)
      || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))) return undefined;
    value=value[key];
  }
  return value;
}
