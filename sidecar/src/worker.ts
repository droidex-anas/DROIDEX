#!/usr/bin/env node
// A PC without a window: it joins as a worker and does what the user's computers ask.
// Built as one file that needs only Node, so nothing here may depend on where it lies.
import { existsSync } from 'node:fs';
import { copyFile, mkdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { nonEmptyEnv } from './droidexPaths.js';
import { errMsg } from './errors.js';
import { isDamagedList, linkFile } from './link/linkFile.js';
import { MyPcs } from './link/myPcs.js';
import { linkRelayUrl, thisPcName } from './link/thisPc.js';
import { createWorkerLinkKeyStore } from './linkKeyStore.js';
import { createRunHost } from './runs/runHost.js';
import { isService, workerService } from './workerService.js';

const folder = join(
  nonEmptyEnv(process.env.DROIDEX_USER_DATA_DIR, join(homedir(), '.droidex')),
  'droidex-worker',
);
/** The user does not want it to start with this PC. */
const declined = join(folder, 'no-autostart');
const MAKE_LINK = 'On your computer, add a PC in DROIDEX as a worker and use the link it shows.';
const HELP = `Lets your computers use this PC through DROIDEX. Say npx droidex and one of these:

  serve <link>   link this PC with your computer and stay ready
  serve          go on with the computers it is linked with
  autostart on   start it with this PC from now on, or off
  leave          forget them and delete this PC’s key and its copies of your projects

${MAKE_LINK}`;

/** What the user can fix. Shown as it is. */
class Stop extends Error {}
// The PC starts a service again that failed, which would not help here.
const NEEDS_USER = isService ? 0 : 1;

const say = (text: string) => {
  console.log(text);
};

/** Holds this folder until the process ends, however it ends: the system drops the lock. */
async function lockFolder(waitMs = 0): Promise<() => void> {
  // Node prints a warning about SQLite, which means nothing to the user.
  process.removeAllListeners('warning');
  const { getBuiltinModule } = process as Partial<typeof process>;
  const sqlite = getBuiltinModule?.('node:sqlite');
  if (!sqlite) throw new Stop('This needs Node 22.13 or newer. Install it and try again.');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const lock = new sqlite.DatabaseSync(join(folder, 'lock'));
  try {
    // Node 26 ignores OFF and would leave a journal file beside the lock.
    lock.exec(
      `PRAGMA busy_timeout = ${String(waitMs)}; PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE`,
    );
  } catch {
    const how = workerService?.isOn()
      ? 'It starts with this PC. To stop that: npx droidex autostart off'
      : 'Stop it there with Ctrl+C first.';
    throw new Stop(`DROIDEX already runs on this PC. ${how}`);
  }
  // A collected lock would be an open one. This also keeps the process running offline.
  setInterval(() => lock.isOpen, 2 ** 30);
  return () => {
    lock.close();
  };
}

const openRunHost = () =>
  createRunHost({ copiesDir: join(folder, 'copies'), runsDir: join(folder, 'runs') });

async function serve(link?: string, wantsService = false): Promise<void> {
  const unlock = await lockFolder();
  const name = thisPcName();
  const runHost = openRunHost();
  let isStopping = false;
  // With a new link, it goes on when it was removed.
  let isLinking = Boolean(link);
  const pcs = await MyPcs.open(
    {
      name,
      relayUrl: linkRelayUrl(),
      runs: runHost,
      onChange: () => {
        if (pcs.isRemoved && !isLinking && !isStopping) void endRemoved();
      },
    },
    { ...createWorkerLinkKeyStore(join(folder, 'key')), ...linkFile(join(folder, 'list.json')) },
  ).catch((error: unknown) => {
    if (!isDamagedList(error)) throw error;
    throw new Stop(
      `The list of your computers is damaged. Run npx droidex leave, then link again. ${MAKE_LINK}`,
    );
  });
  const close = () => {
    isStopping = true;
    pcs.stop();
    return runHost.close();
  };
  const stop = (exitCode: number) => {
    void close().finally(() => process.exit(exitCode));
  };
  const endRemoved = async () => {
    isStopping = true;
    pcs.stop();
    say(`${name} was removed on your computer. ${MAKE_LINK}`);
    await runHost.deleteCopies().catch((error: unknown) => {
      say(`The copies of your projects could not be deleted: ${errMsg(error)}`);
    });
    stop(NEEDS_USER);
  };
  // npx passes Ctrl+C on, so it comes twice, and the second must not cut the first short.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => {
      stop(0);
    });
  const { parent } = pcs.list;
  // It may have been removed while it was off.
  if (link && parent) await pcs.call(parent.id, 'list.page', null).catch(() => undefined);
  const isLinked = pcs.list.pcs.length > 0 && !pcs.isRemoved;
  if (!isLinked) {
    // The last process may have ended before it could do this.
    await runHost.deleteCopies();
    if (!link) throw new Stop(`${name} is not linked yet. ${MAKE_LINK}`);
    say('Linking…');
    await pcs.join(link, () => {
      throw new Stop('This link is for a computer. Make one for a worker and use that.');
    });
  } else if (link) say(`${name} is already linked, so this link was not used.`);
  isLinking = false;
  const computers = pcs.list.pcs.map((pc) => pc.name).join(', ');
  say(`${name} is ready for ${computers}. Keep this running. Ctrl+C stops it.`);

  if (isService || !workerService) return;
  if (!wantsService && !workerService.isOn() && !(await askToStartWithPc())) return;
  try {
    const note = await workerService.enable(await keepOwnFile());
    if (note) say(note);
  } catch (error) {
    await workerService.remove().catch(() => undefined);
    say(`This PC can’t start it by itself, so keep this running: ${errMsg(error)}`);
    return;
  }
  await close();
  unlock();
  try {
    await workerService.start();
  } catch (error) {
    await workerService.remove();
    throw new Stop(
      `This PC can’t start it by itself. Run npx droidex serve and keep it open. ${errMsg(error)}`,
    );
  }
  say(
    'It runs in the background now and starts with this PC. To stop that: npx droidex autostart off',
  );
  process.exit();
}

/** Asks once, and remembers a no. */
async function askToStartWithPc(): Promise<boolean> {
  if (existsSync(declined)) return false;
  const later = 'To start it with this PC: npx droidex autostart on';
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    say(later);
    return false;
  }
  const terminal = createInterface(process.stdin, process.stdout);
  terminal.once('SIGINT', () => process.kill(process.pid, 'SIGINT'));
  let answer = '';
  while (!/^(y|yes|n|no)$/i.test(answer))
    answer = (await terminal.question('Start when this PC starts? (y/n) ')).trim();
  terminal.close();
  if (/^y/i.test(answer)) return true;
  await writeFile(declined, '');
  say(later);
  return false;
}

/** The service runs a copy of this file, since the one started here may be a download. */
async function keepOwnFile(): Promise<string> {
  const own = await realpath(process.argv[1] ?? '');
  const kept = join(await realpath(folder), 'worker.mjs');
  if (own !== kept) await copyFile(own, kept);
  return kept;
}

async function setAutostart(value: string | undefined): Promise<void> {
  if (!workerService) throw new Stop('DROIDEX can only start with a Mac or a Linux PC.');
  if (value === 'on') {
    await rm(declined, { force: true });
    return serve(undefined, true);
  }
  if (value !== 'off') throw new Stop('Say npx droidex autostart on, or off.');
  await workerService.remove();
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(declined, '');
  say('It no longer starts with this PC. To run it: npx droidex serve');
}

async function leave(): Promise<void> {
  await workerService?.remove();
  // The service may take a moment to end.
  await lockFolder(10_000);
  await rm(join(folder, 'key'), { force: true });
  // Also ends a command that a crash left running in them.
  await openRunHost().deleteCopies();
  for (const name of ['list.json', 'runs', 'worker.mjs', 'no-autostart', 'lock'])
    await rm(join(folder, name), { recursive: true, force: true });
  // Stays when the user put something else in it.
  await rmdir(folder).catch(() => undefined);
  say(
    'This PC forgot your computers. Its key is deleted, and so are its copies of your projects. Remove it on your computers too.',
  );
}

async function main([command, link]: string[]): Promise<void> {
  if (command === 'serve') return serve(link);
  if (command === 'autostart') return setAutostart(link);
  if (command === 'leave') {
    await leave();
    process.exit();
  }
  say(HELP);
  process.exitCode = command ? 1 : 0;
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(errMsg(error));
  process.exit(error instanceof Stop ? NEEDS_USER : 1);
});
