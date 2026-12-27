import { readFile, stat } from 'node:fs/promises';
import type { SessionSummary } from '@droidex/protocol';
import { nativePositionAt, type NativePosition } from './nativePosition.js';
import { buildImportedProviderTranscript, locateNativeSessionFile } from './nativeSessionImport.js';

const POSITION_LINE = /^\{"type":"native_position",.*\}$/gm;
const NOTHING_COVERED: NativePosition = { type: 'native_position', bytes: 0, hash: '' };
const PROMPT_TEXT =
  /"message":\{"role":"user","content":\[\{"type":"text","text":("[^"\\]*(?:\\.[^"\\]*)*")/;

function nativeSessionOf({ provider, appSessionId, resumeId }: SessionSummary) {
  if (provider !== 'claude' && provider !== 'codex') return undefined;
  const nativeSessionId = resumeId ?? (provider === 'claude' ? appSessionId : undefined);
  return nativeSessionId ? { provider, nativeSessionId } : undefined;
}

export async function sessionFileOf(summary: SessionSummary): Promise<string | undefined> {
  const native = nativeSessionOf(summary);
  return native && locateNativeSessionFile(native.provider, native.nativeSessionId);
}

function promptText(line = ''): string | undefined {
  const text = PROMPT_TEXT.exec(line)?.[1];
  return text && (JSON.parse(text) as string).trim();
}

function storedPosition(
  transcript: string,
  modifiedAt: number,
): NativePosition & { openPrompt?: string; previous?: NativePosition } {
  const lines = [...transcript.matchAll(POSITION_LINE)];
  const last = lines.at(-1);
  const before = lines.at(-2);
  const position = last && (JSON.parse(last[0]) as NativePosition);
  const isMessage = (line: string) => line.startsWith('{"type":"message"');
  const wasCutOff = !position || transcript.slice(last.index).split('\n').some(isMessage);
  // The chat is older than positions, or was cut off in a turn. All it holds was
  // written by its last change.
  const turnEndedAt = wasCutOff ? modifiedAt : position.turnEndedAt;
  // The provider can save a prompt later still, when the turn stopped right behind it.
  const openPrompt = turnEndedAt && promptText(transcript.split('\n').findLast(isMessage));
  return {
    ...NOTHING_COVERED,
    ...position,
    turnEndedAt,
    ...(openPrompt ? { openPrompt } : {}),
    ...(wasCutOff
      ? {}
      : { previous: { ...NOTHING_COVERED, ...(before && (JSON.parse(before[0]) as object)) } }),
  };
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
  if (stored.openPrompt && promptText(lines[0]) === stored.openPrompt) {
    // It is the chat's own prompt saved late, unless the stored position covers that
    // one already. Then the same prompt was sent again outside.
    const withLastTurn =
      stored.previous &&
      (await buildImportedProviderTranscript(native, undefined, stored.previous));
    if (!withLastTurn || withLastTurn.lines.length === read.lines.length) lines.shift();
  }
  if (!read.position || (lines.length === 0 && after.bytes > 0)) return undefined;
  return lines.length > 0
    ? { lines, position: read.position, updatedAt: Math.max(mtimeMs, read.updatedAt) }
    : { lines, position: { ...read.position, turnEndedAt: after.turnEndedAt }, updatedAt: mtimeMs };
}
