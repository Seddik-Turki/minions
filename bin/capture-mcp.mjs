#!/usr/bin/env node
// Claude Code PostToolUse hook for MCP tools, installed only by an explicit opt-in (free-sidekick hooks claude mcp).
// Saves a text-only MCP result of 16 KiB or more to <workspace>/minions-captures and shows Claude a short receipt with
// the head, the first error-marked line and the tail. --servers a,b limits it to those MCP servers. Fails open: any doubt
// or error prints nothing, so Claude keeps the original result. No network, no provider calls.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {captureMcpOutput, readHookEvent} from './capture-output.mjs';

export function serversFrom(argv) {
  const at = argv.indexOf('--servers');
  return at >= 0 && argv[at + 1] ? argv[at + 1].split(',').map(s => s.trim()).filter(Boolean) : [];
}

const entry = process.argv[1] && path.resolve(process.argv[1]);
if (entry && entry.toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  (async () => {
    const event = await readHookEvent();
    const updatedToolOutput = event && await captureMcpOutput(event, {servers: serversFrom(process.argv)}).catch(() => undefined);
    if (updatedToolOutput) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PostToolUse', updatedToolOutput}}));
  })().catch(() => {}).finally(() => { process.exitCode = 0; });
}
