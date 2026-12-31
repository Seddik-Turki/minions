export function checkProposal(source, edit) {
  if (typeof source !== 'string' || edit === null || typeof edit !== 'object' || Array.isArray(edit)) return 'invalid';
  const { line, before, after } = edit;
  const block = Object.hasOwn(edit, 'endLine');
  const endLine = block ? edit.endLine : line;
  const limit = block ? 16384 : 4096;
  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(endLine) || endLine < line ||
      typeof before !== 'string' || typeof after !== 'string' ||
      before.length > limit || after.length > limit ||
      (block ? !before : after.includes('\n')) ||
      /[\r\0]/.test(before) || /[\r\0]/.test(after) || before === after ||
      endLine - line + 1 !== before.split('\n').length) return 'invalid';

  let lines;
  if (source === '') lines = [];
  else {
    lines = source.split(/\r\n|\r|\n/);
    if (source.endsWith('\n') || source.endsWith('\r')) lines.pop();
  }
  if (endLine > lines.length) return 'stale';
  return lines.slice(line - 1, endLine).join('\n') === before ? 'current' : 'stale';
}
