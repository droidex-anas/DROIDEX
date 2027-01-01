// npm run link -- <command>. Copies of DROIDEX on this machine, for trying links out.
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check } from './check.js';
import { areRunning, ask, startCopies, stopCopies } from './copies.js';

// Each checkout has its own copies.
const checkout = createHash('sha256')
  .update(import.meta.dirname)
  .digest('hex')
  .slice(0, 8);
const folder = join(tmpdir(), `droidex-link-${checkout}`);

const HELP = `Two engines, mac and linux, and the built worker, vm, on this machine with a local relay.
Each has its own data and home folder. None touches your own DROIDEX.

  npm run link -- up                       start and link them
  npm run link -- mac invite worker        make a link for a worker, or for a computer
  npm run link -- vm serve <link>          start the worker with it, or again without it
  npm run link -- linux join <link>        join with a link for a computer
  npm run link -- mac allow linux          let a computer in that waits
  npm run link -- mac pcs                  show the list, and who was on when last asked
  npm run link -- mac ping vm              ask another PC for an answer
  npm run link -- mac control linux off    stop linux from controlling mac, or on
  npm run link -- mac remove linux         remove a PC, or turn a waiting one away
  npm run link -- mac run vm <folder> <command>   run a command there, as run_on does in a chat
  npm run link -- mac chat claude <folder> <message>   start a chat (or codex, droid)
  npm run link -- mac ids                  show its user ID and PC ID
  npm run link -- vm kill                  end the worker as a crash would
  npm run link -- linux leave              make a PC forget all others
  npm run link -- down                     stop them and delete their data
  npm run link -- check                    go through all of it with fresh copies

Start with LOGINS=1 to let chats use your own sign-ins: mac and linux then get your home folder
and PATH, but still their own DROIDEX data.
Start with DELAY_MS=20 to hold every message 20 ms on its way in and out of the relay.`;

/** Links them as a user would, and shows each step. */
async function linkCopies(): Promise<void> {
  const step = async (name: string, command: string, argument: string) => {
    const { ok, text } = await ask(folder, name, command, argument);
    if (!ok) throw new Error(text);
    console.log(`${name} ${command}: ${text}`);
    return text;
  };
  await step('linux', 'join', await step('mac', 'invite', 'computer'));
  await step('mac', 'allow', 'linux');
  await step('vm', 'serve', await step('mac', 'invite', 'worker'));
  await step('mac', 'ping', 'linux');
  await step('mac', 'ping', 'vm');
  console.log('Stop and delete them with: npm run link -- down');
}

async function main([first, second = 'pcs', ...rest]: string[]): Promise<boolean> {
  if (!first || first === 'help') {
    console.log(HELP);
    return true;
  }
  if (first === 'check') return check(`${folder}-check-${String(process.pid)}`);
  if (first === 'up') {
    if (areRunning(folder))
      throw new Error('They are already running. Stop them with: npm run link -- down');
    // What a crash left behind would keep them from starting.
    await stopCopies(folder);
    await startCopies(folder);
    await linkCopies();
    return true;
  }
  if (first === 'down') {
    console.log(
      (await stopCopies(folder)) ? 'Stopped, and their data is deleted.' : 'Nothing was running.',
    );
    return true;
  }
  const answer = await ask(folder, first, second, rest.join(' '));
  if (answer.ok) console.log(answer.text);
  else console.error(answer.text);
  return answer.ok;
}

try {
  process.exitCode = (await main(process.argv.slice(2))) ? 0 : 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
