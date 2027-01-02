// What a conversation gives an agent that was not in it: the first request and
// the newest messages that fit, each of them whole.
import type { TranscriptEvent } from '@droidex/protocol';
import { writePaths } from './library/libraryCapture.js';
import { eventMarkdown } from './sessionMarkdown.js';

// A copied transcript is context, not the whole prompt budget.
const MAX_CHARS = 60_000;
const MAX_FILES_CHARS = 6_000;
const SEPARATOR = '\n\n';

interface BranchDetails {
  changedFiles?: readonly string[];
  /** The chat whose earlier messages the receiver can read with session_history. */
  historyOf?: string;
}

export function branchConversation(
  events: Iterable<TranscriptEvent>,
  { changedFiles = [], historyOf }: BranchDetails = {},
): string {
  const blocks: string[] = [];
  let firstRequest = -1;
  for (const event of events) {
    const block = eventMarkdown(event);
    if (block === null) continue;
    if (firstRequest < 0 && event.author === 'user') firstRequest = blocks.length;
    blocks.push(block);
  }
  const files = changedFilesBlock(changedFiles);
  const leftOut = historyOf
    ? `[Earlier messages are left out. session_history reads them, newest first, with sessionId "${historyOf}".]`
    : '[Earlier messages are left out.]';
  const space = MAX_CHARS - files.length - leftOut.length - 2 * SEPARATOR.length;
  const request =
    firstRequest < 0
      ? []
      : newestWhole(blocks.slice(firstRequest, firstRequest + 1), space, SEPARATOR);
  const newest = newestWhole(
    blocks.slice(firstRequest + 1),
    space - request.join('').length,
    SEPARATOR,
  );
  const isWhole = request.length + newest.length === blocks.length;
  return [...request, isWhole ? '' : leftOut, ...newest, files].filter(Boolean).join(SEPARATOR);
}

/** The files a conversation's own edits wrote, the last one written last. */
export class ChangedFiles {
  readonly paths = new Set<string>();
  private readonly pending = new Map<string, string[]>();

  observe({ kind, toolUseId, toolName = '', toolArgs, isError, interrupted }: TranscriptEvent) {
    if (!toolUseId) return;
    if (kind === 'tool_call') this.pending.set(toolUseId, writePaths(toolName, toolArgs));
    if (kind !== 'tool_result') return;
    const written = this.pending.get(toolUseId) ?? [];
    this.pending.delete(toolUseId);
    if (isError || interrupted) return;
    for (const path of written) {
      this.paths.delete(path);
      this.paths.add(path);
    }
  }
}

function changedFilesBlock(paths: readonly string[]): string {
  const lines = newestWhole(
    paths.map((path) => `- ${path}`),
    MAX_FILES_CHARS,
    '\n',
  );
  if (!lines.length) return '';
  const title = lines.length < paths.length ? 'Files changed last:' : 'Files changed:';
  return [title, ...lines].join('\n');
}

/** As many of the last items as fit, none of them cut. */
function newestWhole(items: string[], space: number, separator: string): string[] {
  let start = items.length;
  let left = space;
  while (start > 0 && items[start - 1].length + separator.length <= left) {
    start -= 1;
    left -= items[start].length + separator.length;
  }
  return items.slice(start);
}
