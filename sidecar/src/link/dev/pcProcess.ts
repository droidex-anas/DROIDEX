// One pretend PC: its own process, key and list. It takes commands on a socket
// in its folder: node pcProcess.ts <name> <relay port> <folder of all copies>
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pcKindSchema } from '@droidex/protocol/wire';
import { writeFileAtomically } from '../../projects/atomicWrite.js';
import { MyPcs } from '../myPcs.js';
import type { ListedPc } from '../pcList.js';
import { messageOf } from './copies.js';

const [name = '', port = '', folder = ''] = process.argv.slice(2);
const load = (file: string) =>
  readFile(join(folder, file), 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
// Files only this user can read, in a folder only this user can open.
const save = (file: string, text: string) => writeFileAtomically(join(folder, file), text);
const pcs = await MyPcs.open(
  { name, relayUrl: `ws://127.0.0.1:${port}` },
  {
    loadKey: () => load(`${name}.key`),
    saveKey: (secret) => save(`${name}.key`, secret),
    loadList: () => load(`${name}.json`),
    saveList: (text) => save(`${name}.json`, text),
  },
);
/** What became of a join that waits for Allow. */
let joining = '';

const run = (command: string) => `npm run link -- ${command}`;

const commands: Partial<Record<string, (argument: string) => Promise<string> | string>> = {
  pcs: listPcs,
  invite: async (kind) => {
    const parsed = pcKindSchema.safeParse(kind);
    if (!parsed.success)
      throw new Error(`Say which kind: ${run(`${name} invite worker`)} or computer.`);
    const { link, note } = await pcs.invite(parsed.data);
    return note ? `${link}\n${note}` : link;
  },
  join: joinWith,
  allow: async (target) => {
    const asking = pcs.waiting.find((pc) => pc.name === target);
    if (!asking) throw new Error(`No computer called “${target}” waits for Allow on ${name}.`);
    const untold = await pcs.allow(asking.id);
    return `${target} is linked and can control ${name}.${learnLater(untold)}`;
  },
  remove: async (target) => {
    const asking = pcs.waiting.find((pc) => pc.name === target);
    const { untold, linkedThere } = await pcs.remove(asking?.id ?? find(target).id);
    if (asking) return `${target} was turned away.`;
    const gone =
      linkedThere.length > 0
        ? ` ${linkedThere.join(', ')} came through it and left too, and still obey it.`
        : '';
    return `${target} is removed.${gone}${learnLater(untold)}`;
  },
  leave: async () => {
    await pcs.leave();
    return `${name} forgot every PC and has a new key. Remove it on the others too.`;
  },
  control: async (words) => {
    const [, target = '', value] = /^(.*) (on|off)$/.exec(words) ?? [];
    if (!value) throw new Error(`Say on or off: ${run(`${name} control linux off`)}`);
    await pcs.list.setMayControl(find(target).id, value === 'on');
    return value === 'on'
      ? `${target} can control ${name} again.`
      : `${target} can no longer control ${name}. What already runs will finish.`;
  },
  ping: async (target) => {
    const { id } = find(target);
    // The first one may have to open the link, so the second is timed. The pause is
    // because the tunnel gathers what follows within 50 ms into one packet.
    await pcs.call(id, 'ping', null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const start = performance.now();
    await pcs.call(id, 'ping', null);
    return `${target} answered in ${String(Math.round(performance.now() - start))} ms.`;
  },
};

function find(target: string): ListedPc {
  const found = pcs.list.pcs.find((pc) => pc.name === target);
  if (found) return found;
  if (pcs.isRemoved && pcs.list.pcs.length === 0)
    throw new Error(`${name} was removed from the list.`);
  const names = pcs.list.pcs.map((pc) => pc.name).join(', ') || 'no other PC yet';
  throw new Error(`${name} has no PC called “${target}” on its list. It has: ${names}.`);
}

function learnLater(untold: string[]): string {
  return untold.length > 0 ? ` ${untold.join(', ')} can’t be reached and learns it later.` : '';
}

function listPcs(): string {
  const describe = (pc: ListedPc) => {
    const ownLabel = pcs.list.isParent(pc.id) ? 'parent' : `added on ${name}`;
    const where = pc.via ? `from ${pc.via}` : ownLabel;
    const control = pcs.list.mayControl(pc.id) ? 'can control' : 'can’t control';
    return `${pc.name}: ${pc.kind}, ${where}, ${control} ${name}`;
  };
  const waiting = pcs.waiting.map(
    (pc) => `${pc.name}: wants to join. To let it in: ${run(`${name} allow ${pc.name}`)}`,
  );
  const others = [...pcs.list.pcs.map(describe), ...waiting];
  if (others.length === 0) others.push('No other PC is linked yet.');
  return [`${name}: this ${pcs.kind}`, ...others, ...(joining ? [joining] : [])].join('\n');
}

/** Returns as soon as this PC has joined or waits for Allow. */
function joinWith(link: string): Promise<string> {
  return new Promise((resolve, reject) => {
    joining = '';
    pcs
      .join(link, () => {
        joining = `${name} waits for Allow on the computer that made the link.`;
        resolve(`${joining} To let it in there: ${run(`mac allow ${name}`)}`);
      })
      .then(
        (inviter) => {
          joining = '';
          resolve(`${name} is linked with ${inviter.name} as a ${inviter.kind}.`);
        },
        (error: unknown) => {
          joining = `${name} did not join. ${messageOf(error)}`;
          reject(error instanceof Error ? error : new Error(messageOf(error)));
        },
      );
  });
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://pc');
  const command = commands[url.pathname.slice(1)];
  const answer = async () => {
    if (!command)
      throw new Error(`A PC knows these commands: ${Object.keys(commands).join(', ')}.`);
    return command(url.searchParams.get('argument') ?? '');
  };
  answer().then(
    (text) => response.end(text),
    (error: unknown) => response.writeHead(400).end(messageOf(error)),
  );
});
server.listen(join(folder, `${name}.sock`), () => process.send?.({ ready: true }));
