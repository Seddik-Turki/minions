import {createReadStream} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {createInterface} from 'node:readline';

function workerReceipt(receipt) {
  if(!receipt?.delegationId || !receipt.status) return null;
  return {delegationId:receipt.delegationId,turn:receipt.turn??null,status:receipt.status,
    served:receipt.served??null,attemptCount:receipt.attemptCount??receipt.attempts?.length??null,
    attempts:receipt.attempts?.map(a=>({model:a.model??null,provider:a.platform??null,
      reason:a.reason??a.error??null,inputTokens:a.inputTokens??null,outputTokens:a.outputTokens??null,
      usageComplete:a.usageComplete??null}))??null};
}

async function summarize(file) {
  const results=[];
  const pendingWorkers=new Map();
  let calls=[];
  let line=0;
  const stream=createReadStream(file,{encoding:'utf8'});
  try {
    for await (const raw of createInterface({input:stream,crlfDelay:Infinity})) {
      line++;
      if(!raw.trim()) continue;
      const event=JSON.parse(raw);
      if(event.type==='assistant' && Array.isArray(event.message?.content)) {
        for(const block of event.message.content) {
          if(block.type!=='tool_use') continue;
          const call={tool:block.name,insideChild:Boolean(event.parent_tool_use_id)};
          calls.push(call);
          if(/^mcp__free-sidekick__(delegate|spawn|wait|wait_many|follow_up|cancel)$/.test(block.name)) pendingWorkers.set(block.id,call);
        }
      }
      if(event.type==='user' && Array.isArray(event.message?.content)) {
        for(const block of event.message.content) {
          if(block.type!=='tool_result' || !pendingWorkers.has(block.tool_use_id)) continue;
          const call=pendingWorkers.get(block.tool_use_id);
          pendingWorkers.delete(block.tool_use_id);
          if(block.is_error) {call.workerError=true;continue;}
          const parts=typeof block.content==='string'?[{text:block.content}]:block.content??[];
          for(const part of parts) {
            if(typeof part.text!=='string') continue;
            let payload;
            try {payload=JSON.parse(part.text);} catch {continue;}
            const receipts=(Array.isArray(payload?.workers)?payload.workers:[payload]).map(workerReceipt).filter(Boolean);
            if(receipts.length) (call.workerReceipts??=[]).push(...receipts);
          }
        }
      }
      if(event.type!=='result') continue;
      const usage=event.usage??{};
      results.push({status:event.subtype,answer:event.result??null,durationMs:event.duration_ms??null,
        inputTokens:usage.input_tokens??null,outputTokens:usage.output_tokens??null,
        cacheReadTokens:usage.cache_read_input_tokens??null,cacheCreationTokens:usage.cache_creation_input_tokens??null,calls});
      calls=[];
    }
    if(!results.length || calls.length) throw Error('Missing result event after the last recorded work');
    return {run:join(basename(dirname(file)),basename(file)),results};
  } catch(error) {
    throw Error(`${file} (line ${line}): ${error.message}`);
  } finally {
    stream.destroy();
  }
}

try {
  const files=process.argv.slice(2);
  if(!files.length) throw Error('Pass one or more Claude Code stream-json transcript paths');
  const reports=[];
  for(const file of files) reports.push(await summarize(file));
  console.log(JSON.stringify(reports,null,2));
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
