import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { BotRuntime } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import { homeToolHandlers } from './botTools.js';
import type { ChildStartInput } from './childLaunch.js';
import { fixture } from './childLaunchTestSupport.js';
import { activityDetail } from './views.js';
import { createWaiter } from './watchesTestSupport.js';

/** Home's tools for its children, on a Bot that starts what is due after every commit. */
async function setup(t: TestContext) {
  const f = await fixture(t);
  const { waitFor, progressed } = createWaiter();
  const line: { startDue?: () => void } = {};
  const service: BotService = await f.open(() => {
    line.startDue?.();
    progressed();
  });
  const launcher = f.launcher(service);
  line.startDue = () => {
    launcher.startDue((chat, reason) => service.lineBroke(chat, reason));
  };
  const runtime = new BotRuntime(service, f.host);
  t.after(() => runtime.stop());
  const tools = homeToolHandlers({
    service,
    children: launcher,
    host: f.host,
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn', sourceMessageId: 'user-1', memoryRevision: 0 }),
  });
  const start = async (title: string, input: Partial<ChildStartInput> = {}) =>
    (await tools.chat_start({
      ...f.input,
      title,
      brief: title,
      ...(input.after && { needs: 'What they made.' }),
      ...input,
    })) as {
      chat: string;
      state?: string;
      stillWaitsFor?: string[];
    };
  const report = async (chat: string, status: 'done' | 'blocked', summary: string) => {
    const kind = service.peek(({ intents }) =>
      intents.find(({ child }) => child?.appSessionId === chat),
    )?.child?.kind;
    const { handlers } = runtime.serve(chat, kind === 'implement' ? 'writer' : 'reader');
    await handlers.report?.({ status, summary, next: 'Go on' });
  };
  const inbox = () => service.readRecord().inbox.map(({ text }) => text);
  const lineup = () => service.readRecord().lineup.map(({ chat }) => chat);
  return { ...f, service, tools, start, report, inbox, lineup, waitFor };
}

test('a commitment set up in one go runs its agents side by side, and the next one with their findings', async (t) => {
  const h = await setup(t);
  const [first, second] = await Promise.all([h.start('Read the API'), h.start('Read the UI')]);
  assert.equal(h.accepted.size, 2);
  const inOrder = { after: [first.chat], needs: undefined };
  await assert.rejects(h.start('Draft the notes', inOrder), /start it now without after/);
  const third = await h.start('Draft the notes', { after: [first.chat, second.chat] });
  const last = await h.start('Proofread', { after: [third.chat] });
  assert.deepEqual([third.state, third.stillWaitsFor], ['lined-up', [first.chat, second.chat]]);
  assert.deepEqual(await h.start('Proofread', { after: [third.chat] }), last, 'a retry');

  await h.report(first.chat, 'done', 'Two endpoints changed.');
  await h.report(second.chat, 'blocked', 'No access.');
  const listed = (await h.tools.chat_list({})) as { chat: string; stillWaitsFor?: string[] }[];
  assert.deepEqual(listed.find(({ chat }) => chat === third.chat)?.stillWaitsFor, [second.chat]);
  assert.equal(h.accepted.size, 2);

  const planned = () => {
    const [item] = h.service.readRecord().commitments;
    assert.ok(item);
    return activityDetail(h.service.readRecord(), item).planned;
  };
  assert.deepEqual(planned(), [
    { chat: third.chat, title: 'Draft the notes', kind: h.input.kind, after: [second.chat] },
    { chat: last.chat, title: 'Proofread', kind: h.input.kind, after: [third.chat] },
  ]);

  await h.report(second.chat, 'done', 'One screen changed.');
  await h.waitFor(() => h.accepted.has(third.chat));
  assert.match(
    h.accepted.get(third.chat) ?? '',
    /Read the API: Two endpoints changed\.\n- Read the UI: One screen changed\./,
  );
  assert.deepEqual(h.lineup(), [last.chat]);
});

test('Home decides again about what came after an agent that was stopped or could not start', async (t) => {
  const h = await setup(t);
  const first = await h.start('Look');
  const second = await h.start('Draft', { after: [first.chat] });
  const third = await h.start('Check', { after: [second.chat] });
  await h.tools.chat_stop({ chat: first.chat });
  assert.deepEqual(h.lineup(), []);
  assert.equal(h.inbox().length, 1);
  assert.match(h.inbox()[0], new RegExp(`${second.chat} \\(Draft\\), ${third.chat} \\(Check\\)`));

  const again = await h.start('Look again');
  const next = await h.start('Draft again', { after: [again.chat], from: 'gone' });
  await h.report(again.chat, 'done', 'Read it.');
  await h.waitFor(() => h.inbox().some((text) => text.includes(next.chat)));
  assert.match(h.inbox().at(-1) ?? '', /could not start\. .*gone/);
  assert.deepEqual(h.lineup(), []);
});

test('a writer goes on in the files of the one it comes after, and never beside it', async (t) => {
  const h = await setup(t);
  // Outside Git, both would work in the folder itself.
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'bot-lineup-')));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const writer = { kind: 'implement', workspace } as const;
  const first = await h.start('Build', writer);
  await assert.rejects(h.start('Polish', writer), /Name it in after/);
  const second = await h.start('Polish', { ...writer, after: [first.chat] });
  assert.equal(second.state, 'lined-up');
  await h.report(first.chat, 'done', 'Built.');
  // The review between them does not touch the files, and the last writer comes after both.
  const review = await h.start('Review', { workspace, after: [second.chat] });
  const third = await h.start('Fix', { ...writer, after: [review.chat] });
  await assert.rejects(
    h.start('Review', { workspace, after: [third.chat] }),
    /already has exactly this work/,
  );
  await h.waitFor(() => h.accepted.has(second.chat));
  assert.deepEqual(h.stopped, [first.chat]);
  assert.equal(h.inbox().length, 1, 'only the report');

  await h.report(second.chat, 'done', 'Polished.');
  await h.waitFor(() => h.accepted.has(review.chat));
  await h.report(review.chat, 'done', 'One nit.');
  await h.waitFor(() => h.accepted.has(third.chat));
  assert.deepEqual(h.stopped, [first.chat, second.chat]);
});

test('what is on its way to an agent holds up the next one', async (t) => {
  const h = await setup(t);
  const first = await h.start('Look');
  let isBusy = true;
  h.host.deliver = () =>
    Promise.resolve(
      isBusy
        ? { status: 'busy', retryOn: 'target' }
        : { status: 'accepted', settled: Promise.resolve() },
    );
  await h.tools.chat_message({ chat: first.chat, text: 'Read the tests too.', when: 'after-turn' });
  const next = await h.start('Draft', { after: [first.chat] });
  await h.report(first.chat, 'done', 'Read the code.');
  assert.deepEqual(h.lineup(), [next.chat]);
  isBusy = false;
  await h.waitFor(() => h.service.readRecord().intents.every(({ state }) => state !== 'queued'));
  assert.deepEqual(h.lineup(), [next.chat]);
  await h.report(first.chat, 'done', 'Read the tests.');
  await h.waitFor(() => h.accepted.has(next.chat));
});

test('a pause while an agent starts keeps its place in the line', async (t) => {
  const h = await setup(t);
  const first = await h.start('Look');
  const next = await h.start('Draft', { after: [first.chat] });
  const { catalog } = h.host;
  h.host.catalog = async () => {
    h.host.catalog = catalog;
    await h.service.setPaused(true);
    return catalog();
  };
  await h.report(first.chat, 'done', 'Read it.');
  await h.waitFor(() => h.service.readRecord().paused);
  await h.service.setPaused(false);
  await h.waitFor(() => h.accepted.has(next.chat));
});

test('a writer keeps its files when nothing can run the one after it', async (t) => {
  const h = await setup(t);
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'bot-lineup-')));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const writer = { kind: 'implement', workspace } as const;
  const first = await h.start('Build', writer);
  await h.start('Polish', { ...writer, after: [first.chat] });
  h.host.catalog = () => Promise.resolve([]);
  await h.report(first.chat, 'done', 'Built.');
  await h.waitFor(() => h.lineup().length === 0);
  assert.match(h.inbox().at(-1) ?? '', /could not start/);
  assert.deepEqual(h.stopped, []);
});
