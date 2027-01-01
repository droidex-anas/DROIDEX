// Starts, asks and stops the pretend PCs. Everything they write is in one folder.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { z } from 'zod';

const COPIES = ['mac', 'linux', 'vm'] as const;
const START_MS = 30_000;

/** Returns the port of the local relay. */
export async function startCopies(folder: string): Promise<number> {
  mkdirSync(folder, { mode: 0o700 });
  try {
    const { port } = z.object({ port: z.number() }).parse(await start(folder, 'localRelay', []));
    await Promise.all(COPIES.map((name) => start(folder, 'pcProcess', [name, String(port)])));
    return port;
  } catch (error) {
    stopCopies(folder);
    throw error;
  }
}

/** Starts one process that outlives this one, and returns what it reports once it is ready. */
async function start(folder: string, script: string, args: string[]): Promise<unknown> {
  const log = openSync(join(folder, `${args[0] ?? script}.log`), 'a', 0o600);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', join(import.meta.dirname, `${script}.ts`), ...args, folder],
    { detached: true, stdio: ['ignore', log, log, 'ipc'] },
  );
  closeSync(log);
  const failed = once(child, 'exit').then(() => {
    throw new Error(`${args[0] ?? script} did not start. Its log is in ${folder}.`);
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
      ({ command }) => command.includes(import.meta.dirname) && command.endsWith(` ${folder}`),
    );
}

/** Returns whether there was anything to stop. */
export function stopCopies(folder: string): boolean {
  const running = processes(folder);
  for (const { pid } of running) process.kill(pid, 'SIGKILL');
  const found = running.length > 0 || existsSync(folder);
  rmSync(folder, { recursive: true, force: true });
  return found;
}

export function areRunning(folder: string): boolean {
  return processes(folder).length > 0;
}

export function cutLines(folder: string): void {
  for (const { pid, command } of processes(folder))
    if (command.includes('localRelay.ts')) process.kill(pid, 'SIGUSR2');
}

export async function ask(
  folder: string,
  name: string,
  command: string,
  argument = '',
): Promise<{ ok: boolean; text: string }> {
  if (!COPIES.some((copy) => copy === name))
    throw new Error(`There is no copy called “${name}”. The copies are ${COPIES.join(', ')}.`);
  const path = `/${encodeURIComponent(command)}?${new URLSearchParams({ argument }).toString()}`;
  return new Promise((resolve, reject) => {
    request({ socketPath: join(folder, `${name}.sock`), path }, (response) => {
      text(response).then((answer) => {
        resolve({ ok: response.statusCode === 200, text: answer });
      }, reject);
    })
      .on('error', () => {
        reject(new Error('The copies are not running. Start them with: npm run link -- up'));
      })
      .end();
  });
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
