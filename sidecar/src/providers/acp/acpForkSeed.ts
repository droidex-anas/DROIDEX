import { unlinkSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { providerSessionsDir } from '../../droidexPaths.js';

function seedPath(provider: string, sessionId: string): string {
  const file = `${encodeURIComponent(sessionId)}.txt`;
  // OpenCode owned pending fork seeds before the other ACP harnesses existed;
  // keeping that directory preserves forks already waiting through an upgrade.
  if (provider === 'opencode') return join(providerSessionsDir(), 'opencode-fork-seeds', file);
  return join(providerSessionsDir(), 'acp-fork-seeds', provider, file);
}

export async function saveAcpForkSeed(
  provider: string,
  sessionId: string,
  context: string,
): Promise<void> {
  const path = seedPath(provider, sessionId);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, context, { flag: 'wx', mode: 0o600 });
}

export async function readAcpForkSeed(
  provider: string,
  sessionId: string,
): Promise<string | undefined> {
  let seed: string;
  try {
    seed = await readFile(seedPath(provider, sessionId), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (!seed.trim()) throw new Error('The pending ACP fork context is empty.');
  return seed;
}

export function consumeAcpForkSeed(provider: string, sessionId: string): void {
  // Claim immediately before dispatch, without an await where Stop could lose the seed.
  unlinkSync(seedPath(provider, sessionId));
}
