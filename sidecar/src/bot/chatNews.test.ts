import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ServerEvent } from '@droidex/protocol';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { BotService } from './BotService.js';
import { ChatNews, type ChatNewsHost } from './chatNews.js';

const ROUND = 10 * 60_000;

/** The user's chats by id, with what Bot would read of each now. `p` is a Project, led by `lead`. */
async function follow(t: TestContext, met = true) {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-news-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const service = await BotService.open(directory, () => undefined);
  await service.startHomeSegment(
    { appSessionId: 'home', login: { provider: 'droid' }, botTools: 'tools', startedAt: 1 },
    { login: { provider: 'droid' }, modelId: 'model' },
  );
  if (met) await service.updateProfile(0, { appearance: 'a look' });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const reads: Record<string, Awaited<ReturnType<ChatNewsHost['read']>>> = {};
  const seen = new Set<string>();
  const asked: { at?: number } = {};
  const active: Record<string, number> = {};
  const host: ChatNewsHost = {
    newsId: (chat) => (chat === 'lead' ? 'p' : chat === 'worker' ? undefined : chat),
    find: (id) => (id === 'gone' ? undefined : { id, isProject: id === 'p', activeAt: active[id] }),
    lastAsked: () => asked.at,
    isSeen: (id) => seen.has(id),
    read: (id) => Promise.resolve(reads[id]),
  };
  const open = () => {
    const news = new ChatNews(service, host);
    t.after(() => {
      news.stop();
    });
    return news;
  };
  const heard = () => service.readRecord().inbox.map(({ text }) => text);
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    // The chat is read, then its line is saved.
    await new Promise(setImmediate);
    await service.idle();
  };
  return { service, open, reads, seen, asked, active, heard, pass };
}

const turn = (chat: string, streaming: boolean): ServerEvent => ({
  type: 'session.updated',
  session: sessionSummary({ appSessionId: chat, streaming }),
});

function runTurn(news: ChatNews, chat: string) {
  news.observe(turn(chat, true));
  news.observe(turn(chat, false));
}

test('Bot hears of the chats that stopped, unless the user saw them, they went on, or it follows only what it watches', async (t) => {
  const h = await follow(t);
  const news = h.open();
  for (const id of ['a', 'b', 'open', 'opened', 'again']) h.reads[id] = { line: `${id} stopped.` };
  for (const id of ['a', 'b', 'open', 'opened', 'again', 'worker']) runTurn(news, id);
  h.seen.add('open');
  await h.pass(60_000);
  assert.deepEqual(h.heard(), []);
  news.seen(['opened']);
  news.observe(turn('again', true));
  await h.pass(ROUND);
  assert.deepEqual(h.heard(), ['a stopped.', 'b stopped.']);

  await h.service.followChats('watched', () => undefined);
  runTurn(news, 'a');
  await h.pass(ROUND);
  assert.equal(h.heard().length, 2);
});

test('Bot reads no chat of a user who has not met it yet', async (t) => {
  const h = await follow(t, false);
  const news = h.open();
  h.reads.a = { line: 'a stopped.' };
  runTurn(news, 'a');
  await h.pass(ROUND);
  assert.deepEqual(h.heard(), []);
});

test('a chat Bot messaged is told at once until it stops with no agents at work, also when it stopped with DROIDEX', async (t) => {
  const h = await follow(t);
  const news = h.open();
  await h.service.followChats('watched', () => undefined);
  await news.follow('a', 'You messaged it.');
  await assert.rejects(
    news.watch('gone', { reason: 'Why' }, () => undefined),
    /No chat or Project/,
  );
  h.reads.a = { line: 'a asks which blue.', hasAgents: true };
  runTurn(news, 'a');
  await h.pass(2_000);
  // Its own agents still work and will start it again, so Bot goes on watching it.
  assert.deepEqual(h.heard(), ['a asks which blue. You watch it: You messaged it.']);
  await h.pass(ROUND);
  assert.equal(h.heard().length, 1);
  news.stop();

  h.reads.a = { line: 'a stopped.' };
  const next = h.open();
  await next.resume();
  await h.pass(2_000);
  assert.deepEqual(h.heard(), ['a stopped. You watch it: You messaged it.']);
  assert.deepEqual(h.service.readRecord().chatWatches, []);
});

test('a chat Bot follows for a commitment is told each time it stops, once, until the commitment ends', async (t) => {
  const h = await follow(t);
  await h.service.followChats('watched', () => undefined);
  const commitment = {
    commitmentId: 'c_1',
    title: 'Ship the API',
    goal: 'Ship it',
    scope: 'The API',
    status: 'ready' as const,
    preview: 'Ready',
    criteria: [],
    outputs: [],
    sourceMessageId: 'user-1',
    createdAt: 1,
    changedAt: 1,
  };
  await h.service.saveCommitment(undefined, commitment);
  const news = h.open();
  const watch = { reason: 'Start the site once it is done.', commitmentId: 'c_1' };
  // What it follows already moves to the commitment, so it hears of it only once.
  await news.follow('a', 'You started it.');
  await news.watch('a', watch, () => undefined);
  h.reads.a = { line: 'a stopped.' };
  const items = () => h.service.readRecord().inbox.map((item) => [item.commitmentId, item.at]);
  runTurn(news, 'a');
  await h.pass(2_000);
  // Its own message to that chat takes nothing from why it follows it.
  await news.follow('a', 'You messaged it.');
  runTurn(news, 'a');
  await h.pass(2_000);
  assert.deepEqual(h.heard(), ['a stopped. You watch it: Start the site once it is done.']);
  assert.deepEqual(items(), [['c_1', Date.now()]]);

  // What it heard before a restart is not told again; what the chat did since is.
  news.stop();
  const told = items();
  h.active.a = Date.now() - 1;
  const next = h.open();
  await next.resume();
  await h.pass(ROUND);
  assert.deepEqual(items(), told);
  next.stop();
  h.active.a = Date.now();
  await h.open().resume();
  await h.pass(2_000);
  assert.deepEqual(items(), [['c_1', Date.now()]]);

  // Another commitment that needs the chat keeps it when this one ends.
  await h.service.saveCommitment(undefined, { ...commitment, commitmentId: 'c_2' });
  await h.service.watchChat('a', { reason: 'It also needs it.', commitmentId: 'c_2' });
  await h.service.cancelCommitment('c_1', 0);
  assert.deepEqual(
    h.service.readRecord().chatWatches.map(({ chat, commitmentId }) => [chat, commitmentId]),
    [['a', 'c_2']],
  );
  await assert.rejects(
    h.service.watchChat('a', watch, () => undefined),
    /no longer open/,
  );
});

test('a Project Bot started is followed until it cancels, and a question that still waits is told once', async (t) => {
  const h = await follow(t);
  const news = h.open();
  await news.follow('p', 'You started it.');
  h.reads.p = { line: 'Which database?', asks: 'q1' };
  h.asked.at = Date.now() + 1;
  news.projectChanged('p');
  await h.pass(2_000);
  assert.deepEqual(h.heard(), ['Which database? You watch it: You started it.']);

  const { seq } = h.service.readRecord();
  news.projectChanged('p');
  runTurn(news, 'lead');
  await h.pass(2_000);
  assert.equal(h.service.readRecord().seq, seq);
  h.reads.p = { line: 'Its lead stopped.' };
  runTurn(news, 'lead');
  await h.pass(2_000);
  assert.deepEqual(h.heard(), ['Its lead stopped. You watch it: You started it.']);
  assert.equal(h.service.readRecord().chatWatches.length, 1);
});
