import './utilityParent.js';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  createDesktopRequestChannel,
  type DesktopChannelProcess,
} from './desktopRequestChannel.js';
import { droidexUserDataDir } from './droidexPaths.js';
import { writeFileAtomically } from './projects/atomicWrite.js';

export interface LinkKeyStore {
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

  return {
    async loadKey() {
      const result = await ask({ id: randomUUID(), request: { op: 'load' } });
      if (!result.ok) throw new Error(result.error);
      return result.key;
    },
    async saveKey(secret) {
      if (typeof secret !== 'string' || !secret) throw new Error('Cannot save an empty link key.');
      const result = await ask({ id: randomUUID(), request: { op: 'save', secret } });
      if (!result.ok) throw new Error(result.error);
    },
    async deleteKey() {
      const result = await ask({ id: randomUUID(), request: { op: 'delete' } });
      if (!result.ok) throw new Error(result.error);
    },
  };
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

function checkKeyFile(filePath: string, stat: { isFile(): boolean; uid: number; mode: number }) {
  if (!stat.isFile())
    throw new Error(`Refusing to read link key "${filePath}": not a regular file.`);
  const uid = process.getuid?.();
  if (uid === undefined) return;
  if (stat.uid !== uid)
    throw new Error(
      `Refusing to read link key "${filePath}": belongs to user ${String(stat.uid)}, not you (${String(uid)}). Change owner to your user and run: chmod 600 "${filePath}"`,
    );
  const mode = stat.mode & 0o777;
  if ((mode & 0o077) !== 0)
    throw new Error(
      `Refusing to read link key "${filePath}": permissions ${mode.toString(8).padStart(4, '0')} are too open. Run: chmod 600 "${filePath}"`,
    );
}

/** Worker key store: 0600 key file in a 0700 folder, atomically written and permission-checked. */
export function createWorkerLinkKeyStore(
  filePath = join(droidexUserDataDir(), 'link', 'key'),
): LinkKeyStore {
  let writes = Promise.resolve();

  async function loadKey(): Promise<string | null> {
    let handle;
    try {
      handle = await open(
        filePath,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') return null;
      if (code === 'ELOOP' || code === 'EMLINK')
        throw new Error(`Refusing to read link key "${filePath}": it is a symbolic link.`);
      if (code === 'EACCES' || code === 'EPERM')
        throw new Error(
          `Could not read link key "${filePath}" (permission denied). Run: chmod 600 "${filePath}"`,
        );
      throw new Error(`Could not open link key "${filePath}".`);
    }
    try {
      checkKeyFile(filePath, await handle.stat());
      const secret = await handle.readFile('utf8');
      if (!secret) throw new Error(`Link key file "${filePath}" is empty and cannot be read.`);
      return secret;
    } finally {
      await handle.close();
    }
  }

  function saveKey(secret: string): Promise<void> {
    if (typeof secret !== 'string' || !secret)
      return Promise.reject(new Error('Cannot save an empty link key.'));
    const run = writes.then(async () => {
      const dir = dirname(filePath);
      const uid = process.getuid?.();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const dirStat = await lstat(dir);
      if (!dirStat.isDirectory() || (uid !== undefined && dirStat.uid !== uid))
        throw new Error(`Refusing to save link key in "${dir}": must be a directory owned by you.`);
      await chmod(dir, 0o700);
      const existing = await lstat(filePath).catch((err: unknown) => {
        if (errorCode(err) === 'ENOENT') return null;
        throw err;
      });
      if (existing && (!existing.isFile() || (uid !== undefined && existing.uid !== uid)))
        throw new Error(
          `Refusing to overwrite link key "${filePath}": must be a regular file owned by you.`,
        );
      await writeFileAtomically(filePath, secret);
    });
    writes = run.catch(() => undefined);
    return run;
  }

  return { loadKey, saveKey };
}
