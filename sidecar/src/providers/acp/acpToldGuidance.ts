import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { providerSessionsDir } from '../../droidexPaths.js';
import { paragraphs, toolDirectory, currentToolsNote } from '../../toolGuide.js';
import type { AcpProviderKind } from './acpForkSeed.js';

// ACP has no system prompt of its own. Where a harness takes none either, guidance
// goes into the conversation, which keeps it. What a conversation was last told is
// recorded here by hash: first its list of tools, then each paragraph. A chat that
// opens again is told only what changed.

const toldPath = (provider: AcpProviderKind, sessionId: string) =>
  join(providerSessionsDir(), `${provider}-told`, `${encodeURIComponent(sessionId)}.txt`);

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
const directoryKey = (guidance: string) => {
  const directory = toolDirectory(guidance);
  return directory ? hashOf(directory) : 'none';
};

const readTold = (provider: AcpProviderKind, sessionId: string) =>
  readFile(toldPath(provider, sessionId), 'utf8').catch(() => undefined);

/**
 * What a conversation that opens again has not heard. A changed list of tools is
 * said to replace the earlier one, also when no tool is left. A conversation from
 * before the record was kept is taken to know only `assumed`.
 */
export async function untold(
  provider: AcpProviderKind,
  sessionId: string,
  guidance: string,
  assumed: string,
): Promise<string> {
  const record = await readTold(provider, sessionId);
  const [directory, ...told] = record?.split('\n') ?? ['', ...paragraphs(assumed).map(hashOf)];
  const changed = paragraphs(guidance).filter((part) => !told.includes(hashOf(part)));
  if (directory !== directoryKey(guidance))
    changed.unshift(currentToolsNote(toolDirectory(guidance) !== undefined));
  return changed.join('\n\n');
}

export async function recordTold(
  provider: AcpProviderKind,
  sessionId: string,
  guidance: string,
): Promise<void> {
  const told = [directoryKey(guidance), ...paragraphs(guidance).map(hashOf)];
  await writeTold(provider, sessionId, told.join('\n'));
}

/**
 * After a compaction nothing is sure to be left of what a conversation was told.
 * An empty record matches no list of tools, not even that there are none.
 */
export const forgetTold = (provider: AcpProviderKind, sessionId: string): Promise<void> =>
  writeTold(provider, sessionId, '');

/** A copied conversation holds all its source was told. */
export async function copyTold(provider: AcpProviderKind, from: string, to: string): Promise<void> {
  const record = await readTold(provider, from);
  if (record !== undefined) await writeTold(provider, to, record);
}

/** Without the record a chat is only told again, so a failed write stops nothing. */
async function writeTold(
  provider: AcpProviderKind,
  sessionId: string,
  record: string,
): Promise<void> {
  const path = toldPath(provider, sessionId);
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, record, { mode: 0o600 });
  } catch (error) {
    console.warn('Could not record what a chat was told:', error);
  }
}
