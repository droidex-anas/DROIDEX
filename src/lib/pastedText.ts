// A long paste is kept as a chip rather than flooding the draft. It still
// reaches the agent word for word, inside the prompt: the pasted blocks follow
// the typed words, so a slash command stays the first thing the harness reads.

const LONG_PASTE_CHARS = 10_000;
const LONG_PASTE_LINES = 100;

export function lineCount(text: string): number {
  return text.replace(/\n$/, '').split('\n').length;
}

export function lineCountLabel(text: string): string {
  const lines = lineCount(text);
  return lines === 1 ? '1 line' : `${lines.toLocaleString()} lines`;
}

export function isLongPaste(text: string): boolean {
  if (text.trim() === '') return false;
  return text.length >= LONG_PASTE_CHARS || lineCount(text) >= LONG_PASTE_LINES;
}

const TAG = 'pasted-content';
// Where withPastedTexts puts a block: set apart by blank lines, or first, where a
// lone skill's name can lead it. The same tags anywhere else were typed.
const PASTED_BLOCK = /(^(?:\/\S+ )?|\n\n)<(pasted-content(?:-\d+)?)>\n([\s\S]*?)\n<\/\2>/g;

// A paste that itself holds the closing tag, such as a copied prompt, gets a
// numbered tag, so its own words can never end the block early.
function pastedBlock(text: string): string {
  let tag = TAG;
  for (let n = 2; text.includes(`</${tag}>`); n += 1) tag = `${TAG}-${String(n)}`;
  return `<${tag}>\n${text}\n</${tag}>`;
}

/** The prompt as it is sent: the typed words, then each pasted text whole. */
export function withPastedTexts(prompt: string, pastedTexts: readonly string[]): string {
  return [prompt, ...pastedTexts.map(pastedBlock)].filter(Boolean).join('\n\n');
}

/** Inverse of withPastedTexts. */
export function splitPastedTexts(prompt: string): { text: string; pastedTexts: string[] } {
  if (!prompt.includes(`<${TAG}`)) return { text: prompt, pastedTexts: [] };
  const pastedTexts: string[] = [];
  const text = prompt.replace(
    PASTED_BLOCK,
    (block: string, lead: string, _tag: string, pasted: string, at: number) => {
      const after = prompt.slice(at + block.length);
      if (after.trim() !== '' && !after.startsWith('\n\n')) return block;
      pastedTexts.push(pasted);
      return lead.trimStart();
    },
  );
  return pastedTexts.length > 0
    ? { text: text.trim(), pastedTexts }
    : { text: prompt, pastedTexts };
}
