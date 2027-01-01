// npm run link -- <command>. Pretend PCs on this machine, for trying links out.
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

const HELP = `Two computers, mac and linux, and a worker, vm, on this machine with a local relay.

  npm run link -- up                       start them
  npm run link -- mac invite worker        make a link for a worker, or for a computer
  npm run link -- vm join <link>           join with it
  npm run link -- mac allow linux          let a computer in that waits
  npm run link -- mac pcs                  show the list
  npm run link -- mac ping vm              ask another PC for an answer
  npm run link -- mac control linux off    stop linux from controlling mac, or on
  npm run link -- mac remove linux         remove a PC, or turn a waiting one away
  npm run link -- vm leave                 make a PC forget all others
  npm run link -- down                     stop them and delete their data
  npm run link -- check                    go through all of it with fresh copies

Start with DELAY_MS=20 to hold every message 20 ms on its way in and out of the relay.`;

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
    stopCopies(folder);
    await startCopies(folder);
    console.log('mac, linux and vm are running. Next: npm run link -- mac invite worker');
    return true;
  }
  if (first === 'down') {
    console.log(
      stopCopies(folder) ? 'Stopped, and their data is deleted.' : 'Nothing was running.',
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
