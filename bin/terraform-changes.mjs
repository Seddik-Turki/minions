const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const kinds = new Map([
  ['["no-op"]', 'unchanged'], ['["create"]', 'create'], ['["update"]', 'update'],
  ['["delete"]', 'delete'], ['["read"]', 'read'], ['["forget"]', 'forget'],
  ['["delete","create"]', 'replace'], ['["create","delete"]', 'replace'],
  ['["create","forget"]', 'createAndForget'], ['["forget","create"]', 'createAndForget']
]);

// Reasons can change between Terraform releases. Only emit known static codes.
const reasons = new Set([
  'replace_because_tainted', 'replace_because_cannot_update', 'replace_by_request',
  'delete_because_no_resource_config', 'delete_because_no_module',
  'delete_because_wrong_repetition', 'delete_because_count_index', 'delete_because_each_key',
  'delete_because_no_move_target', 'delete_because_no_matching_resource'
]);

function validResourceChange(row) {
  return isObject(row) && typeof row.address === 'string' && row.address.length > 0 &&
    typeof row.mode === 'string' && isObject(row.change) && Array.isArray(row.change.actions) &&
    row.change.actions.length > 0 && row.change.actions.every(a => typeof a === 'string' && a.length > 0);
}

export function terraformChanges(plan, {addresses=false, replacePaths=false}={}) {
  if (!isObject(plan) || typeof plan.format_version !== 'string' || !/^1\.\d+$/.test(plan.format_version) ||
      !isObject(plan.configuration)) throw Error('Expected a Terraform saved plan in JSON format version 1.x.');
  for (const field of ['complete', 'errored', 'applyable'])
    if (field in plan && typeof plan[field] !== 'boolean') throw Error('Malformed plan status.');
  for (const field of ['resource_changes', 'deferred_changes', 'resource_drift', 'action_invocations', 'deferred_action_invocations'])
    if (field in plan && !Array.isArray(plan[field])) throw Error('Malformed plan change list.');

  for (const [index, deferred] of (plan.deferred_changes ?? []).entries()) {
    if (!validResourceChange(deferred?.resource_change)) throw Error('Malformed deferred change at index ' + index + '.');
  }
  for (const [index, drift] of (plan.resource_drift ?? []).entries()) {
    if (!validResourceChange(drift)) throw Error('Malformed resource drift at index ' + index + '.');
  }
  for (const field of ['action_invocations', 'deferred_action_invocations']) {
    if (plan[field]?.some(row => !isObject(row))) throw Error('Malformed action invocation list.');
  }
  const counts = {create:0, update:0, delete:0, replace:0, forget:0, createAndForget:0, read:0, unchanged:0, moved:0, imported:0, unclassified:0};
  const changes = [];
  for (const [index, row] of (plan.resource_changes ?? []).entries()) {
    const invalid = () => Error('Unsupported or malformed resource change at index ' + index + '.');
    if (!validResourceChange(row)) throw invalid();
    if (row.mode === 'data') continue;
    if (row.mode !== 'managed') throw invalid();
    const actions = row.change.actions;
    const kind = kinds.get(JSON.stringify(actions)) ?? 'unclassified';
    const imported = row.change.importing != null;
    if (imported && !isObject(row.change.importing)) throw invalid();
    const moved = Object.hasOwn(row, 'previous_address');
    if (moved && (typeof row.previous_address !== 'string' || !row.previous_address)) throw invalid();
    counts[kind]++;
    if (moved) counts.moved++;
    if (imported) counts.imported++;
    if (kind === 'unchanged' && !moved && !imported) continue;
    const item = {index, actions:kind === 'unclassified' ? null : actions, moved};
    if (kind === 'unclassified') item.unclassified = true;
    if (imported) item.imported = true;
    if (addresses) {
      item.address = row.address;
      if (moved) item.previousAddress = row.previous_address;
    }
    if (replacePaths && (kind === 'replace' || kind === 'createAndForget') && Object.hasOwn(row.change, 'replace_paths')) {
      const paths = row.change.replace_paths;
      if (!Array.isArray(paths) || !paths.every(path => Array.isArray(path) &&
          path.every(step => typeof step === 'string' || Number.isSafeInteger(step)))) throw invalid();
      item.replacePaths = paths;
    }
    if (reasons.has(row.action_reason)) item.reason = row.action_reason;
    changes.push(item);
  }
  return {complete:plan.complete ?? null, errored:plan.errored ?? null, applyable:plan.applyable ?? null,
    deferredChanges:plan.deferred_changes?.length ?? 0, driftEntries:plan.resource_drift?.length ?? 0,
    actionInvocations:plan.action_invocations?.length ?? 0, deferredActionInvocations:plan.deferred_action_invocations?.length ?? 0,
    counts, changes};
}
