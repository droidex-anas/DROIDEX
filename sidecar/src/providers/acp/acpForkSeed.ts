import { HARNESSES, type ProviderKind } from '@droidex/protocol';
import { unlinkSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { providerSessionsDir } from '../../droidexPaths.js';

/** The harnesses on the shared ACP client. */
export type AcpProviderKind = Exclude<ProviderKind, 'droid' | 'claude' | 'codex'>;

function seedPath(provider: AcpProviderKind, sessionId: string): string {
  return join(
    providerSessionsDir(),
    `${provider}-fork-seeds`,
    `${encodeURIComponent(sessionId)}.txt`,
  );
}

export async function saveAcpForkSeed(
  provider: AcpProviderKind,
  sessionId: string,
  context: string,
): Promise<void> {
  const path = seedPath(provider, sessionId);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, context, { flag: 'wx', mode: 0o600 });
}

export async function readAcpForkSeed(
  provider: AcpProviderKind,
  sessionId: string,
): Promise<string | undefined> {
  let seed: string;
  try {
    seed = await readFile(seedPath(provider, sessionId), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const label = HARNESSES[provider].name;
  if (!seed.trim()) throw new Error(`The pending ${label} fork context is empty.`);
  return seed;
}

export function consumeAcpForkSeed(provider: AcpProviderKind, sessionId: string): void {
  // Claim immediately before dispatch, without an await where Stop could lose the seed.
  unlinkSync(seedPath(provider, sessionId));
}
