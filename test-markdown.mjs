export function outsideCodeFences(markdown) {
  let fence='';
  return markdown.split(/\r?\n/).filter(line=>{
    const marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence) {
      if(marker && marker[1][0]===fence[0] && marker[1].length>=fence.length && !marker[2].trim()) fence='';
      return false;
    }
    if(marker && (marker[1][0]==='~' || !marker[2].includes('`'))) {
      fence=marker[1];
      return false;
    }
    return true;
  }).join('\n');
}
