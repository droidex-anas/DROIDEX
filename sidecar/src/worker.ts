#!/usr/bin/env node
// A PC without a window: it joins as a worker and does what the user's computers ask.
// Built as one file that needs only Node, so nothing here may depend on where it lies.
import { mkdir, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type * as Sqlite from 'node:sqlite';
import { nonEmptyEnv } from './droidexPaths.js';
import { errMsg } from './errors.js';
import { linkFile } from './link/linkFile.js';
import { MyPcs } from './link/myPcs.js';
import { linkRelayUrl, thisPcName } from './link/thisPc.js';
import { createWorkerLinkKeyStore } from './linkKeyStore.js';
import { createRunHost } from './runs/runHost.js';

const folder = join(
  nonEmptyEnv(process.env.DROIDEX_USER_DATA_DIR, join(homedir(), '.droidex')),
  'worker',
);
const MAKE_LINK = 'On your computer, add a PC in DROIDEX as a worker and use the link it shows.';
const HELP = `Lets your computers use this PC through DROIDEX.

  serve <link>   link this PC with your computer and stay ready
  serve          go on with the computers it is linked with
  leave          forget them and delete this PC’s key and its copies of your projects

${MAKE_LINK}`;

/** What the user can fix. Shown as it is. */
class Stop extends Error {}

const say = (text: string) => {
  console.log(text);
};

/** Holds this folder until the process ends, however it ends: the system drops the lock. */
async function lockFolder(): Promise<void> {
  // Node prints a warning about SQLite, which means nothing to the user.
  process.removeAllListeners('warning');
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof Sqlite | undefined;
  if (!sqlite) throw new Stop('This needs Node 22.13 or newer. Install it and try again.');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const lock = new sqlite.DatabaseSync(join(folder, 'lock'));
  try {
    lock.exec('PRAGMA journal_mode = OFF; BEGIN EXCLUSIVE');
  } catch {
    throw new Stop('DROIDEX already runs on this PC. Stop it there with Ctrl+C first.');
  }
  // A collected lock would be an open one. This also keeps the process running offline.
  setInterval(() => lock.isOpen, 2 ** 30);
}

const openRunHost = () =>
  createRunHost({ copiesDir: join(folder, 'copies'), runsDir: join(folder, 'runs') });

async function serve(link: string | undefined): Promise<void> {
  await lockFolder();
  const name = thisPcName();
  const runHost = openRunHost();
  let isStopping = false;
  const pcs = await MyPcs.open(
    {
      name,
      relayUrl: linkRelayUrl(),
      runs: runHost,
      onChange: () => {
        if (pcs.isRemoved && !isStopping) end(`${name} was removed on your computer. ${MAKE_LINK}`);
      },
    },
    { ...createWorkerLinkKeyStore(join(folder, 'key')), ...linkFile(join(folder, 'list.json')) },
  );
  const stop = (exitCode: number) => {
    isStopping = true;
    pcs.stop();
    void runHost.close().finally(() => process.exit(exitCode));
  };
  const end = (reason: string) => {
    say(reason);
    stop(1);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.once(signal, () => {
      stop(0);
    });
  const isLinked = pcs.list.pcs.length > 0 && !pcs.isRemoved;
  if (link && !isLinked) {
    say('Linking…');
    await pcs.join(link, () => {
      end('This link is for a computer. Make one for a worker and use that.');
    });
  } else if (!isLinked) throw new Stop(`${name} is not linked yet. ${MAKE_LINK}`);
  else if (link) say(`${name} is already linked, so this link was not used.`);
  const computers = pcs.list.pcs.map((pc) => pc.name).join(', ');
  say(`${name} is ready for ${computers}. Keep this running. Ctrl+C stops it.`);
}

async function leave(): Promise<void> {
  await lockFolder();
  await rm(join(folder, 'key'), { force: true });
  // Also ends a command that a crash left running in them.
  await openRunHost().deleteCopies();
  for (const name of ['list.json', 'runs', 'lock'])
    await rm(join(folder, name), { recursive: true, force: true });
  // Stays when the user put something else in it.
  await rmdir(folder).catch(() => undefined);
  say(
    'This PC forgot your computers. Its key is deleted, and so are its copies of your projects. Remove it on your computers too.',
  );
}

async function main([command, link]: string[]): Promise<void> {
  if (command === 'serve') return serve(link);
  if (command === 'leave') {
    await leave();
    process.exit();
  }
  say(HELP);
  process.exitCode = command ? 1 : 0;
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(errMsg(error));
  process.exit(1);
});
