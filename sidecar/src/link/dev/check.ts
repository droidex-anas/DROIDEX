// Goes through everything a link must do and refuse, with its own copies.
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { errMsg } from '../../errors.js';
import { createWorkerLinkKeyStore } from '../../linkKeyStore.js';
import { signIdentity } from '../../../../packages/remote/src/index.js';
import { REMOTE_DESKTOP_METHODS } from '../../../../packages/remote/src/application.js';
import { dialPc } from '../dialPc.js';
import { linkFile } from '../linkFile.js';
import { LinkStore, type LinkStorage } from '../linkStore.js';
import { MyPcs, readJoinLink } from '../myPcs.js';
import { linkBudget, type PcLink } from '../pcLink.js';
import { UserCheck } from './checkUser.js';
import { areRunning, ask, cutLines, startCopies, stopCopies } from './copies.js';
import { soon, Steps } from './steps.js';

/** Returns whether every step went as it should. */
export async function check(folder: string): Promise<boolean> {
  const stop = () => {
    void stopCopies(folder).then(() => process.exit(1));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const steps = new Steps();
  const user = new UserCheck(steps, folder);
  try {
    await user.listen();
    const port = await startCopies(folder);
    await goThrough(steps, folder, `ws://127.0.0.1:${String(port)}`, user);
  } catch (error) {
    steps.report('the check could go on to its end', false, errMsg(error));
  } finally {
    user.close();
    await stopCopies(folder);
  }
  steps.report('everything is stopped again', !areRunning(folder));
  console.log(steps.failed === 0 ? 'All good.' : `${String(steps.failed)} went wrong.`);
  return steps.failed === 0;
}

async function goThrough(
  steps: Steps,
  folder: string,
  relayUrl: string,
  user: UserCheck,
): Promise<void> {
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
  const isOn =
    (...names: string[]) =>
    (text: string) =>
      names.every((name) => new RegExp(`^${name}: \\w+, on`, 'm').test(text));

  await works('mac has no links yet', ['mac', 'pcs'], 'No other PC is linked yet');
  await delay(2000);
  steps.report(
    'so neither engine has asked the relay for anything',
    readFileSync(join(folder, 'relay.log'), 'utf8') === '',
  );
  steps.report('and neither has made a key', !existsSync(join(folder, 'mac/data/link-key.bin')));

  const workerLink = await works('mac makes a link for a worker', ['mac', 'invite', 'worker']);
  await works('vm joins with it at once', ['vm', 'serve', workerLink], 'vm is ready for mac');
  await refused('a second one on the same data stops', ['vm', 'serve'], 'already runs');
  await refused('the same link does not work twice', ['linux', 'join', workerLink], 'already used');
  steps.report(
    'only its user can read vm’s key, which is in no other file',
    keyIsSafe(folder, join(folder, 'vm/data/droidex-worker/key')),
  );

  const computerLink = await works('mac makes a link for a computer', [
    'mac',
    'invite',
    'computer',
  ]);
  await works('linux uses it and has to wait', ['linux', 'join', computerLink], 'waits for Allow');
  await refused('linux can do nothing before Allow', ['linux', 'ping', 'mac'], 'no PC called');
  await user.beforeAllow();
  await works('mac allows linux', ['mac', 'allow', 'linux'], 'is linked');
  await soonSays('mac lists linux and vm as on', ['mac', 'pcs'], isOn('linux', 'vm'));
  await soonSays('linux lists mac and vm as on', ['linux', 'pcs'], isOn('mac', 'vm'));

  await user.whileLinked();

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
  await refusesWorker(steps, folder, relayUrl, readJoinLink(workerLink).id);

  const project = makeProject(folder);
  const passing = await works(
    'mac runs a passing command on vm, with unsaved work',
    ['mac', 'run', `vm ${project} node app.test.js`],
    '"exitCode":0,"durationMs"',
  );
  steps.report('and gets its output', passing.includes('ok on vm'), passing);
  const failing = await works(
    'a failing command comes back with its exit code',
    ['mac', 'run', `vm ${project} node app.test.js fail`],
    '"exitCode":3',
  );
  steps.report('and with its output', failing.includes('failed on vm'), failing);

  const [begun, goOn] = [join(folder, 'begun'), join(folder, 'go-on')];
  const command = `touch ${begun}; until [ -e ${goOn} ]; do sleep 0.1; done; echo it finished`;
  const accepted = ask(folder, 'linux', 'run', `mac ${project} ${command}`);
  await soon(() => existsSync(begun));
  await works('mac turns linux’s control off', ['mac', 'control', 'linux off']);
  await refused('linux can’t control mac now', ['linux', 'ping', 'mac'], 'may not control');
  await works(
    'nor run a command there, and hears why',
    ['linux', 'run', `mac ${project} true`],
    'may not control',
  );
  writeFileSync(goOn, '');
  const { text } = await accepted;
  steps.report('what linux already ran there finishes', text.includes('"tail":"it fin'), text);
  await works('mac still controls linux', ['mac', 'ping', 'linux'], 'answered');
  await works('mac turns it on again', ['mac', 'control', 'linux on']);
  await works('linux controls mac again', ['linux', 'ping', 'mac'], 'answered');

  cutLines(folder);
  await soonSays('mac reaches vm again after every line was cut', ['mac', 'ping', 'vm'], answers);
  await soonSays('so does linux reach mac', ['linux', 'ping', 'mac'], answers);

  await works('vm is killed', ['vm', 'kill']);
  await soonSays('mac sees that it is off', ['mac', 'pcs'], (text) =>
    text.includes('vm: worker, off'),
  );
  await works('started again without a link, vm goes on', ['vm', 'serve'], 'vm is ready for');
  await soonSays('mac reaches it', ['mac', 'ping', 'vm'], answers);

  const copies = (data: string) => globSync(join(folder, data, 'copies/*')).length;
  const hadCopies = copies('vm/data/droidex-worker') > 0 && copies('mac/data/link') > 0;
  const endsOnVm = await startLongRun(folder, project);
  await works('mac removes linux', ['mac', 'remove', 'linux'], 'is removed');
  steps.report('which ends what linux still ran on vm', await endsOnVm());
  await soonSays('linux cleared its list', ['linux', 'pcs'], (text) =>
    text.includes('No other PC'),
  );
  await user.afterRemoval();
  steps.report(
    'mac, now linked only with a worker, deletes its project copies',
    hadCopies && (await soon(() => !existsSync(join(folder, 'mac/data/link/copies')))),
  );
  const again = await works('mac makes linux a new link', ['mac', 'invite', 'computer']);
  await works('linux can join again with it', ['linux', 'join', again], 'waits for Allow');
  await works('mac turns linux away', ['mac', 'remove', 'linux'], 'turned away');
  await refused('so linux can’t be allowed later', ['mac', 'allow', 'linux'], 'no PC called');

  await works('mac removes vm', ['mac', 'remove', 'vm'], 'is removed');
  await soonSays('vm says so and ends', ['vm', 'serve'], (text) => text.includes('not linked'));
  await works('vm leaves', ['vm', 'leave'], 'Its key is deleted');
  steps.report(
    'and nothing of its links is left, nor a project copy',
    hadCopies && !existsSync(join(folder, 'vm/data/droidex-worker')),
  );

  const link = await works('mac makes a link for a modified computer', [
    'mac',
    'invite',
    'computer',
  ]);
  await tryModified(steps, folder, relayUrl, link);
}
type Words = [name: string, command: string, argument?: string];

/** What someone could try who changed DROIDEX on their PC. */
async function tryModified(
  steps: Steps,
  folder: string,
  relayUrl: string,
  link: string,
): Promise<void> {
  const mac = { id: readJoinLink(link).id, name: 'mac' };
  const nobody = await LinkStore.open(memory());
  const stranger = await dialAs(nobody, relayUrl, mac).catch(errMsg);
  steps.report('a stranger who knows mac’s address is refused', typeof stranger === 'string');

  const storage = memory();
  const other = await MyPcs.open({ relayUrl, name: 'other' }, storage);
  try {
    await other.join(link, () => void ask(folder, 'mac', 'allow', 'other'));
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
  const guess = await second.call(late).catch(errMsg);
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

  await ask(folder, 'mac', 'remove', 'other');
  steps.report('removing it closes its open link', await soon(() => second.closed));
  const back = await dialAs(store, relayUrl, mac).catch(errMsg);
  steps.report(
    'it can’t come back without a new link',
    typeof back === 'string' && back.includes('not on the list'),
  );
}

/** A project with one saved and one unsaved file. */
function makeProject(folder: string): string {
  const project = join(folder, 'project');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', project, '-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args]);
  mkdirSync(project);
  git('init', '--quiet');
  writeFileSync(
    join(project, 'app.test.js'),
    `const place = require('./unsaved.js');
if (process.argv[2]) { console.error('failed on ' + place); process.exit(3); }
console.log('ok on ' + place);`,
  );
  git('add', '.');
  git('commit', '--quiet', '--no-gpg-sign', '-m', 'start');
  writeFileSync(join(project, 'unsaved.js'), 'module.exports = process.env.COPY_NAME;');
  return project;
}

function keyIsSafe(folder: string, keyFile: string): boolean {
  const { d } = z.object({ d: z.string() }).parse(JSON.parse(readFileSync(keyFile, 'utf8')));
  const isPrivate = (path: string) => (statSync(path).mode & 0o077) === 0;
  const others = globSync('**/*.{json,log,port}', { cwd: folder });
  return (
    isPrivate(dirname(keyFile)) &&
    isPrivate(keyFile) &&
    others.length > 3 &&
    others.every((file) => !readFileSync(join(folder, file), 'utf8').includes(d))
  );
}

/** Dials mac with vm's own key, as a worker could whose DROIDEX was changed. */
async function refusesWorker(
  steps: Steps,
  folder: string,
  relayUrl: string,
  macId: string,
): Promise<void> {
  const data = join(folder, 'vm/data/droidex-worker');
  const vm = await LinkStore.open({
    ...createWorkerLinkKeyStore(join(data, 'key')),
    ...linkFile(join(data, 'list.json')),
  });
  const link = await dialAs(vm, relayUrl, { id: macId, name: 'mac' });
  for (const method of ['ping', 'run.start']) {
    const call = { id: crypto.randomUUID(), method, input: null, startId: link.startId, age: 0 };
    const answer = await link.call(call).catch(errMsg);
    steps.report(
      `mac refuses vm’s own ${method}`,
      typeof answer === 'string' && answer.includes('is a worker'),
      JSON.stringify(answer),
    );
  }
  link.close();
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

/** Lets linux run something on a PC that goes on for long, and returns whether it ends. */
async function startLongRun(folder: string, project: string): Promise<() => Promise<boolean>> {
  const ticks = join(folder, 'vm.ticks');
  const command = `while true; do echo >> ${ticks}; sleep 0.1; done`;
  void ask(folder, 'linux', 'run', `vm ${project} ${command}`);
  const count = () => (existsSync(ticks) ? statSync(ticks).size : 0);
  if (!(await soon(() => count() > 0))) throw new Error('The long run did not start on vm.');
  return () =>
    soon(async () => {
      const before = count();
      await delay(500);
      return count() === before;
    });
}
