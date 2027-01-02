#!/usr/bin/env node
// PostToolUse hook shipped with the Claude Code plugin (hooks/hooks.json). Claude Code exports the plugin's
// options to this process as CLAUDE_PLUGIN_OPTION_<KEY>.
//
// Reminders run unless the option is false. Capture writes unredacted command output into the project, so it runs
// only when the option is exactly "true"; a missing or unrecognized value leaves it off.
import {runHook} from './capture-output.mjs';

const option = key => process.env['CLAUDE_PLUGIN_OPTION_' + key]?.trim().toLowerCase();
const capture = option('CAPTURE_OUTPUT') === 'true';
const remind = option('REMINDERS') !== 'false';
if (capture || remind) await runHook({capture, remind}).catch(() => {});
process.exitCode = 0;
