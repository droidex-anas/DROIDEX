import './utilityParent.js';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { droidexUserDataDir } from './droidexPaths.js';

export interface LinkKeyStore {
  loadKey: () => Promise<string | null>;
  saveKey: (secret: string) => Promise<void>;
}

export type LinkKeyChannel = Pick<NodeJS.EventEmitter, 'on' | 'once' | 'off'> & {
  connected?: boolean;
  send?: (message: unknown, callback?: (error: Error | null) => void) => boolean;
};

const REQUEST = 'linkKey.request';
const RESULT = 'linkKey.result';
const ANSWER_TIMEOUT_MS = 10_000;
let nextRequestId = 0;

function parseResult(message: unknown, expectedId: number) {
  if (!message || typeof message !== 'object') return null;
  if (!('type' in message) || message.type !== RESULT) return null;
  if (!('id' in message) || message.id !== expectedId) return null;
  if (!('ok' in message) || typeof message.ok !== 'boolean') return null;
  const key = 'key' in message ? message.key : undefined;
  const error = 'error' in message && typeof message.error === 'string' ? message.error : undefined;
  return { ok: message.ok, key, error };
}

/** Desktop key store: asks Electron's main process over the private IPC channel. */
export function createDesktopLinkKeyStore(options?: {
  channel?: LinkKeyChannel;
  timeoutMs?: number;
}): LinkKeyStore {
  const channel = options?.channel ?? process;
  const timeoutMs = options?.timeoutMs ?? ANSWER_TIMEOUT_MS;

  function request(payload: { op: 'load' } | { op: 'save'; secret: string }) {
    const send = channel.send?.bind(channel);
    if (!send || channel.connected === false) {
      return Promise.reject(
        new Error('DROIDEX Link needs the DROIDEX desktop app to reach the system keychain.'),
      );
    }
    const id = ++nextRequestId;
    return new Promise<string | null>((resolve, reject) => {
      let settled = false;
      const finish = (value: string | null, err?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        channel.off('message', onMessage);
        channel.off('disconnect', onClosed);
        channel.off('exit', onClosed);
        if (err) reject(new Error(err));
        else resolve(value);
      };
      const onClosed = () => {
        finish(null, 'DROIDEX closed before answering the link key request.');
      };
      const onMessage = (message: unknown) => {
        const parsed = parseResult(message, id);
        if (!parsed) return;
        const { ok, key, error } = parsed;
        if (!ok) {
          finish(null, error && error.length > 0 ? error : "Could not access this PC's link key.");
        } else if (payload.op === 'save') {
          finish(null);
        } else if (key === null || (typeof key === 'string' && key.length > 0)) {
          finish(key);
        } else {
          finish(null, 'DROIDEX returned an invalid link key response.');
        }
      };
      const timer = setTimeout(() => {
        finish(
          null,
          "Timed out waiting for DROIDEX to access this PC's link key in the system keychain.",
        );
      }, timeoutMs);
      channel.on('message', onMessage);
      channel.once('disconnect', onClosed);
      channel.once('exit', onClosed);
      try {
        send({ type: REQUEST, id, ...payload }, (error) => {
          if (error) finish(null, "Could not reach DROIDEX to access this PC's link key.");
        });
      } catch {
        finish(null, "Could not reach DROIDEX to access this PC's link key.");
      }
    });
  }

  return {
    loadKey: () => request({ op: 'load' }),
    saveKey: async (secret) => {
      if (typeof secret !== 'string' || !secret) throw new Error('Cannot save an empty link key.');
      await request({ op: 'save', secret });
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
      const tmp = join(
        dir,
        `.${basename(filePath)}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`,
      );
      const handle = await open(
        tmp,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      let renamed = false;
      try {
        try {
          await handle.writeFile(secret, 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(tmp, filePath);
        renamed = true;
      } finally {
        if (!renamed) await unlink(tmp).catch(() => undefined);
      }
    });
    writes = run.catch(() => undefined);
    return run;
  }

  return { loadKey, saveKey };
}
