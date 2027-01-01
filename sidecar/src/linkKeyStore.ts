import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  createDesktopRequestChannel,
  type DesktopChannelProcess,
} from './desktopRequestChannel.js';
import { writeFileAtomically } from './projects/atomicWrite.js';

interface LinkKeyStore {
  loadKey: () => Promise<string | null>;
  saveKey: (secret: string) => Promise<void>;
}

export interface DesktopLinkKeyStore extends LinkKeyStore {
  /** Also deletes a key that can't be read, so that this PC can start over. */
  deleteKey: () => Promise<void>;
}

type LinkKeyRequest = { op: 'load' } | { op: 'delete' } | { op: 'save'; secret: string };
type LinkKeyResult = { ok: true; key: string | null } | { ok: false; error: string };

// A macOS or Linux keychain unlock prompt can stay open while the user is away;
// timing out early would let main finish saving a key the engine thought failed.
const KEYCHAIN_LIMIT_MS = 10 * 60_000;

function isLinkKeyResult(result: object): result is LinkKeyResult {
  if (!('ok' in result) || typeof result.ok !== 'boolean') return false;
  if (result.ok) {
    return (
      'key' in result &&
      (result.key === null || (typeof result.key === 'string' && result.key.length > 0))
    );
  }
  return 'error' in result && typeof result.error === 'string';
}

/** Desktop key store: asks Electron's main process over the private IPC channel. */
export function createDesktopLinkKeyStore(channel?: DesktopChannelProcess): DesktopLinkKeyStore {
  const ask = createDesktopRequestChannel<LinkKeyRequest, LinkKeyResult>(
    {
      requestType: 'linkKey.request',
      resultType: 'linkKey.result',
      isResult: isLinkKeyResult,
      limitMs: () => KEYCHAIN_LIMIT_MS,
      unavailableMessage:
        'DROIDEX Link needs the DROIDEX desktop app to reach the system keychain.',
      closedMessage: 'DROIDEX closed before answering the link key request.',
      lateMessage: (_request, seconds) =>
        `Timed out waiting ${String(seconds)} seconds for DROIDEX to access this PC's link key in the system keychain.`,
    },
    channel,
  );

  const run = async (request: LinkKeyRequest) => {
    const result = await ask({ id: randomUUID(), request });
    if (!result.ok) throw new Error(result.error);
    return result.key;
  };
  return {
    loadKey: () => run({ op: 'load' }),
    saveKey: async (secret) => {
      if (typeof secret !== 'string' || !secret) throw new Error('Cannot save an empty link key.');
      await run({ op: 'save', secret });
    },
    deleteKey: async () => {
      await run({ op: 'delete' });
    },
  };
}

/** Worker key store: a file and a folder that only this user can open. */
export function createWorkerLinkKeyStore(filePath: string): LinkKeyStore {
  /** Null only when there is none. Any other key that can't be used throws. */
  async function loadKey(): Promise<string | null> {
    const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW).catch(
      (error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      },
    );
    if (!handle) return null;
    try {
      const { uid, mode } = await handle.stat();
      const ownUid = process.getuid?.();
      if (ownUid !== undefined && uid !== ownUid)
        throw new Error(
          `Refusing to read link key "${filePath}": it belongs to user ${String(uid)}, not you (${String(ownUid)}).`,
        );
      if (ownUid !== undefined && (mode & 0o077) !== 0)
        throw new Error(
          `Refusing to read link key "${filePath}": others can open it (0${(mode & 0o777).toString(8)}). Run: chmod 600 "${filePath}"`,
        );
      const secret = await handle.readFile('utf8');
      if (!secret) throw new Error(`Link key file "${filePath}" is empty and cannot be read.`);
      return secret;
    } finally {
      await handle.close();
    }
  }

  async function saveKey(secret: string): Promise<void> {
    // Throws for a key that can't be used, so it is never replaced unseen.
    await loadKey();
    const folder = dirname(filePath);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (!(await lstat(folder)).isDirectory())
      throw new Error(`Refusing to save link key in "${folder}": it is a symbolic link.`);
    await chmod(folder, 0o700);
    await writeFileAtomically(filePath, secret);
  }

  return { loadKey, saveKey };
}
