import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

// One fixed place per machine and user. TMPDIR is not it: sandboxed agents each
// get their own, and every worktree and agent has to meet at the same lock.
const lockPath = join(
  process.platform === 'win32' ? tmpdir() : '/tmp',
  `droidex-tests-${process.getuid?.() ?? 'user'}.lock`,
);
const holderPath = `${lockPath}.holder`;
const RETRY_MS = 500;
const SQLITE_BUSY = 5;
let lock;

function tryLock() {
  try {
    lock.exec('BEGIN EXCLUSIVE');
    return true;
  } catch (error) {
    if (error.errcode === SQLITE_BUSY) return false;
    throw error;
  }
}

/**
 * Waits until no other DROIDEX test run is active on this machine, then holds
 * that place until this process ends. SQLite's exclusive transaction is an
 * operating-system file lock, so a crashed or killed run releases it and no
 * stale lock file ever needs cleaning up. After `kill -9` its test processes may
 * briefly overlap the next run.
 */
export default async function takeTestLock() {
  if (lock) return;
  lock = new DatabaseSync(lockPath);
  if (!tryLock()) {
    const holder = existsSync(holderPath) ? readFileSync(holderPath, 'utf8') : 'just started';
    console.error(`Waiting for another test run to finish: ${holder}`);
    // SQLite's own wait would block the event loop, and with it Ctrl-C.
    do await sleep(RETRY_MS);
    while (!tryLock());
  }
  writeFileSync(holderPath, `pid ${process.pid} in ${process.cwd()}`);
}
