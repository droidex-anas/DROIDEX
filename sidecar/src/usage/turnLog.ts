import { randomUUID } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderKind } from '@droidex/protocol';
import { turnLogDir } from '../droidexPaths.js';
import type { UsageTokenCounts } from './types.js';

interface LoggedTurn extends UsageTokenCounts {
  harness: ProviderKind;
  sessionId: string;
  cwd: string;
  model: string | null;
}

let written: Promise<void> = Promise.resolve();

/**
 * Writes down what one turn used, for the usage worker to read as it reads every
 * other harness's own files. A write that fails only leaves the turn uncounted.
 */
export function logTurn(turn: LoggedTurn): void {
  const line = JSON.stringify({ id: randomUUID(), at: new Date().toISOString(), ...turn });
  written = written.then(() => append(turn.harness, line));
}

/** Resolves once every turn logged so far is on disk, for a shutdown to wait for. */
export const turnsLogged = (): Promise<void> => written;

async function append(harness: ProviderKind, line: string): Promise<void> {
  try {
    await mkdir(turnLogDir(), { recursive: true });
    await appendFile(join(turnLogDir(), `${harness}.jsonl`), `${line}\n`, { mode: 0o600 });
  } catch (error) {
    console.warn('Could not record what a turn used:', error);
  }
}
