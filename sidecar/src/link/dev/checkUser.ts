// Goes through what linked PCs count as, with a stand-in for PostHog and Sentry here.
import { once } from 'node:events';
import { globSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { z } from 'zod';
import { soon, type Steps } from './check.js';
import { ask } from './copies.js';

const activeSchema = z.object({
  distinct_id: z.string(),
  properties: z.object({ pc_id: z.string(), linked_pcs: z.number() }),
});
const bugSchema = z.object({
  event_id: z.string(),
  user: z.object({ id: z.string() }),
  tags: z.object({ pc_id: z.string().optional() }),
});

interface Ids {
  user: string;
  pc: string;
}

interface Sent extends Ids {
  kind: 'active' | 'bug';
  linkedPcs?: number;
}

export class UserCheck {
  private readonly sent: Sent[] = [];
  private readonly server = createServer((request, response) => {
    void text(request).then((body) => {
      if (request.url?.startsWith('/i/v0/e/')) {
        const { distinct_id: user, properties } = activeSchema.parse(JSON.parse(body));
        const { pc_id: pc, linked_pcs: linkedPcs } = properties;
        this.sent.push({ kind: 'active', user, pc, linkedPcs });
        response.end('{}');
        return;
      }
      const bug = bugSchema.parse(JSON.parse(body.split('\n')[2] ?? ''));
      this.sent.push({ kind: 'bug', user: bug.user.id, pc: bug.tags.pc_id ?? 'none' });
      response.end(JSON.stringify({ id: bug.event_id }));
    });
  });
  private before = new Map<string, Ids>();

  constructor(
    private readonly steps: Steps,
    private readonly folder: string,
  ) {}

  /** The copies started after this report here. */
  async listen(): Promise<void> {
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    const { port } = this.server.address() as AddressInfo;
    process.env.COUNT_URL = `http://127.0.0.1:${String(port)}`;
  }

  close(): void {
    this.server.close();
  }

  /** Lets a PC report, and returns what arrived. */
  private async report(name: string, kind: Sent['kind'] = 'active'): Promise<Sent | undefined> {
    const from = this.sent.length;
    await ask(this.folder, name, kind);
    return this.sent[from];
  }

  private async ids(name: string): Promise<Ids> {
    const { text: said } = await ask(this.folder, name, 'ids');
    const [, user = '', pc = ''] = /^user (\S+) pc (\S+)$/.exec(said) ?? [];
    return { user, pc };
  }

  private async bothCountAs(what: string, test: (mac: Ids, linux: Ids) => boolean) {
    let seen = '';
    const ok = await soon(async () => {
      const [mac, linux] = await Promise.all([this.ids('mac'), this.ids('linux')]);
      seen = JSON.stringify({ mac, linux });
      return mac.user === linux.user && mac.pc !== linux.pc && test(mac, linux);
    });
    this.steps.report(what, ok, seen);
    return { mac: await this.ids('mac'), linux: await this.ids('linux') };
  }

  /** While linux has used a link and waits. */
  async beforeAllow(): Promise<void> {
    const mac = await this.report('mac');
    const linux = await this.report('linux');
    this.steps.report('mac counts on its own', mac?.linkedPcs === 1, JSON.stringify(mac));
    this.steps.report('linux sends nothing that counts while it joins', linux === undefined);
  }

  async whileLinked(): Promise<void> {
    const { steps } = this;
    const own = (await this.ids('mac')).user;
    const first = await this.bothCountAs('linux takes mac’s user ID', (mac) => mac.user === own);
    const [mac, linux] = [await this.report('mac'), await this.report('linux')];
    steps.report(
      'both report one user ID, two PC IDs and two linked PCs',
      mac?.user === own &&
        linux?.user === own &&
        mac.pc !== linux.pc &&
        mac.linkedPcs === 2 &&
        linux.linkedPcs === 2,
      JSON.stringify({ mac, linux }),
    );
    console.log(`      mac   ${JSON.stringify(mac)}\n      linux ${JSON.stringify(linux)}`);
    const bug = await this.report('linux', 'bug');
    steps.report(
      'a bug report from linux carries both IDs',
      bug?.user === own && bug.pc === linux?.pc,
      JSON.stringify(bug),
    );
    console.log(`      linux ${JSON.stringify(bug)}`);

    const files = globSync(join(this.folder, 'vm/**/*'), { withFileTypes: true }).filter(
      (file) => file.isFile() && file.name !== 'worker.mjs',
    );
    const isKnown = files.some((file) =>
      readFileSync(join(file.parentPath, file.name), 'latin1').includes(own),
    );
    steps.report('vm has the user ID in no file', files.length > 0 && !isKnown);

    await ask(this.folder, 'linux', 'newid');
    const second = await this.bothCountAs(
      'a new ID on linux is the new one on both, with new PC IDs',
      (now, other) => now.user !== own && now.pc !== first.mac.pc && other.pc !== first.linux.pc,
    );
    await ask(this.folder, 'linux', 'counting', 'off');
    const isOff = await soon(async () => (await this.ids('mac')).user !== second.mac.user);
    const none = [await this.report('mac'), await this.report('linux')];
    steps.report(
      'counting that goes off on linux goes off on mac',
      isOff && none.every((sent) => sent === undefined),
      JSON.stringify(none),
    );
    await ask(this.folder, 'mac', 'counting', 'on');
    await this.bothCountAs(
      'turned on again on mac, both count under one new user ID',
      (now) => now.user !== 'null' && now.user !== second.mac.user,
    );
    await soon(async () => (await this.report('linux')) !== undefined);
    this.before = new Map([
      ['mac', await this.ids('mac')],
      ['linux', await this.ids('linux')],
    ]);
  }

  async afterRemoval(): Promise<void> {
    await soon(async () => (await this.ids('linux')).user !== this.before.get('linux')?.user);
    const [mac, linux] = [await this.report('mac'), await this.report('linux')];
    const [macBefore, linuxBefore] = [this.before.get('mac'), this.before.get('linux')];
    this.steps.report(
      'removed, linux reports a new user ID, a new PC ID and no linked PC',
      linux !== undefined &&
        linux.user !== linuxBefore?.user &&
        linux.pc !== linuxBefore?.pc &&
        linux.linkedPcs === 0,
      JSON.stringify(linux),
    );
    this.steps.report(
      'and mac goes on under its own, with one linked PC',
      mac?.user === macBefore?.user && mac?.pc === macBefore?.pc && mac?.linkedPcs === 1,
      JSON.stringify(mac),
    );
    console.log(`      mac   ${JSON.stringify(mac)}\n      linux ${JSON.stringify(linux)}`);
  }
}
