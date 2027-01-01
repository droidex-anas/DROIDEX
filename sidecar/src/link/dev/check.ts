// Goes through everything a link must do and refuse, with its own copies.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { signIdentity } from '../../../../packages/remote/src/index.js';
import { REMOTE_DESKTOP_METHODS } from '../../../../packages/remote/src/application.js';
import { dialPc } from '../dialPc.js';
import { LinkStore, type LinkStorage } from '../linkStore.js';
import { MyPcs, readJoinLink } from '../myPcs.js';
import { linkBudget, type PcLink } from '../pcLink.js';
import { areRunning, ask, cutLines, messageOf, startCopies, stopCopies } from './copies.js';

/** Returns whether every step went as it should. */
export async function check(folder: string): Promise<boolean> {
  const stop = () => {
    stopCopies(folder);
    process.exit(1);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const steps = new Steps();
  try {
    const port = await startCopies(folder);
    await goThrough(steps, folder, `ws://127.0.0.1:${String(port)}`);
  } catch (error) {
    steps.report('the check could go on to its end', false, messageOf(error));
  } finally {
    stopCopies(folder);
  }
  steps.report('everything is stopped again', !areRunning(folder));
  console.log(steps.failed === 0 ? 'All good.' : `${String(steps.failed)} went wrong.`);
  return steps.failed === 0;
}

class Steps {
  failed = 0;
  report(what: string, ok: boolean, detail = ''): void {
    if (!ok) this.failed++;
    console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}${ok || !detail ? '' : `\n      ${detail}`}`);
  }
}

async function goThrough(steps: Steps, folder: string, relayUrl: string): Promise<void> {
  const run = (name: string, command: string, argument?: string) =>
    ask(folder, name, command, argument);
  const works = async (what: string, [name, command, argument]: Words, part = '') => {
    const { ok, text } = await run(name, command, argument);
    steps.report(what, ok && text.includes(part), text);
    return text;
  };
  const refused = async (what: string, [name, command, argument]: Words, part: string) => {
    const { ok, text } = await run(name, command, argument);
    steps.report(what, !ok && text.includes(part), text);
  };
  const soonSays = async (
    what: string,
    [name, command, argument]: Words,
    test: (text: string) => boolean,
  ) => {
    let text = '';
    const ok = await soon(async () => {
      ({ text } = await run(name, command, argument));
      return test(text);
    });
    steps.report(what, ok, text);
  };
  const answers = (text: string) => text.includes('answered');

  const workerLink = await works('mac makes a link for a worker', ['mac', 'invite', 'worker']);
  await works('vm joins with it at once, as a worker', ['vm', 'join', workerLink], 'as a worker');
  await refused('the same link does not work twice', ['linux', 'join', workerLink], 'already used');
  await refused('a worker can’t add PCs', ['vm', 'invite', 'worker'], 'is a worker');

  steps.report(
    'only its user can read vm’s key, which is in no other file',
    keyIsSafe(folder, 'vm'),
  );

  const computerLink = await works('mac makes a link for a computer', [
    'mac',
    'invite',
    'computer',
  ]);
  await works('linux uses it and has to wait', ['linux', 'join', computerLink], 'waits for Allow');
  await refused('linux can do nothing before Allow', ['linux', 'ping', 'mac'], 'no PC called');
  await works('mac allows linux', ['mac', 'allow', 'linux'], 'is linked');
  const both =
    (...names: string[]) =>
    (text: string) =>
      names.every((name) => text.includes(`\n${name}: `));
  await soonSays('mac lists linux and vm', ['mac', 'pcs'], both('linux', 'vm'));
  await soonSays('linux lists mac and vm too', ['linux', 'pcs'], both('mac', 'vm'));
  await soonSays('vm knows both computers', ['vm', 'pcs'], both('mac', 'linux'));

  await works(
    'inviting on linux warns to add on mac so all see each other',
    ['linux', 'invite', 'computer'],
    "PCs you added on mac won't see this one. To have them all see each other, add it on mac.",
  );
  await refused(
    'linux points to mac when asked to remove a PC from mac’s page',
    ['linux', 'remove', 'vm'],
    'Remove it on mac, where you added it.',
  );

  console.log(`      ${await works('mac reaches vm', ['mac', 'ping', 'vm'], 'answered')}`);
  await works('linux reaches vm, without mac between them', ['linux', 'ping', 'vm'], 'answered');
  await works('mac reaches linux', ['mac', 'ping', 'linux'], 'answered');
  await works('linux reaches mac', ['linux', 'ping', 'mac'], 'answered');
  await refused('mac does nothing that vm asks', ['vm', 'ping', 'mac'], 'is a worker');

  await works('mac turns linux’s control off', ['mac', 'control', 'linux off']);
  await refused('linux can’t control mac now', ['linux', 'ping', 'mac'], 'may not control');
  await works('mac still controls linux', ['mac', 'ping', 'linux'], 'answered');
  await works('mac turns it on again', ['mac', 'control', 'linux on']);
  await works('linux controls mac again', ['linux', 'ping', 'mac'], 'answered');

  cutLines(folder);
  await soonSays('mac reaches vm again after every line was cut', ['mac', 'ping', 'vm'], answers);
  await soonSays('so does linux reach mac', ['linux', 'ping', 'mac'], answers);

  await works('mac removes linux', ['mac', 'remove', 'linux'], 'is removed');
  await soonSays('linux cleared its list', ['linux', 'pcs'], (text) =>
    text.includes('No other PC'),
  );
  await refused('linux can’t reach mac any more', ['linux', 'ping', 'mac'], 'removed');
  await soonSays('vm heard of it', ['vm', 'pcs'], (text) => !text.includes('linux'));
  await refused('vm refuses linux too', ['linux', 'ping', 'vm'], 'removed');
  const again = await works('mac makes linux a new link', ['mac', 'invite', 'computer']);
  await works('linux can join again with it', ['linux', 'join', again], 'waits for Allow');
  await works('mac turns linux away', ['mac', 'remove', 'linux'], 'turned away');
  await refused('so linux can’t be allowed later', ['mac', 'allow', 'linux'], 'No computer called');

  const link = await works('mac makes a link for a modified computer', [
    'mac',
    'invite',
    'computer',
  ]);
  await tryModified(steps, { relayUrl, link, run });
}
type Words = [name: string, command: string, argument?: string];

interface Modified {
  relayUrl: string;
  link: string;
  run: (name: string, command: string, argument?: string) => Promise<{ text: string }>;
}

/** What someone could try who changed DROIDEX on their PC. */
async function tryModified(steps: Steps, { relayUrl, link, run }: Modified): Promise<void> {
  const mac = { id: readJoinLink(link).id, name: 'mac' };
  const nobody = await LinkStore.open(memory());
  const stranger = await dialAs(nobody, relayUrl, mac).catch(messageOf);
  steps.report('a stranger who knows mac’s address is refused', typeof stranger === 'string');

  const storage = memory();
  const other = await MyPcs.open({ relayUrl, name: 'other' }, storage);
  try {
    await other.join(link, () => void run('mac', 'allow', 'other'));
  } finally {
    other.stop();
  }
  const store = await LinkStore.open(storage);
  const first = await dialAs(store, relayUrl, mac);
  const call = {
    id: crypto.randomUUID(),
    method: 'ping',
    input: null,
    startId: first.startId,
    age: 0,
  };
  const answer = JSON.stringify(await first.call(call));
  first.close();
  const second = await dialAs(store, relayUrl, mac);
  steps.report(
    'a call sent again over a new link does not run again',
    JSON.stringify(await second.call(call)) === answer,
  );
  const late = { ...call, id: crypto.randomUUID(), startId: crypto.randomUUID() };
  const guess = await second.call(late).catch(messageOf);
  steps.report(
    'a call from before a restart is not run on a guess',
    typeof guess === 'string' && guess.includes('can’t tell'),
  );
  const answers = await Promise.all(
    REMOTE_DESKTOP_METHODS.map((method) =>
      second.call({ ...call, id: crypto.randomUUID(), method }).then(
        () => method,
        () => null,
      ),
    ),
  );
  steps.report(
    `none of the ${String(answers.length)} calls of a paired phone works over a link`,
    answers.every((method) => method === null),
    answers.filter(Boolean).join(', '),
  );

  await run('mac', 'remove', 'other');
  steps.report('removing it closes its open link', await soon(() => second.closed));
  const back = await dialAs(store, relayUrl, mac).catch(messageOf);
  steps.report(
    'it can’t come back without a new link',
    typeof back === 'string' && back.includes('not on the list'),
  );
}

function keyIsSafe(folder: string, name: string): boolean {
  const keyFile = join(folder, `${name}.key`);
  const { d } = z.object({ d: z.string() }).parse(JSON.parse(readFileSync(keyFile, 'utf8')));
  const isPrivate = (path: string) => (statSync(path).mode & 0o077) === 0;
  const others = readdirSync(folder).filter((file) => /\.(json|log)$/.test(file));
  return (
    isPrivate(folder) &&
    isPrivate(keyFile) &&
    others.every((file) => !readFileSync(join(folder, file), 'utf8').includes(d))
  );
}

function memory(): LinkStorage {
  const saved = new Map<string, string>();
  const load = (name: string) => () => Promise.resolve(saved.get(name) ?? null);
  const save = (name: string) => (text: string) => Promise.resolve(void saved.set(name, text));
  return {
    loadKey: load('key'),
    saveKey: save('key'),
    loadList: load('list'),
    saveList: save('list'),
  };
}

async function dialAs(
  store: LinkStore,
  relayUrl: string,
  to: { id: string; name: string },
): Promise<PcLink> {
  const { privateKey, publicKey: key } = store.identity;
  const startId = crypto.randomUUID();
  const { pipe, welcome } = await dialPc({
    relayUrl,
    to,
    budget: linkBudget(),
    signal: new AbortController().signal,
    hello: async (proof) => {
      const signature = await signIdentity(privateKey, proof);
      return { type: 'hello', key, name: 'other', signature, startId };
    },
  });
  return pipe.attach(to.id, welcome.startId, {
    answer: ({ id, method }) =>
      Promise.resolve({
        type: 'answer',
        id,
        ok: true,
        value: method === 'list.page' ? [] : null,
      }),
    refused: () => undefined,
  });
}

/** PCs tell each other in the background, which takes a moment. */
async function soon(test: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let tries = 0; tries < 50; tries++) {
    if (await test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}
