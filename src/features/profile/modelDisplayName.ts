// Canonical ledger model ids read as slugs ("claude-opus-5-5", "gpt-6.2-sol");
// the breakdown rows name them the way the providers do ("Claude Opus 5.5",
// "GPT-6.2 Sol"). Adjacent number groups join with a dot; unknown shapes pass
// through unchanged rather than guessing.
const SHOUTY = new Set(['gpt']);

export function modelDisplayName(id: string): string {
  const parts = id.split('-');
  if (parts.some((part) => part === '')) return id;
  const merged: string[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (last !== undefined && /^\d+(\.\d+)?$/.test(last) && /^\d+$/.test(part)) {
      merged[merged.length - 1] = `${last}.${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged
    .map((part) => {
      if (/^\d/.test(part)) return part;
      if (SHOUTY.has(part)) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ')
    .replace(/^(GPT) (\d)/, '$1-$2');
}
