import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { providerSessionsDir } from '../../droidexPaths.js';
import type { AcpProviderKind } from './acpForkSeed.js';

// ACP has no system prompt, so guidance goes into the conversation, which keeps
// it. Each paragraph a conversation was last told is recorded here by its hash,
// so that a chat that opens again is told only the ones that changed.

const toldPath = (provider: AcpProviderKind, sessionId: string) =>
  join(providerSessionsDir(), `${provider}-told`, `${encodeURIComponent(sessionId)}.txt`);

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
const paragraphs = (guidance: string) => guidance.split(/\n{2,}/).filter(Boolean);

const readTold = (provider: AcpProviderKind, sessionId: string) =>
  readFile(toldPath(provider, sessionId), 'utf8').catch(() => undefined);

/** The part of the guidance a conversation has not been told, or undefined without a record. */
export async function untold(
  provider: AcpProviderKind,
  sessionId: string,
  guidance: string,
): Promise<string | undefined> {
  const record = await readTold(provider, sessionId);
  if (record === undefined) return undefined;
  const told = new Set(record.split('\n'));
  return paragraphs(guidance)
    .filter((part) => !told.has(hashOf(part)))
    .join('\n\n');
}

export async function recordTold(
  provider: AcpProviderKind,
  sessionId: string,
  guidance: string,
): Promise<void> {
  await writeTold(provider, sessionId, paragraphs(guidance).map(hashOf).join('\n'));
}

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
