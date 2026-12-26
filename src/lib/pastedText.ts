// A long paste is kept as a chip rather than flooding the draft, and a quote is
// a part of the chat the prompt is about. Both reach the agent word for word,
// inside the prompt: their blocks follow the typed words, so a slash command
// stays the first thing the harness reads.

import { formatFileSize } from './fileSize';

/** Text a prompt carries beside its typed words. */
export interface PastedText {
  text: string;
  /** Taken from the chat to reply to, rather than pasted in. */
  quoted?: boolean;
  /** What the user answers to this quote in particular. */
  reply?: string;
}

const LONG_PASTE_CHARS = 10_000;
const LONG_PASTE_LINES = 100;

export function lineCount(text: string): number {
  return text.replace(/\n$/, '').split('\n').length;
}

/** How large a paste is, as the bytes it is saved as. */
export function pastedTextSize(text: string): string {
  return formatFileSize(new TextEncoder().encode(text).length);
}

export function lineCountLabel(text: string): string {
  const lines = lineCount(text);
  return lines === 1 ? '1 line' : `${lines.toLocaleString()} lines`;
}

export function isLongPaste(text: string): boolean {
  if (text.trim() === '') return false;
  return text.length >= LONG_PASTE_CHARS || lineCount(text) >= LONG_PASTE_LINES;
}

const PASTED_TAG = 'pasted-content';
const QUOTED_TAG = 'quoted-text';
const REPLY_TAG = 'reply-to-quote';
// Where withPastedTexts puts a block: set apart by blank lines, or first, where a
// lone skill's name can lead it. The same tags anywhere else were typed.
const PASTED_BLOCK =
  /(^(?:\/\S+ )?|\n\n)<((?:pasted-content|quoted-text|reply-to-quote)(?:-\d+)?)>\n([\s\S]*?)\n<\/\2>/g;

// A paste that itself holds the closing tag, such as a copied prompt, gets a
// numbered tag, so its own words can never end the block early.
function block(name: string, text: string): string {
  let tag = name;
  for (let n = 2; text.includes(`</${tag}>`); n += 1) tag = `${name}-${String(n)}`;
  return `<${tag}>\n${text}\n</${tag}>`;
}

function pastedBlock({ text, quoted, reply }: PastedText): string {
  const carried = block(quoted ? QUOTED_TAG : PASTED_TAG, text);
  return reply ? `${carried}\n\n${block(REPLY_TAG, reply)}` : carried;
}

/** The prompt as it is sent: the typed words, then each pasted or quoted text whole, its reply after it. */
export function withPastedTexts(prompt: string, pastedTexts: readonly PastedText[]): string {
  return [prompt, ...pastedTexts.map(pastedBlock)].filter(Boolean).join('\n\n');
}

/** Inverse of withPastedTexts. */
export function splitPastedTexts(prompt: string): { text: string; pastedTexts: PastedText[] } {
  const pastedTexts: PastedText[] = [];
  const text = prompt.replace(
    PASTED_BLOCK,
    (whole: string, lead: string, tag: string, pasted: string, at: number) => {
      const after = prompt.slice(at + whole.length);
      if (after.trim() !== '' && !after.startsWith('\n\n')) return whole;
      if (tag.startsWith(REPLY_TAG)) {
        const quote = pastedTexts.at(-1);
        if (!quote?.quoted) return whole;
        quote.reply = pasted;
        return '';
      }
      pastedTexts.push(
        tag.startsWith(QUOTED_TAG) ? { text: pasted, quoted: true } : { text: pasted },
      );
      return lead.trimStart();
    },
  );
  return pastedTexts.length > 0
    ? { text: text.trim(), pastedTexts }
    : { text: prompt, pastedTexts };
}
