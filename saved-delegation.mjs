import {readFile} from 'node:fs/promises';
import {decodeText} from './decode-text.mjs';

export async function readSavedDelegation(path) {
  const saved=JSON.parse(decodeText(await readFile(path)));
  if(saved?.error) throw Error('The saved MCP response reports an error.');
  const result=saved?.jsonrpc==='2.0' ? saved.result : saved;
  if(result?.isError) throw Error('The saved MCP tool call failed.');
  let receipt=result;
  if(Array.isArray(result?.content)) {
    if(result.content.length!==1 || result.content[0]?.type!=='text')
      throw Error('Expected a single text block containing the delegation receipt.');
    receipt=JSON.parse(result.content[0].text);
  }
  return receipt;
}
