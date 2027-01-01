// One computer without its window: the real supervisor from electron/ with the real
// engine under it. It takes the window's requests as commands on a socket in its folder:
// node computer.ts <name> <folder of all copies>
import { fork, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import Module, { createRequire } from 'node:module';
import { join } from 'node:path';
import { z } from 'zod';
import { pcKindSchema } from '@droidex/protocol/wire';
import type { YourPcs, YourPcsAnswers, YourPcsReply, YourPcsRequest } from '@droidex/protocol/wire';
import { errMsg } from '../../errors.js';
import { chat } from './chat.js';
import { createCounting } from './counting.js';

const [name = '', folder = ''] = process.argv.slice(2);
const profile = join(folder, name, 'data');
const here = (file: string) => join(import.meta.dirname, file);
const root = join(import.meta.dirname, '../../../..');

// Stands in for the system keychain, which a copy must not touch.
const fromElectron = createRequire(join(root, 'electron/sidecar.cjs'));
const electron = fromElectron.resolve('electron');
fromElectron.cache[electron] = Object.assign(new Module(electron), {
  loaded: true,
  exports: {
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (text: string) => Buffer.from(Buffer.from(text).toString('base64')),
      decryptString: (bytes: Buffer) => Buffer.from(bytes.toString(), 'base64').toString(),
    },
  },
});

interface Supervisor {
  start: () => Promise<{ port: number; token: string }>;
  stop: () => Promise<void>;
  askYourPcs: (request: YourPcsRequest) => Promise<YourPcsReply>;
}
const { createSidecarSupervisor } = fromElectron('./sidecar.cjs') as {
  createSidecarSupervisor: (options: object) => Supervisor;
};

let engine: ChildProcess | undefined;
const pushes = new EventEmitter<{ state: [YourPcs] }>();
const counting = createCounting(fromElectron, profile);
const supervisor = createSidecarSupervisor({
  entryPath: () => join(root, 'sidecar/src/index.ts'),
  // tsx takes the paths to the packages from the tsconfig.json here.
  cwd: () => join(root, 'sidecar'),
  userData: () => profile,
  historyDir: () => join(profile, 'history'),
  onMessage: counting.answer,
  onYourPcs: (state: YourPcs) => pushes.emit('state', state),
  // The folder tells its process apart, so that `down` finds it.
  spawnProcess: (entry: string, options: { cwd: string; env: NodeJS.ProcessEnv }) =>
    (engine = fork(entry, [folder], {
      ...options,
      execArgv: ['tsx', ...['copyName.mjs', 'engineRuns.ts'].map(here)].flatMap((file) => [
        '--import',
        file,
      ]),
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })),
});
process.once('SIGTERM', () => {
  void supervisor.stop().then(() => process.exit());
});

async function ask<R extends YourPcsRequest>(request: R): Promise<YourPcsAnswers[R['type']]> {
  const reply = (await supervisor.askYourPcs(request)) as YourPcsReply<YourPcsAnswers[R['type']]>;
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}
const stateNow = () => ask({ type: 'state' });
const run = (command: string) => `npm run link -- ${command}`;

const commands: Partial<Record<string, (argument: string) => Promise<string>>> = {
  pcs: async () => describe(await stateNow()),
  invite: async (kind) => {
    const parsed = pcKindSchema.safeParse(kind);
    if (!parsed.success)
      throw new Error(`Say which kind: ${run(`${name} invite worker`)} or computer.`);
    const { link, note } = await ask({ type: 'invite', kind: parsed.data });
    return note ? `${link}\n${note}` : link;
  },
  join: joinWith,
  allow: async (target) => {
    const { untold } = await ask({ type: 'allow', id: await find(target, 'waiting') });
    return `${target} is linked and can control ${name}.${learnLater(untold)}`;
  },
  remove: async (target) => {
    const { waiting } = await stateNow();
    const isWaiting = waiting.some((pc) => pc.name === target);
    const id = await find(target, isWaiting ? 'waiting' : 'pcs');
    const { untold, linkedThere } = await ask({ type: 'remove', id });
    if (isWaiting) return `${target} was turned away.`;
    const gone =
      linkedThere.length > 0
        ? ` Gone with it, but still linked there: ${linkedThere.join(', ')}.`
        : '';
    const others = untold.filter((pc) => pc !== target);
    const later = others.length < untold.length ? ' It can’t be reached and learns it later.' : '';
    return `${target} is removed.${later}${gone}${learnLater(others)}`;
  },
  control: async (words) => {
    const [, target = '', value] = /^(.*) (on|off)$/.exec(words) ?? [];
    if (!value) throw new Error(`Say on or off: ${run(`${name} control linux off`)}`);
    const allowed = value === 'on';
    await ask({ type: 'control', id: await find(target, 'pcs'), allowed });
    return `${target} ${allowed ? 'can control' : 'can no longer control'} ${name}.`;
  },
  ping: async (target) => {
    const { ms } = await ask({ type: 'ping', id: await find(target, 'pcs') });
    return `${target} answered in ${String(ms)} ms.`;
  },
  ...counting.commands,
  run: runOn,
  chat: async (words) =>
    chat(await supervisor.start(), words, join(folder, `${name}-chat-${String(Date.now())}.md`)),
  leave: async () => {
    await ask({ type: 'leave' });
    return `${name} forgot every PC and its key is deleted. Remove it on the others too.`;
  },
};

/** What run_on does in a chat, without the chat. */
async function runOn(words: string): Promise<string> {
  const [, pc, cwd, command] = /^(\S+) (\S+) (.+)$/s.exec(words) ?? [];
  if (!command || !engine) throw new Error(`Say: ${run(`${name} run vm <folder> <command>`)}`);
  const id = crypto.randomUUID();
  const ran = new Promise<unknown>((resolve) => {
    const listen = (message: unknown) => {
      if ((message as { id?: string }).id !== id) return;
      engine?.off('message', listen);
      resolve(message);
    };
    engine?.on('message', listen);
  });
  engine.send({ type: 'copy.run', id, pc, folder: cwd, command });
  const { ok, text } = ranSchema.parse(await ran);
  if (!ok) throw new Error(text);
  return text;
}
const ranSchema = z.object({ ok: z.boolean(), text: z.string() });

async function find(target: string, where: 'pcs' | 'waiting'): Promise<string> {
  const listed = (await stateNow())[where];
  const found = listed.find((pc) => pc.name === target);
  if (found) return found.id;
  const names = listed.map((pc) => pc.name).join(', ') || 'nobody';
  const place = where === 'pcs' ? `on ${name}’s list` : `waiting for Allow on ${name}`;
  throw new Error(`There is no PC called “${target}” ${place}. There is: ${names}.`);
}

function learnLater(untold: string[]): string {
  return untold.length > 0 ? ` ${untold.join(', ')} can’t be reached and learns it later.` : '';
}

function describe(state: YourPcs): string {
  const lines = state.pcs.map((pc) => {
    const known = pc.isOn ? 'on' : 'off';
    const isOn = pc.isOn === null ? 'not asked yet' : known;
    return `${pc.name}: ${pc.kind}, ${isOn}, ${pc.canControl ? 'can control' : 'can’t control'} ${name}`;
  });
  for (const pc of state.waiting)
    lines.push(`${pc.name}: wants to join. To let it in: ${run(`${name} allow ${pc.name}`)}`);
  if (lines.length === 0) lines.push('No other PC is linked yet.');
  if (state.joining === 'waiting') lines.push(`${name} waits for Allow on the other computer.`);
  if (state.isRemoved) lines.push(`${name} was removed. It needs a new link.`);
  if (state.problem) lines.push(state.problem);
  return [`${name}: this ${state.kind}`, ...lines].join('\n');
}

/** Returns as soon as this PC has joined or waits for Allow. */
async function joinWith(link: string): Promise<string> {
  const waiting = new Promise<string>((resolve) => {
    const look = (state: YourPcs) => {
      if (state.joining !== 'waiting') return;
      pushes.off('state', look);
      resolve(`${name} waits for Allow. To let it in: ${run(`mac allow ${name}`)}`);
    };
    pushes.on('state', look);
  });
  const joined = ask({ type: 'join', link }).then(
    (other) => `${name} is linked with ${other.name} as a ${other.kind}.`,
  );
  return Promise.race([joined, waiting]);
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://pc');
  const command = commands[url.pathname.slice(1)];
  const answer = async () => {
    if (!command)
      throw new Error(`A computer knows these commands: ${Object.keys(commands).join(', ')}.`);
    return command(url.searchParams.get('argument') ?? '');
  };
  answer().then(
    (text) => response.end(text),
    (error: unknown) => response.writeHead(400).end(errMsg(error)),
  );
});
await supervisor.start();
server.listen(join(folder, `${name}.sock`), () => process.send?.({ ready: true }));
