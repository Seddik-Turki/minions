import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createTextReadStream} from '../decode-text.mjs';
import {basename,dirname,join} from 'node:path';
import {createInterface} from 'node:readline';

function workerReceipt(receipt,legacyCallId) {
  if(!receipt?.status) return null;
  const legacy=!receipt.delegationId && legacyCallId && Array.isArray(receipt.attempts);
  if(!receipt.delegationId && !legacy) return null;
  return {delegationId:receipt.delegationId??null,...(legacy?{legacyCallId}:{}),turn:receipt.turn??null,status:receipt.status,
    ...(receipt.proposedEdit?{proposedEdit:receipt.proposedEdit}:{}),
    served:receipt.served??null,attemptCount:receipt.attemptCount??receipt.attempts?.length??null,
    attempts:receipt.attempts?.map(a=>({model:a.model??null,provider:a.platform??null,
      reason:a.reason??a.error??null,inputTokens:a.inputTokens??null,outputTokens:a.outputTokens??null,
      usageComplete:a.usageComplete??null}))??null};
}

async function workerUsage(results,historyPath) {
  const turns=new Map();
  let unmatchedCalls=0;
  for(const {calls} of results) for(const call of calls) {
    if(!/^mcp__free-sidekick__(delegate|spawn|wait|wait_many|follow_up|cancel)$/.test(call.tool)) continue;
    if(!call.workerReceipts?.length) unmatchedCalls++;
    for(const receipt of call.workerReceipts??[]) {
      const key=JSON.stringify([receipt.delegationId,receipt.turn,receipt.legacyCallId]);
      const turn=turns.get(key)??{attempts:[],count:null,finished:false,hasDetails:false};
      // Polls expose the same append-only attempt list. A compact final receipt
      // may arrive before or after the parent requests its detailed version.
      if(receipt.attempts && receipt.attempts.length>=turn.attempts.length) turn.attempts=receipt.attempts;
      if(receipt.attempts && receipt.status!=='running') turn.hasDetails=true;
      if(receipt.attemptCount!==null) turn.count=Math.max(turn.count??0,receipt.attemptCount);
      if(!turn.finished || receipt.status!=='running') turn.status=receipt.status;
      if(receipt.status!=='running') turn.finished=true;
      if(receipt.status==='completed' && receipt.served) turn.served=receipt.served;
      turns.set(key,turn);
    }
  }
  if(historyPath) {
    const stream=createTextReadStream(historyPath);
    const matched=new Map();
    try {
      for await(const raw of createInterface({input:stream,crlfDelay:Infinity})) {
        if(!raw.trim()) continue;
        const row=JSON.parse(raw);
        if(row.kind || !row.delegationId || !row.model) continue;
        const key=JSON.stringify([row.delegationId,row.turn??1,null]);
        const turn=turns.get(key);
        if(!turn?.finished || turn.hasDetails) continue;
        const attempts=matched.get(key)??[];
        attempts.push({model:row.model,provider:row.platform,reason:row.reason,inputTokens:row.inputTokens??null,outputTokens:row.outputTokens??null,usageComplete:row.usageComplete});
        matched.set(key,attempts);
      }
    } finally {stream.destroy();}
    for(const [key,attempts] of matched) {
      const turn=turns.get(key);
      const last=attempts.at(-1);
      if(attempts.length===turn.count && turn.served &&
          ((turn.served.model && last.model!==turn.served.model) ||
           (turn.served.provider && last.provider!==turn.served.provider))) {
        turn.historyConflict=true;
        continue;
      }
      if(attempts.length===turn.count || (!turn.attempts.length && attempts.length<turn.count)) turn.attempts=attempts;
    }
  }
  const validCount = value => Number.isSafeInteger(value) && value >= 0;
  function addCount(total, value) {
    if (!validCount(value)) return total;
    if (total === null || !Number.isSafeInteger(total + value)) return null;
    return total + value;
  }
  let reportedInputTokens=0,reportedOutputTokens=0,turnsWithIncompleteUsage=0;
  for(const {attempts,count,finished,historyConflict} of turns.values()) {
    let incomplete=historyConflict || !finished || count!==attempts.length;
    for(const attempt of attempts) {
      if(attempt.reason==='cooldown' && attempt.inputTokens===null && attempt.outputTokens===null) continue;
      reportedInputTokens=addCount(reportedInputTokens,attempt.inputTokens);
      reportedOutputTokens=addCount(reportedOutputTokens,attempt.outputTokens);
      if(attempt.usageComplete!==true || !validCount(attempt.inputTokens) || !validCount(attempt.outputTokens)) incomplete=true;
    }
    if(incomplete) turnsWithIncompleteUsage++;
  }
  const outcomes=Object.create(null);
  for(const {status} of turns.values()) outcomes[status]=(outcomes[status]??0)+1;
  return {observedTurns:turns.size,outcomes,reportedInputTokens,reportedOutputTokens,turnsWithIncompleteUsage,unmatchedCalls};
}

function attachReceipts(call,content,id) {
  const parts=typeof content==='string'?[{text:content}]:content??[];
  for(const part of parts) {
    if(typeof part.text!=='string') continue;
    let payload;
    try {payload=JSON.parse(part.text);} catch {continue;}
    if(call.tool==='mcp__free-sidekick__review_answer') {
      const {delegationId,turn,model,taskKind,verdict}=payload??{};
      if(typeof delegationId==='string' && delegationId && Number.isSafeInteger(turn) && turn>0 &&
        typeof model==='string' && model && typeof taskKind==='string' && taskKind && ['accepted','incorrect'].includes(verdict)) {
        call.workerReview={delegationId,turn,model,taskKind,verdict};
      }
      continue;
    }
    const legacyId=call.tool==='mcp__free-sidekick__delegate'?id:null;
    const receipts=(Array.isArray(payload?.workers)?payload.workers:[payload]).map(r=>workerReceipt(r,legacyId)).filter(Boolean);
    if(receipts.length) (call.workerReceipts??=[]).push(...receipts);
  }
}

// Parent tool traffic for one Claude turn: UTF-8 bytes of JSON.stringify(tool_use.input) plus UTF-8 bytes of the
// text in each matching tool_result (string content or text blocks, errors included), paired by tool_use ID.
// Child (subagent) events are ignored. A replayed block with the same ID and the same bytes counts once. Only byte
// counts and digests are kept, never the payloads. Anything that prevents an exact pairing marks the turn
// incomplete: a missing or conflicting ID, a missing input or result, non-text result content, or an unmatched half.
const digest=text=>createHash('sha256').update(text).digest('base64');
const utf8Bytes=text=>Buffer.byteLength(text,'utf8');
function newTraffic() {return {uses:new Map(),results:new Map(),reasons:new Set()};}
function recordToolUse(traffic,block) {
  if(typeof block.id!=='string' || !block.id) {traffic.reasons.add('missing_call_id');return;}
  let bytes=null,hash=null;
  if(!block.input || typeof block.input!=='object' || Array.isArray(block.input)) traffic.reasons.add('missing_or_invalid_arguments');
  else {const text=JSON.stringify(block.input);bytes=utf8Bytes(text);hash=digest(text);}
  const seen=traffic.uses.get(block.id);
  if(!seen) traffic.uses.set(block.id,{bytes,hash,name:block.name});
  else if(seen.hash!==hash || seen.name!==block.name) traffic.reasons.add('conflicting_call');
  else return true; // replay of the same tool use
}
function recordToolResult(traffic,block) {
  if(typeof block.tool_use_id!=='string' || !block.tool_use_id) {traffic.reasons.add('missing_result_id');return;}
  const content=block.content;
  let text=null;
  if(typeof content==='string') text=content;
  else if(Array.isArray(content)) {
    text='';
    for(const part of content) {
      if(part?.type==='text' && typeof part.text==='string') text+=part.text;
      else traffic.reasons.add('non_text_result');
    }
  } else traffic.reasons.add('missing_result_content');
  const bytes=text===null?null:utf8Bytes(text);
  const hash=text===null?null:digest(JSON.stringify([Boolean(block.is_error),Array.isArray(content),content]));
  const seen=traffic.results.get(block.tool_use_id);
  if(!seen) traffic.results.set(block.tool_use_id,{bytes,hash});
  else if(seen.hash!==hash) traffic.reasons.add('conflicting_result');
}
function trafficReport(traffic,partial) {
  const reasons=new Set(traffic.reasons);
  if(partial) reasons.add('unfinished_turn');
  let argumentBytes=0,resultTextBytes=0,maxResultTextBytes=0;
  for(const [id,use] of traffic.uses) {
    if(!traffic.results.has(id)) reasons.add('call_without_result');
    if(use.bytes!==null) argumentBytes+=use.bytes;
  }
  for(const [id,result] of traffic.results) {
    if(!traffic.uses.has(id)) reasons.add('result_without_call');
    if(result.bytes!==null) {
      resultTextBytes+=result.bytes;
      maxResultTextBytes=Math.max(maxResultTextBytes,result.bytes);
    }
  }
  const complete=reasons.size===0;
  return {argumentBytes,resultTextBytes,maxResultTextBytes:complete?maxResultTextBytes:null,
    totalBytes:complete?argumentBytes+resultTextBytes:null,complete,
    ...(!complete && {incompleteReasons:[...reasons].sort()})};
}

// Codex item traffic for one turn: visible transcript fields only, not a claim about the model's exact context.
// command_execution: UTF-8 bytes of the command string as recorded plus aggregated_output.
// mcp_tool_call: compact JSON of arguments plus the text of MCP text blocks (error results included), or
// item.error.message when there is no result. Items pair by ID across item.started/item.completed; a completed
// item without a start counts on its own. Known text subtotals are kept even when the turn is incomplete.
const CODEX_IGNORED_ITEMS=new Set(['agent_message','reasoning']);
function newCodexTraffic() {return {items:new Map(),incomplete:false};}
function codexIdentity(item) {
  if(item.type==='command_execution') return typeof item.command==='string'?digest(JSON.stringify(['command',item.command])):null;
  if(typeof item.server!=='string' || typeof item.tool!=='string' || item.arguments===undefined) return null;
  return digest(JSON.stringify(['mcp',item.server??null,item.tool??null,item.arguments]));
}
function measureCodexItem(item) {
  let incomplete=false,argumentBytes=null,resultTextBytes=null;
  if(item.type==='command_execution') {
    if(typeof item.command==='string') argumentBytes=utf8Bytes(item.command); else incomplete=true;
    if(typeof item.aggregated_output==='string') resultTextBytes=utf8Bytes(item.aggregated_output); else incomplete=true;
  } else {
    if(item.arguments!==undefined) argumentBytes=utf8Bytes(JSON.stringify(item.arguments)); else incomplete=true;
    const result=item.result;
    if(result!==undefined && result!==null) {
      if(typeof result!=='object' || !Array.isArray(result.content)) incomplete=true;
      else {
        resultTextBytes=0;
        for(const part of result.content) {
          if(part?.type==='text' && typeof part.text==='string') resultTextBytes+=utf8Bytes(part.text);
          else incomplete=true; // images, resources and other non-text blocks are not counted
        }
      }
      const structured=result?.structured_content??result?.structuredContent;
      if(structured!==undefined && structured!==null) incomplete=true;
    } else if(typeof item.error?.message==='string') resultTextBytes=utf8Bytes(item.error.message);
    else incomplete=true;
  }
  return {argumentBytes,resultTextBytes,incomplete,hash:digest(JSON.stringify([item.type,item.command,item.aggregated_output,
    item.server,item.tool,item.arguments,item.result,item.error,item.status==='failed']))};
}
function recordCodexItem(traffic,eventType,item) {
  if(!item || typeof item!=='object') {traffic.incomplete=true;return;}
  if(CODEX_IGNORED_ITEMS.has(item.type)) return;
  if(!['command_execution','mcp_tool_call'].includes(item.type)) {traffic.incomplete=true;return;} // unmeasured item type
  if(typeof item.id!=='string' || !item.id) {traffic.incomplete=true;return;}
  const identity=codexIdentity(item);
  const entry=traffic.items.get(item.id)??{type:item.type,identity,measured:null,startedBytes:0};
  traffic.items.set(item.id,entry);
  // The same ID must keep its type and command or tool identity across start, completion and replays.
  if(entry.type!==item.type || entry.identity!==identity || identity===null) traffic.incomplete=true;
  if(eventType!=='item.completed') {
    if(entry.measured && entry.identity===identity && identity!==null) return true; // replayed start after completion
    const input=item.type==='command_execution'?item.command:JSON.stringify(item.arguments);
    if(typeof input==='string') entry.startedBytes=utf8Bytes(input);
    return;
  }
  const measured=measureCodexItem(item);
  if(!entry.measured) entry.measured=measured;
  else if(entry.measured.hash!==measured.hash) traffic.incomplete=true; // conflicting completion replay
  else return true; // identical completion already counted
}
function codexTrafficReport(traffic,incompleteTurn) {
  let incomplete=traffic.incomplete || incompleteTurn;
  let argumentBytes=0,resultTextBytes=0,maxResultTextBytes=0;
  for(const {measured,startedBytes} of traffic.items.values()) {
    if(!measured) {incomplete=true;argumentBytes+=startedBytes;continue;} // started without a completion
    if(measured.incomplete) incomplete=true;
    if(measured.argumentBytes!==null) argumentBytes+=measured.argumentBytes;
    if(measured.resultTextBytes!==null) {
      resultTextBytes+=measured.resultTextBytes;
      maxResultTextBytes=Math.max(maxResultTextBytes,measured.resultTextBytes);
    }
  }
  const complete=!incomplete;
  return {argumentBytes,resultTextBytes,maxResultTextBytes:complete?maxResultTextBytes:null,
    totalBytes:complete?argumentBytes+resultTextBytes:null,complete};
}

export async function summarize(file,allowPartial=false,historyPath) {
  const results=[];
  const pendingWorkers=new Map();
  let calls=[];
  let traffic=newTraffic();
  let codexTraffic=newCodexTraffic();
  let codex=false,turnOpen=false,lastMessage=null;
  let initialMessageSeen=false, initialUserTextSha256=null;
  let line=0;
  const stream=createTextReadStream(file);
  try {
    for await (const raw of createInterface({input:stream,crlfDelay:Infinity})) {
      line++;
      if(!raw.trim()) continue;
      const event=JSON.parse(raw);
      if (!initialMessageSeen && ['user','assistant','turn.started','result'].includes(event.type)) {
        initialMessageSeen=true;
        if (event.type==='user' && !event.parent_tool_use_id) {
          const content=event.message?.content;
          const text=typeof content==='string' ? content :
            Array.isArray(content) && content.length===1 && content[0]?.type==='text' ? content[0].text : null;
          if (typeof text==='string' && text.length) {
            initialUserTextSha256=createHash('sha256').update(text,'utf8').digest('hex');
          }
        }
      }
      if(event.type==='turn.started') {
        codex=true;
        turnOpen=true;
        lastMessage=null;
      }
      if(codex && ['item.started','item.completed'].includes(event.type)) {
        const item=event.item;
        const replayed=recordCodexItem(codexTraffic,event.type,item);
        if(replayed || !item) continue;
        if(item.type==='agent_message' && event.type==='item.completed') lastMessage=item.text;
        if(item.type==='mcp_tool_call') {
          const call=pendingWorkers.get(item.id)??{tool:`mcp__${item.server}__${item.tool}`};
          if(!pendingWorkers.has(item.id)) calls.push(call);
          if(event.type==='item.started') pendingWorkers.set(item.id,call);
          else {
            pendingWorkers.delete(item.id);
            if(item.error || item.status==='failed' || item.result?.isError) call.workerError=true;
            else if(item.server==='free-sidekick') attachReceipts(call,item.result?.content,item.id);
          }
        } else if(event.type==='item.completed' && ['command_execution','collab_tool_call','file_change','web_search'].includes(item.type)) {
          calls.push({tool:item.tool??item.type});
        }
      }
      if(codex && ['turn.completed','turn.failed'].includes(event.type)) {
        const usage=event.usage??{};
        results.push({status:event.type==='turn.completed'?'success':'failed',answer:event.type==='turn.completed'?lastMessage:null,
          durationMs:null,inputTokens:usage.input_tokens??null,outputTokens:usage.output_tokens??null,
          cacheReadTokens:usage.cached_input_tokens??null,cacheCreationTokens:usage.cache_write_input_tokens??null,
          reasoningOutputTokens:usage.reasoning_output_tokens??null,calls,
          codexItemTraffic:codexTrafficReport(codexTraffic,event.type!=='turn.completed')});
        calls=[];
        codexTraffic=newCodexTraffic();
        pendingWorkers.clear();
        turnOpen=false;
      }
      if(event.type==='assistant' && Array.isArray(event.message?.content)) {
        turnOpen=true;
        for(const block of event.message.content) {
          if(block?.type!=='tool_use') continue;
          if(!event.parent_tool_use_id && recordToolUse(traffic,block)) continue;
          const call={tool:block.name,insideChild:Boolean(event.parent_tool_use_id)};
          calls.push(call);
          if(/^mcp__free-sidekick__(delegate|spawn|wait|wait_many|follow_up|cancel|review_answer)$/.test(block.name)) pendingWorkers.set(block.id,call);
        }
      }
      if(event.type==='user' && Array.isArray(event.message?.content)) {
        for(const block of event.message.content) {
          if(block?.type==='tool_result' && !event.parent_tool_use_id) {
            turnOpen=true;
            recordToolResult(traffic,block);
          }
          if(block?.type!=='tool_result' || !pendingWorkers.has(block.tool_use_id)) continue;
          const call=pendingWorkers.get(block.tool_use_id);
          pendingWorkers.delete(block.tool_use_id);
          if(block.is_error) {call.workerError=true;continue;}
          attachReceipts(call,block.content,block.tool_use_id);
        }
      }
      if(event.type!=='result') continue;
      const usage=event.usage??{};
      results.push({status:event.subtype,answer:event.result??null,durationMs:event.duration_ms??null,
        inputTokens:usage.input_tokens??null,outputTokens:usage.output_tokens??null,
        cacheReadTokens:usage.cache_read_input_tokens??null,cacheCreationTokens:usage.cache_creation_input_tokens??null,calls,
        parentToolTraffic:trafficReport(traffic,false)});
      calls=[];
      traffic=newTraffic();
      turnOpen=false;
    }
    if(allowPartial && (calls.length || turnOpen)) {
      // Each host gets only its own traffic field; a partial turn is always incomplete.
      results.push({status:'incomplete',answer:null,durationMs:null,inputTokens:null,outputTokens:null,
        cacheReadTokens:null,cacheCreationTokens:null,calls,
        ...(codex?{codexItemTraffic:codexTrafficReport(codexTraffic,true)}:{parentToolTraffic:trafficReport(traffic,true)})});
    } else if(!results.length || calls.length || turnOpen) throw Error('Missing result event after the last recorded work');
    return {run:join(basename(dirname(file)),basename(file)),...(initialUserTextSha256 && {initialUserTextSha256}),results,workerUsage:await workerUsage(results,historyPath)};
  } catch(error) {
    throw Error(`${file} (line ${line}): ${error.message}`);
  } finally {
    stream.destroy();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args=process.argv.slice(2);
    const index=args.indexOf('--worker-history');
    let historyPath;
    if(index>=0) {
      historyPath=args[index+1];
      if(!historyPath || historyPath.startsWith('--')) throw Error('Supply the worker observations.ndjson path after --worker-history');
      args.splice(index,2);
    }
    const allowPartial=args.includes('--allow-partial');
    const files=args.filter(arg=>arg!=='--allow-partial');
    if(!files.length) throw Error('Pass Claude Code stream-json or Codex exec --json transcript paths');
    const reports=[];
    for(const file of files) reports.push(await summarize(file,allowPartial,historyPath));
    console.log(JSON.stringify(reports,null,2));
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
