import { readFile, stat } from 'node:fs/promises';
import type { SessionSummary } from '@droidex/protocol';
import { nativePositionAt, type NativePosition } from './nativePosition.js';
import { buildImportedProviderTranscript, locateNativeSessionFile } from './nativeSessionImport.js';

const POSITION_LINE = /^\{"type":"native_position",.*\}$/gm;
const PROMPT_LINE = /^\{"type":"message",.*"message":\{"role":"user","content":\[\{"type":"text"/;

function nativeSessionOf({ provider, appSessionId, resumeId }: SessionSummary) {
  if (provider !== 'claude' && provider !== 'codex') return undefined;
  const nativeSessionId = resumeId ?? (provider === 'claude' ? appSessionId : undefined);
  return nativeSessionId ? { provider, nativeSessionId } : undefined;
}

export async function sessionFileOf(summary: SessionSummary): Promise<string | undefined> {
  const native = nativeSessionOf(summary);
  return native && locateNativeSessionFile(native.provider, native.nativeSessionId);
}

function storedPosition(transcript: string, modifiedAt: number): NativePosition {
  const last = [...transcript.matchAll(POSITION_LINE)].at(-1);
  const position = last && (JSON.parse(last[0]) as NativePosition);
  const lastMessage = transcript
    .slice(last?.index)
    .split('\n')
    .findLast((line) => line.startsWith('{"type":"message"'));
  if (position && !lastMessage) return position;
  // The chat is older than positions, or was cut off in a turn. All it holds was
  // written by its last change, except that the session file can hold a prompt a
  // moment later than the chat does.
  const turnEndedAt = lastMessage && PROMPT_LINE.test(lastMessage) ? Date.now() : modifiedAt;
  return { type: 'native_position', bytes: 0, hash: '', ...position, turnEndedAt };
}

/** The turns a chat's session took outside DROIDEX, or undefined when the transcript is up to date. */
export async function readOutsideTurns(
  transcriptPath: string,
  summary: SessionSummary,
): Promise<{ lines: string[]; position: NativePosition; updatedAt: number } | undefined> {
  const native = nativeSessionOf(summary);
  const path = await sessionFileOf(summary);
  if (!native || !path) return undefined;
  const { mtimeMs } = await stat(transcriptPath);
  const stored = storedPosition(await readFile(transcriptPath, 'utf8'), mtimeMs);
  const isSameFile =
    stored.bytes === 0 || (await nativePositionAt(path, stored.bytes)).hash === stored.hash;
  // Nothing tells what is new in a rewritten file, so it only counts from here on.
  const after = isSameFile ? stored : { ...stored, bytes: 0, turnEndedAt: Date.now() };
  const read = await buildImportedProviderTranscript(native, undefined, after);
  const lines = read.lines.slice(1);
  if (!read.position || (lines.length === 0 && after.bytes > 0)) return undefined;
  return lines.length > 0
    ? { lines, position: read.position, updatedAt: Math.max(mtimeMs, read.updatedAt) }
    : { lines, position: { ...read.position, turnEndedAt: after.turnEndedAt }, updatedAt: mtimeMs };
}
