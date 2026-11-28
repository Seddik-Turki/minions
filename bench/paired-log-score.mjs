export function selectedTicket(answer = '') {
  const first = answer.trimStart().split(/\r?\n/, 1)[0].trim();
  const match = /^(`|\*\*|__|\*|_)?([a-f0-9]{8})\1$/.exec(first);
  return match?.[2] ?? null;
}
