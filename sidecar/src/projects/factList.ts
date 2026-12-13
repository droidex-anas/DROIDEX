import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Fact {
  id: string;
  text: string;
}

/** The longest fact a list takes: one line with its command, path or name. */
export const FACT_CHARS = 300;

/**
 * A short list of one-line facts that agents leave for each other, kept in a
 * Markdown file so a person can read it, edit it and delete from it. Its size
 * is bounded because the whole list is handed to every thread that starts.
 */
export class FactList {
  constructor(
    readonly path: string,
    private readonly heading: string,
    private readonly maxChars: number,
  ) {}

  read(): Fact[] {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .map((line) => ({ id: factId(line), text: line.slice(2) }));
  }

  /* Read and written in one synchronous step, so two agents adding at the
     same moment cannot lose each other's line. */
  add(statement: string, source: string): Fact {
    // One line each: a fact with a line break in it could pose as a heading or
    // a second entry when the list is handed to the next agent.
    const fact = oneLine(statement).slice(0, FACT_CHARS);
    const facts = this.read();
    if (facts.some((known) => known.text.toLowerCase().startsWith(`${fact.toLowerCase()} (`)))
      throw new Error('That is already recorded.');
    const text = `${fact} (${oneLine(source)}, ${new Date().toISOString().slice(0, 10)})`;
    const used = facts.reduce((total, known) => total + known.text.length, 0);
    if (used + text.length > this.maxChars)
      throw new Error(
        `This list is full (${String(this.maxChars)} characters). Remove an entry that is wrong or worth less before adding one.`,
      );
    this.write([...facts.map((known) => known.text), text]);
    return { id: factId(`- ${text}`), text };
  }

  remove(id: string): Fact {
    const facts = this.read();
    const removed = facts.find((known) => known.id === id);
    if (!removed) throw new Error(`No entry has the id "${id}".`);
    this.write(facts.filter((known) => known.id !== id).map((known) => known.text));
    return removed;
  }

  clear(): void {
    rmSync(this.path, { force: true });
  }

  private write(facts: readonly string[]): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const lines = facts.map((text) => `- ${text}`).join('\n');
    writeFileSync(this.path, `# ${this.heading}\n\n${lines}\n`, { mode: 0o600 });
  }
}

/* Derived from the line, so an entry keeps its id while others come and go
   and a person can edit the file without maintaining ids. */
function factId(line: string): string {
  return createHash('sha1').update(line).digest('hex').slice(0, 6);
}

/** Strips the trailing `(source, YYYY-MM-DD)` metadata added by `FactList.add`. */
export function factStatement(factText: string): string {
  const trimmed = factText.trim();
  if (!trimmed.endsWith(')')) return trimmed;
  let depth = 0;
  let openIndex = -1;
  for (let i = trimmed.length - 1; i >= 0; i -= 1) {
    const ch = trimmed[i];
    if (ch === ')') depth += 1;
    else if (ch === '(') {
      depth -= 1;
      if (depth === 0) {
        openIndex = i;
        break;
      }
    }
  }
  if (openIndex <= 0 || !/\s/.test(trimmed[openIndex - 1] ?? '')) return trimmed;
  const inside = trimmed.slice(openIndex + 1, -1);
  if (!/,\s*\d{4}-\d{2}-\d{2}$/.test(inside)) return trimmed;
  return trimmed.slice(0, openIndex).trim();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
