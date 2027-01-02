// Starts, asks and stops the copies. Everything they write is in one folder.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { errMsg } from '../../errors.js';

const COMPUTERS = ['mac', 'linux'];
const WORKER = 'vm';
const START_MS = 60_000;
// The engine's own shutdown may take eight seconds.
const STOP_MS = 10_000;
const sidecar = join(import.meta.dirname, '../../..');

/** Returns the port of the local relay. */
export async function startCopies(folder: string): Promise<number> {
  mkdirSync(folder, { mode: 0o700 });
  try {
    for (const name of [...COMPUTERS, WORKER])
      for (const part of ['home', 'data', 'tmp'])
        mkdirSync(join(folder, name, part), { recursive: true, mode: 0o700 });
    execFileSync('npm', ['run', '--silent', 'build:worker', '--', '--log-level=warning'], {
      cwd: sidecar,
      stdio: 'inherit',
    });
    // Alone in a folder outside the repository, as on a user's PC.
    copyFileSync(join(sidecar, 'dist/worker.mjs'), workerFile(folder));
    copyFileSync(join(import.meta.dirname, 'copyName.mjs'), join(folder, 'copyName.mjs'));
    const started = await start(folder, 'localRelay', 'relay', []);
    const { port } = z.object({ port: z.number() }).parse(started);
    writeFileSync(join(folder, 'relay.port'), String(port));
    await Promise.all(COMPUTERS.map((name) => start(folder, 'computer', name, [name])));
    return port;
  } catch (error) {
    await stopCopies(folder);
    throw error;
  }
}

/** Only what a copy needs, so that nothing of this machine's real DROIDEX gets in. */
function environment(folder: string, name: string): NodeJS.ProcessEnv {
  const port = join(folder, 'relay.port');
  // The harnesses keep their sign-ins in the home folder.
  const hasLogins = process.env.LOGINS === '1' && COMPUTERS.includes(name);
  const path = hasLogins ? process.env.PATH : '/usr/bin:/bin:/usr/sbin:/sbin';
  return {
    PATH: `${dirname(process.execPath)}:${path ?? ''}`,
    HOME: hasLogins ? process.env.HOME : join(folder, name, 'home'),
    // Claude Code finds its sign-in in the keychain by this name.
    USER: hasLogins ? process.env.USER : undefined,
    TMPDIR: join(folder, name, 'tmp'),
    COPY_NAME: name,
    DROIDEX_USER_DATA_DIR: join(folder, name, 'data'),
    DROIDEX_REMOTE_RELAY_URL: existsSync(port)
      ? `ws://127.0.0.1:${readFileSync(port, 'utf8')}`
      : undefined,
    DELAY_MS: process.env.DELAY_MS,
    COUNT_URL: process.env.COUNT_URL,
  };
}

const logFile = (folder: string, name: string) => join(folder, `${name}.log`);

/** Starts one process that outlives this one, and returns what it reports once it is ready. */
async function start(
  folder: string,
  script: string,
  name: string,
  args: string[],
): Promise<unknown> {
  const log = openSync(logFile(folder, name), 'a', 0o600);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', join(import.meta.dirname, `${script}.ts`), ...args, folder],
    {
      cwd: sidecar,
      detached: true,
      env: environment(folder, name),
      stdio: ['ignore', log, log, 'ipc'],
    },
  );
  closeSync(log);
  const failed = once(child, 'exit').then(() => {
    throw new Error(`${name} did not start:\n${readFileSync(logFile(folder, name), 'utf8')}`);
  });
  const [message] = (await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(START_MS) }),
    failed,
  ])) as unknown[];
  failed.catch(() => undefined);
  child.disconnect();
  child.unref();
  return message;
}

/** The processes started for this folder. They are found by it, so a crash leaves none behind. */
function processes(folder: string): { pid: number; command: string }[] {
  return execFileSync('ps', ['-axww', '-o', 'pid=,command='], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .map((line) => /^\s*(\d+) (.*)$/.exec(line))
    .filter((match) => match !== null)
    .map(([, pid, command]) => ({ pid: Number(pid), command }))
    .filter(
      ({ command }) =>
        command.startsWith(process.execPath) &&
        (command.endsWith(` ${folder}`) || command.includes(workerFile(folder))),
    );
}

/** Returns whether there was anything to stop. */
export async function stopCopies(folder: string): Promise<boolean> {
  const found = areRunning(folder) || existsSync(folder);
  signal(folder, 'SIGTERM');
  for (let waited = 0; waited < STOP_MS && areRunning(folder); waited += 100) await delay(100);
  signal(folder, 'SIGKILL');
  rmSync(folder, { recursive: true, force: true });
  return found;
}

export function areRunning(folder: string): boolean {
  return processes(folder).length > 0;
}

/** Sends a signal to the processes of this folder whose command names `part`. */
function signal(folder: string, name: NodeJS.Signals, part = ''): void {
  for (const { pid, command } of processes(folder)) {
    if (!command.includes(part)) continue;
    try {
      process.kill(pid, name);
    } catch {
      // It has just ended.
    }
  }
}

export function cutLines(folder: string): void {
  signal(folder, 'SIGUSR2', 'localRelay.ts');
}

const workerFile = (folder: string) => join(folder, WORKER, 'worker.mjs');

/** The code that a PC shows in this text, or nothing. */
export const codeIn = (shown: string) => /\b[2-9A-Z]{4}-[2-9A-Z]{4}\b/.exec(shown)?.[0] ?? '';

/** What the worker has said since its log was `from` bytes long. */
export const workerSaid = (folder: string, from = 0) =>
  readFileSync(logFile(folder, WORKER)).subarray(from).toString().trim();

async function askWorker(folder: string, command: string, argument: string): Promise<string> {
  if (command === 'autostart')
    throw new Error('A copy can’t start with this PC: it would replace the real worker.');
  if (command === 'kill') {
    signal(folder, 'SIGKILL', workerFile(folder));
    return `${WORKER} was killed. To start it again: npm run link -- ${WORKER} start`;
  }
  const log = openSync(logFile(folder, WORKER), 'a', 0o600);
  const { size } = statSync(logFile(folder, WORKER));
  const words = command === 'start' ? [] : [command, ...(argument ? [argument] : [])];
  const args = [workerFile(folder), ...words];
  const child = spawn(process.execPath, ['--import', join(folder, 'copyName.mjs'), ...args], {
    cwd: join(folder, WORKER),
    detached: true,
    env: environment(folder, WORKER),
    stdio: ['ignore', log, log],
  });
  closeSync(log);
  const said = () => workerSaid(folder, size);
  while (!said().includes('is ready for') && !codeIn(said())) {
    if (child.exitCode === 0) return said();
    if (child.exitCode !== null) throw new Error(said());
    await delay(50);
  }
  child.unref();
  return said();
}

export async function ask(
  folder: string,
  name: string,
  command: string,
  argument = '',
): Promise<{ ok: boolean; text: string }> {
  if (!areRunning(folder))
    throw new Error('The copies are not running. Start them with: npm run link -- up');
  if (name === WORKER)
    return askWorker(folder, command, argument).then(
      (answer) => ({ ok: true, text: answer }),
      (error: unknown) => ({ ok: false, text: errMsg(error) }),
    );
  if (!COMPUTERS.includes(name))
    throw new Error(
      `There is no copy called “${name}”. There are ${[...COMPUTERS, WORKER].join(', ')}.`,
    );
  const path = `/${encodeURIComponent(command)}?${new URLSearchParams({ argument }).toString()}`;
  return new Promise((resolve, reject) => {
    request({ socketPath: join(folder, `${name}.sock`), path }, (response) => {
      text(response).then((answer) => {
        resolve({ ok: response.statusCode === 200, text: answer });
      }, reject);
    })
      .on('error', reject)
      .end();
  });
}
