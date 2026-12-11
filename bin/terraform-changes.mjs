const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const kinds = new Map([
  ['["no-op"]', 'unchanged'], ['["create"]', 'create'], ['["update"]', 'update'],
  ['["delete"]', 'delete'], ['["read"]', 'read'], ['["forget"]', 'forget'],
  ['["delete","create"]', 'replace'], ['["create","delete"]', 'replace'],
  ['["create","forget"]', 'createAndForget']
]);

// Reasons can change between Terraform releases. Only emit known static codes.
const reasons = new Set([
  'replace_because_tainted', 'replace_because_cannot_update', 'replace_by_request',
  'delete_because_no_resource_config', 'delete_because_no_module',
  'delete_because_wrong_repetition', 'delete_because_count_index', 'delete_because_each_key',
  'delete_because_no_move_target', 'delete_because_no_matching_resource'
]);

export function terraformChanges(plan, includeAddresses) {
  if (!isObject(plan) || typeof plan.format_version !== 'string' || !/^1\.\d+$/.test(plan.format_version) ||
      !isObject(plan.configuration)) throw Error('Expected a Terraform saved plan in JSON format version 1.x.');
  for (const field of ['complete', 'errored', 'applyable'])
    if (field in plan && typeof plan[field] !== 'boolean') throw Error('Malformed plan status.');
  for (const field of ['resource_changes', 'deferred_changes'])
    if (field in plan && !Array.isArray(plan[field])) throw Error('Malformed plan change list.');

  const counts = {create:0, update:0, delete:0, replace:0, forget:0, createAndForget:0, read:0, unchanged:0, moved:0};
  const changes = [];
  for (const [index, row] of (plan.resource_changes ?? []).entries()) {
    const invalid = () => Error('Unsupported or malformed resource change at index ' + index + '.');
    if (!isObject(row) || typeof row.address !== 'string' || !row.address) throw invalid();
    if (row.mode === 'data') continue;
    if (row.mode !== 'managed' || !isObject(row.change)) throw invalid();
    const actions = row.change.actions;
    const kind = kinds.get(JSON.stringify(actions));
    if (!kind) throw invalid();
    const moved = Object.hasOwn(row, 'previous_address');
    if (moved && (typeof row.previous_address !== 'string' || !row.previous_address)) throw invalid();
    counts[kind]++;
    if (moved) counts.moved++;
    if (kind === 'unchanged' && !moved) continue;
    const item = {index, actions, moved};
    if (includeAddresses) {
      item.address = row.address;
      if (moved) item.previousAddress = row.previous_address;
    }
    if (reasons.has(row.action_reason)) item.reason = row.action_reason;
    changes.push(item);
  }
  return {complete:plan.complete ?? null, errored:plan.errored ?? null, applyable:plan.applyable ?? null,
    deferredChanges:plan.deferred_changes?.length ?? 0, counts, changes};
}
