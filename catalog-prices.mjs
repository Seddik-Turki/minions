export function parseCatalogJson(bytes) {
  // Reject underflowed nonzero decimals anywhere a catalog filter requires a numeric zero.
  return JSON.parse(bytes, (key, value, context) =>
    value === 0 && /[1-9]/.test(context.source.split(/[eE]/,1)[0]) ? NaN : value);
}

const plainObject=value=>value!==null && typeof value==='object' && !Array.isArray(value);

// A price set is free only with explicit numeric zero input and output, and every other charge it lists also a
// numeric zero. The base price set may add context-tiered prices, in the shape models.dev publishes
// (tiers:[{...zero prices, tier:{type:"context",size:<positive integer>}}]), or the legacy context_over_200k object.
// Anything malformed, unknown or nonzero, at any level, means not free.
function zeroPrices(prices,allowNested) {
  if(!plainObject(prices) || prices.input!==0 || prices.output!==0) return false;
  for(const [key,value] of Object.entries(prices)) {
    if(key==='context_over_200k') {
      if(!allowNested || !zeroPrices(value,false)) return false;
    }
    else if(key==='tiers') {
      if(!allowNested || !Array.isArray(value) || !value.every(zeroTier)) return false;
    } else if(key==='tier' || value!==0) return false;
  }
  return true;
}
function zeroTier(entry) {
  if(!plainObject(entry)) return false;
  const {tier,...prices}=entry;
  return plainObject(tier) && Object.keys(tier).every(key=>key==='type' || key==='size') &&
    tier.type==='context' && Number.isSafeInteger(tier.size) && tier.size>0 && zeroPrices(prices,false);
}
export const zeroCost=cost=>zeroPrices(cost,true);
