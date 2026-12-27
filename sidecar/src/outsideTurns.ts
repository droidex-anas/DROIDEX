import { readFile, stat } from 'node:fs/promises';
import type { SessionSummary } from '@droidex/protocol';
import { nativePositionAt, type NativePosition } from './nativePosition.js';
import { buildImportedProviderTranscript, locateNativeSessionFile } from './nativeSessionImport.js';
import { promptWithoutTurnAttachments } from './providers/turnAttachments.js';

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
  // The provider's copy also lists the files attached to it.
  return text && promptWithoutTurnAttachments((JSON.parse(text) as string).trim());
}

function timeOf(line = ''): string | undefined {
  return /"timestamp":"([^"]*)"/.exec(line)?.[1];
}

function storedPosition(
  transcript: string,
  modifiedAt: number,
): NativePosition & { openPrompt?: { text: string; sentAt: NativePosition } } {
  const positions = [...transcript.matchAll(POSITION_LINE)];
  const last = positions.at(-1);
  const position = last && (JSON.parse(last[0]) as NativePosition);
  const messageAt = transcript.lastIndexOf('\n{"type":"message"') + 1;
  // The chat is older than positions, or was cut off in a turn. All it holds was
  // written by its last change.
  const turnEndedAt = !position || last.index < messageAt ? modifiedAt : position.turnEndedAt;
  const message = transcript.slice(messageAt).split('\n', 1)[0];
  // The provider can save a prompt later still, when the turn stopped right behind it.
  const text = turnEndedAt && promptText(message);
  if (!text) return { ...NOTHING_COVERED, ...position, turnEndedAt };
  const before = positions.findLast(({ index }) => index < messageAt);
  const sentAt = {
    ...NOTHING_COVERED,
    ...(before && (JSON.parse(before[0]) as NativePosition)),
    turnEndedAt: Date.parse(timeOf(message) ?? '') - 1,
  };
  return { ...NOTHING_COVERED, ...position, turnEndedAt, openPrompt: { text, sentAt } };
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
  const { openPrompt } = stored;
  if (openPrompt && promptText(lines[0]) === openPrompt.text) {
    // The first prompt since the chat's own was sent is that one. A later one was sent outside.
    const since = await buildImportedProviderTranscript(native, undefined, openPrompt.sentAt);
    if (timeOf(since.lines[1]) === timeOf(lines[0])) lines.shift();
  }
  if (!read.position || (lines.length === 0 && after.bytes > 0)) return undefined;
  return lines.length > 0
    ? { lines, position: read.position, updatedAt: Math.max(mtimeMs, read.updatedAt) }
    : { lines, position: { ...read.position, turnEndedAt: after.turnEndedAt }, updatedAt: mtimeMs };
}
