import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// One fixed place per machine. TMPDIR is not it: sandboxed agents each get
// their own, and every worktree and agent has to meet at the same lock.
const lockPath = join(process.platform === 'win32' ? tmpdir() : '/tmp', 'droidex-tests.lock');
const holderPath = `${lockPath}.holder`;
const WAIT_MS = 2 ** 31 - 1;
let lock;

/**
 * Waits until no other DROIDEX test run is active on this machine, then holds
 * that place until this process ends. SQLite's exclusive transaction is an
 * operating-system file lock, so a crashed or killed run releases it and no
 * stale lock file ever needs cleaning up.
 */
export default function takeTestLock() {
  if (lock) return;
  lock = new DatabaseSync(lockPath);
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    if (error.errcode !== 5) throw error; // 5 is SQLITE_BUSY: another run holds it.
    const holder = existsSync(holderPath) ? readFileSync(holderPath, 'utf8') : 'just started';
    console.error(`Waiting for another test run to finish: ${holder}`);
    lock.exec(`PRAGMA busy_timeout = ${WAIT_MS}; BEGIN EXCLUSIVE`);
  }
  writeFileSync(holderPath, `pid ${process.pid} in ${process.cwd()}`);
}
