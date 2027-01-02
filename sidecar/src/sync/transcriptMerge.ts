import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, parse, sep } from 'node:path';
import { isRecord } from '@droidex/protocol';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const MERGE_ATTEMPTS = 5;
const SAFE_SESSION_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/;

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** The folder under `.factory/sessions` where Droid keeps the sessions of `cwd`. */
export function encodeDroidSessionDir(cwd: string): string {
  const encoded = cwd.replace(/^([A-Za-z]):/, '$1').replace(/[\\/\s]/g, '-');
  return encoded.startsWith('-') ? encoded : `-${encoded}`;
}

/** What makes two transcript lines the same line, on whichever device each was written. */
export function transcriptLineKey(rawLine: string): string {
  const trimmed = rawLine.trim();
  try {
    const line: unknown = JSON.parse(trimmed);
    if (isRecord(line)) {
      if (line.type === 'session_start') return 'session_start';
      if (typeof line.id === 'string') return `id:${line.id}`;
      if (line.type === 'agent_turn_figures' && typeof line.turnId === 'string')
        return `figures:${line.turnId}`;
    }
  } catch {
    // A torn line is still told apart by its text.
  }
  return `sha256:${sha256(trimmed)}`;
}

/** `existing` in its order, then each incoming line it does not have yet. */
export function mergeJsonlLines(
  existing: readonly string[],
  incoming: readonly string[],
): string[] {
  const merged = existing.filter((line) => line.trim());
  const seen = new Set(merged.map(transcriptLineKey));
  for (const line of incoming) {
    if (!line.trim()) continue;
    const key = transcriptLineKey(line);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(line);
  }
  return merged;
}

/** Where a synced session's transcript belongs on this device. */
export function resolveSyncedTranscriptPath(input: {
  providerSessionId: string;
  sessionsRoot: string;
  fallbackSyncedDir: string;
  existingPath?: string;
  teammateFolder?: string;
  botHomeFolder?: string;
  sessionPurpose?: string;
  /** From the other device, so it may name a folder that is not here. */
  cwd?: string;
}): string {
  if (input.existingPath) return input.existingPath;
  if (!SAFE_SESSION_ID.test(input.providerSessionId))
    throw new Error('A synced session has an ID that cannot name a file.');
  const file = `${input.providerSessionId}.jsonl`;
  const folder =
    input.teammateFolder ??
    (input.sessionPurpose === 'bot' ? input.botHomeFolder : undefined) ??
    (input.cwd && isLocalFolder(input.cwd) ? input.cwd : undefined);
  return folder
    ? join(input.sessionsRoot, encodeDroidSessionDir(folder), file)
    : join(input.fallbackSyncedDir, file);
}

function isLocalFolder(path: string): boolean {
  // Windows resolves a Mac path such as /Users against the current drive.
  const native = isAbsolute(path) && (sep === '/' || parse(path).root.length > 1);
  return native && statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** Adds the missing lines to a transcript, and its settings file when that differs. */
export async function mergeTranscriptFile(
  filePath: string,
  incomingLines: readonly string[],
  settingsJson?: string,
): Promise<boolean> {
  let changed = false;
  for (let attempt = 1; ; attempt += 1) {
    const before = fileStamp(filePath);
    const existing = ((await readIfPresent(filePath)) ?? '')
      .split('\n')
      .filter((line) => line.trim());
    const merged = mergeJsonlLines(existing, incomingLines);
    if (merged.length === existing.length) break;
    let overtaken = false;
    try {
      await writeFileAtomically(filePath, `${merged.join('\n')}\n`, () => {
        // Droid appends to this file too, and replacing it would drop what it just wrote.
        overtaken = fileStamp(filePath) !== before;
        if (overtaken) throw new Error('The transcript changed while it was being merged.');
      });
      changed = true;
      break;
    } catch (error) {
      if (!overtaken || attempt === MERGE_ATTEMPTS) throw error;
    }
  }
  if (settingsJson !== undefined) {
    const settingsPath = filePath.replace(/\.jsonl$/, '.settings.json');
    if ((await readIfPresent(settingsPath)) !== settingsJson) {
      await writeFileAtomically(settingsPath, settingsJson);
      changed = true;
    }
  }
  return changed;
}

function fileStamp(path: string): string | undefined {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat && `${String(stat.size)}:${String(stat.mtimeMs)}`;
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined;
    throw error;
  }
}
