import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { newTeammate, type Teammate } from '@droidex/protocol';
import { git } from '../gitWorktrees.js';
import type { TeammateAnswer } from '../teammates/TeammateAsks.js';
import { BotRuntime } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import { activeChild } from './botStore.js';
import { openQuestion } from './childDeliveries.js';
import { codexWithoutLimits, fixture } from './childLaunchTestSupport.js';
import { autonomyNow } from './childScope.js';
import { isHeldByUser } from './decisions.js';
import { newsForHome } from './homeNews.js';
import { createWaiter } from './watchesTestSupport.js';

const CODEX = { login: { provider: 'codex' as const }, modelId: 'gpt-x' };
const CLAUDE = { login: { provider: 'claude' as const }, modelId: 'opus-x' };
const TASK = { title: 'Check it', brief: 'Look.', doneWhen: 'Looked.', depth: 'standard' };

/** Bot with a job on Codex, whose agent may start helpers on Claude Code too. */
async function setup(t: TestContext) {
  const runs: { service: BotService; runtime: BotRuntime }[] = [];
  // Before the fixture removes the folder they write in.
  t.after(async () => {
    for (const { service, runtime } of runs) {
      runtime.stop();
      await runtime.settled();
      await service.idle();
    }
  });
  const f = await fixture(t);
  f.rows.push({ ...codexWithoutLimits, harness: 'claude', label: 'Claude Code' });
  const { delegation } = f.service.readRecord();
  const logins = [CODEX, CLAUDE].map(({ login }) => ({ login, enabled: true }));
  await f.service.updateDelegation(delegation.revision, { ...delegation, logins });
  await f.service.idle();
  f.host.catalog = () =>
    Promise.resolve(
      [CODEX, CLAUDE].map(({ login: { provider }, modelId: id }) => ({
        provider,
        readiness: 'ready' as const,
        defaultModelId: id,
        models: [{ id, displayName: id, isCustom: false }],
      })),
    );
  const sent: { chat: string; prompt: string }[] = [];
  const asked: { id: string; teammate: Teammate; prompt: string }[] = [];
  const pendingAsks = new Set<string>();
  const roster: Teammate[] = [];
  let tellTeammate: ((answer: TeammateAnswer) => Promise<void>) | undefined;
  const { progressed, waitFor } = createWaiter();
  f.host.teammates = {
    list: () => roster,
    remove: () => Promise.resolve(),
    ask: (id, teammate, prompt) => {
      asked.push({ id, teammate, prompt });
      pendingAsks.add(id);
      return Promise.resolve();
    },
    onAnswer: (listener) => {
      tellTeammate = listener;
    },
    atWork: () => [],
    pendingAsks: () => pendingAsks,
  };
  f.host.deliver = async (chat, prompt, isCurrent, _deliveryId, prepare) => {
    if (!isCurrent()) return { status: 'cancelled' };
    const error = await prepare?.();
    if (error) return { status: 'unavailable', error };
    sent.push({ chat, prompt });
    progressed();
    return { status: 'accepted', settled: Promise.resolve() };
  };
  const run = async () => {
    const holder: { runtime?: BotRuntime } = {};
    const service = await f.open(() => {
      holder.runtime?.committed();
      progressed();
    });
    const runtime = (holder.runtime = new BotRuntime(service, f.host));
    runs.push({ service, runtime });
    await runtime.start();
    return { service, runtime };
  };
  const { service, runtime } = await run();
  /** The agent of a job, with the tools it has. */
  const agent = async (commitmentId = f.input.commitmentId) => {
    const { chat } = await f
      .launcher(service)
      .start(
        { ...f.input, commitmentId, kind: 'implement', autonomy: 'medium', route: CODEX },
        () => undefined,
      );
    return { chat, tools: toolsOf(runtime, chat, 'writer') };
  };
  const job = async (commitmentId: string) => {
    const [like] = service.readRecord().commitments;
    await service.saveCommitment(undefined, { ...like, commitmentId, outputs: [] });
    return commitmentId;
  };
  const heard = (chat: string) =>
    sent.filter((message) => message.chat === chat).map(({ prompt }) => prompt);
  const answer = (ask: { id: string; teammate: Teammate }, text: string, failed?: true) => {
    assert.ok(tellTeammate);
    pendingAsks.delete(ask.id);
    return tellTeammate({
      id: ask.id,
      teammate: { id: ask.teammate.id, name: ask.teammate.name, look: ask.teammate.look },
      chat: 'teammate-own-chat',
      text,
      ...(failed && { failed }),
    });
  };
  return { ...f, service, runtime, run, job, agent, heard, waitFor, roster, asked, answer };
}

function toolsOf(runtime: BotRuntime, chat: string, role: 'writer' | 'reader') {
  const { handlers } = runtime.serve(chat, role);
  return async (name: string, input: object = {}) => {
    const handler = handlers[name];
    assert.ok(handler, `${role} has no ${name}`);
    return (await handler({ ...input })) as Record<string, unknown> & { chat: string };
  };
}

const childOf = (service: BotService, chat: string) =>
  service.peek((bot) => activeChild(bot, chat));

test("an agent runs its own helpers and nobody else's", async (t) => {
  const h = await setup(t);
  const { chat: owner, tools } = await h.agent();
  const { chat } = await tools('chat_start', { ...TASK, kind: 'implement', route: CLAUDE });
  const [boss, helper] = [owner, chat].map((id) => childOf(h.service, id));
  assert.ok(boss && helper && 'branch' in boss.workspace);
  assert.equal(helper.owner, owner);
  assert.equal(helper.commitmentId, boss.commitmentId);
  assert.equal(helper.settings.login.provider, 'claude');
  assert.equal(helper.from, boss.workspace.branch);
  // It goes no further by itself than the agent it helps.
  assert.equal(helper.autonomy, 'medium');

  assert.equal((await tools('chat_read', { chat })).helps, owner);
  await tools('chat_message', { chat, text: 'Use the other file.' });
  assert.match(h.heard(chat)[0], /Use the other file\./);
  await assert.rejects(
    tools('chat_read', { chat: owner }),
    /Choose a helper you started: .*Check it/,
  );
  await assert.rejects(
    toolsOf(h.runtime, chat, 'writer')('chat_start', { ...TASK, kind: 'review', route: 'auto' }),
    /You help another agent/,
  );

  // The user's word on how far the agent goes holds for its helpers at once.
  await h.service.updateChildSettings(owner, (saved) => {
    saved.autonomyLimit = 'low';
    saved.pending = { settings: saved.settings, autonomy: 'low' };
  });
  const later = await tools('chat_start', {
    ...TASK,
    title: 'Later',
    kind: 'implement',
    route: CLAUDE,
  });
  const levels = h.service.peek((bot) =>
    [chat, later.chat].map((id) => {
      const child = activeChild(bot, id);
      return child && [autonomyNow(bot, child), isHeldByUser(bot, child)];
    }),
  );
  assert.deepEqual(levels, [
    ['low', true],
    ['low', true],
  ]);
  // One that is still starting opens at the level set meanwhile.
  const { catalog, create } = h.host;
  const opened: unknown[] = [];
  h.host.catalog = async () => {
    await h.service.updateChildSettings(owner, (saved) => {
      saved.pending = { settings: saved.settings, autonomy: 'off' };
    });
    return catalog();
  };
  h.host.create = (command, ...rest) => {
    opened.push(command.autonomy);
    return create(command, ...rest);
  };
  await tools('chat_start', { ...TASK, brief: 'Last.', kind: 'implement', route: CLAUDE });
  assert.deepEqual(opened, ['off']);
  // Their harnesses hear of it too.
  assert.equal(childOf(h.service, chat)?.pending?.autonomy, 'off');

  await tools('chat_stop', { chat });
  assert.equal(childOf(h.service, chat), undefined);
  assert.ok(h.stopped.includes(chat));
});

test('a reviewer looks again at what came since', async (t) => {
  const h = await setup(t);
  const { chat: owner, tools } = await h.agent();
  const cwd = childOf(h.service, owner)?.workspace.cwd ?? '';
  const commit = async (file: string) => {
    await writeFile(join(cwd, file), file);
    await git(cwd, ['add', file]);
    await git(cwd, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', `-m${file}`]);
    return git(cwd, ['rev-parse', 'HEAD']);
  };
  const since = await commit('first.ts');
  const { chat } = await tools('chat_start', { ...TASK, kind: 'review', route: CLAUDE });
  const reviewer = toolsOf(h.runtime, chat, 'reader');
  assert.match(JSON.stringify((await reviewer('changes_read')).changed), /first\.ts/);
  const theirs = childOf(h.service, chat)?.workspace.cwd ?? '';
  await commit('second.ts');
  const { changed } = await reviewer('changes_read', { since });
  assert.match(JSON.stringify(changed), /second\.ts/);
  assert.doesNotMatch(JSON.stringify(changed), /first\.ts/);
  // It reads the files as they are now, too.
  assert.equal(await readFile(join(theirs, 'second.ts'), 'utf8'), 'second.ts');
  // What someone wrote there is not overwritten.
  await writeFile(join(theirs, 'third.ts'), 'mine');
  await commit('third.ts');
  await assert.rejects(reviewer('changes_read', { since }), /overwritten/);
  assert.equal(await readFile(join(theirs, 'third.ts'), 'utf8'), 'mine');
});

test('a helper reports to its owner and Home stays asleep', async (t) => {
  const h = await setup(t);
  const [first, second] = [await h.agent(), await h.agent(await h.job('c_other'))];
  const start = { ...TASK, kind: 'review', route: CLAUDE };
  const { chat } = await first.tools('chat_start', start);
  await second.tools('chat_start', start);
  const helper = toolsOf(h.runtime, chat, 'reader');
  const { questionId } = await helper('ask', { question: 'Which file?' });
  await h.waitFor(() => h.heard(first.chat).some((text) => text.includes('Which file?')));
  await first.tools('chat_message', { chat, text: 'All of them.', questionId });
  await helper('report', { status: 'done', summary: 'No bugs.', next: 'Merge.' });
  await h.waitFor(() => h.heard(first.chat).some((text) => text.includes('No bugs.')));
  await h.waitFor(() => h.service.readRecord().inbox.length === 0);
  assert.equal(h.heard(first.chat).length, 2);
  assert.deepEqual(h.heard(second.chat), []);
});

test('newer news does not lose what is on its way, and answers no question of the owner', async (t) => {
  const h = await setup(t);
  const { chat: owner, tools } = await h.agent();
  const { questionId } = await tools('ask', { question: 'Which file?' });
  const { chat } = await tools('chat_start', { ...TASK, kind: 'review', route: CLAUDE });
  const { deliver } = h.host;
  let letIn: () => void = () => undefined;
  const free = new Promise<void>((resolve) => {
    letIn = resolve;
  });
  h.host.deliver = async () => {
    h.host.deliver = deliver;
    await free;
    return { status: 'unavailable', error: 'No room.' };
  };
  const helper = toolsOf(h.runtime, chat, 'reader');
  const say = (summary: string) =>
    helper('report', { status: 'working', wake: true, summary, next: 'More.' });
  await say('One bug.');
  await h.waitFor(() =>
    h.service.readRecord().intents.some(({ actionId }) => actionId.includes(':news:')),
  );
  await say('Two bugs.');
  letIn();
  await h.waitFor(() => h.service.readRecord().inbox.every(({ to }) => to === undefined));
  assert.match(h.heard(owner).join(), /Two bugs/);
  assert.match(JSON.stringify(newsForHome(h.service.readRecord())), /One bug/);
  const { intents } = h.service.readRecord();
  assert.equal(openQuestion(intents, owner), questionId);
});

test('news that does not reach the owner goes to Home, once', async (t) => {
  const h = await setup(t);
  const { chat: owner, tools } = await h.agent();
  const { chat } = await tools('chat_start', { ...TASK, kind: 'review', route: CLAUDE });
  h.host.deliver = () => Promise.resolve({ status: 'unavailable', error: 'No room.' });
  await toolsOf(
    h.runtime,
    chat,
    'reader',
  )('report', {
    status: 'blocked',
    summary: 'No access.',
    next: 'Help.',
  });
  const told = (service: BotService) =>
    newsForHome(service.readRecord()).filter(({ text }) => text.includes('No access.'));
  await h.waitFor(() => told(h.service).length === 1);
  assert.match(told(h.service)[0].text, new RegExp(`Meant for child ${owner}`));
  h.runtime.stop();
  await h.service.idle();
  assert.equal(told((await h.run()).service).length, 1);
});

test('an agent that waits for its helper has not stopped', async (t) => {
  const h = await setup(t);
  const { chat: owner, tools } = await h.agent();
  const { chat } = await tools('chat_start', { ...TASK, kind: 'review', route: CLAUDE });
  const done = { status: 'done', summary: 'Built.', next: 'Merge.' };
  await assert.rejects(tools('report', done), /still at work/);
  const stops = () =>
    h.service.readRecord().timeline.filter(({ text }) => text.includes('ended its turn')).length;
  h.runtime.chatTurnEnded(owner, 'My reviewer reads it.');
  await h.service.idle();
  assert.equal(stops(), 0);
  await toolsOf(h.runtime, chat, 'reader')('report', { ...done, summary: 'Fine.' });
  await assert.rejects(tools('report', done), /on its way to you/);
  await h.waitFor(() => h.heard(owner).length === 1 && h.service.readRecord().inbox.length === 0);
  h.runtime.chatTurnEnded(owner, 'Good.');
  await h.waitFor(() => stops() === 1);
  await tools('report', done);
});

test('an agent hears that a helper did not start, and is not told to wait for it', async (t) => {
  const h = await setup(t);
  const { tools } = await h.agent();
  const { create } = h.host;
  h.host.create = () => Promise.resolve(false);
  const start = { ...TASK, kind: 'review', route: CLAUDE };
  await assert.rejects(tools('chat_start', start), /did not open/);
  h.host.create = create;
  const report = { status: 'done', summary: 'Done.', next: 'Nothing.' };
  await assert.rejects(tools('report', report), /has not started.*chat_stop/);
  const { chat } = await tools('chat_start', start);
  await tools('chat_stop', { chat });
  await tools('report', report);
});

test('only the agent that has a job gets helpers, and they end with it', async (t) => {
  const h = await setup(t);
  const start = { ...TASK, kind: 'review', route: CLAUDE };
  const { service, runtime } = h;
  const epoch = (chat: string) => childOf(service, chat)?.epoch ?? 0;
  const ends: Record<string, (chat: string, commitmentId: string) => Promise<unknown>> = {
    'Home stops it': (chat) => h.launcher(service).stop(chat, () => undefined),
    'the user stops it': (chat) => runtime.stopChat(chat, epoch(chat)),
    'the job is dropped': (_chat, commitmentId) =>
      runtime.cancelCommitment(
        commitmentId,
        service.readRecord().commitments.find((item) => item.commitmentId === commitmentId)
          ?.revision ?? 0,
      ),
  };
  for (const [index, [name, end]] of Object.entries(ends).entries()) {
    const commitmentId = await h.job(`c_${String(index)}`);
    const { chat: owner, tools } = await h.agent(commitmentId);
    const { chat } = await tools('chat_start', start);
    await end(owner, commitmentId);
    assert.equal(childOf(service, chat), undefined, name);
    assert.ok(h.stopped.includes(owner) && h.stopped.includes(chat), name);
    await assert.rejects(tools('chat_start', start));
  }
});

test('helpers go on after a restart, and an update that closes their agent closes them', async (t) => {
  const h = await setup(t);
  const { chat: owner, tools } = await h.agent();
  const { chat } = await tools('chat_start', { ...TASK, kind: 'review', route: CLAUDE });
  h.runtime.stop();
  await h.service.idle();
  const again = await h.run();
  assert.ok(childOf(again.service, owner) && childOf(again.service, chat));
  // The agent hears that its helper was cut short. Its receipt would undo the edit below.
  await h.waitFor(() => h.heard(owner).length > 0 && again.service.readRecord().inbox.length === 0);
  again.runtime.stop();
  await again.service.idle();
  const path = join(h.dir, 'history', 'bot', 'bot.json');
  const saved = JSON.parse(await readFile(path, 'utf8')) as {
    bot: { intents: { child?: { appSessionId: string; manifest: string } }[] };
  };
  for (const { child } of saved.bot.intents)
    if (child?.appSessionId === owner) child.manifest = 'writer-00000000';
  await writeFile(path, JSON.stringify(saved));
  const updated = await h.run();
  assert.equal(childOf(updated.service, chat), undefined);
});

const REVIEWER: Teammate = { ...newTeammate(), id: 'reviewer', name: 'Reviewer' };

test('a worker asks a teammate itself, waits for the answer, and Home stays asleep', async (t) => {
  const h = await setup(t);
  h.roster.push(REVIEWER);
  const { chat: owner, tools } = await h.agent();
  const { chat: helper } = await tools('chat_start', { ...TASK, kind: 'implement', route: CLAUDE });
  await assert.rejects(
    toolsOf(h.runtime, helper, 'writer')('teammate_ask', { teammate: 'Reviewer', text: 'Look.' }),
    /You help another agent/,
  );
  await tools('chat_stop', { chat: helper });
  await assert.rejects(
    tools('teammate_ask', { teammate: 'Missing', text: 'Look.' }),
    /No teammate is named "Missing". Saved: Reviewer./,
  );

  await tools('teammate_ask', { teammate: '@Reviewer', text: 'Check commit abc123.' });
  assert.equal(h.asked.length, 1);
  const [ask] = h.asked;
  const cwd = childOf(h.service, owner)?.workspace.cwd ?? '';
  assert.match(ask.prompt, /an agent of Bot's/);
  assert.ok(ask.prompt.includes(cwd));
  assert.match(ask.prompt, /goes back to it by itself/);
  assert.match(ask.prompt, /Check commit abc123./);

  const done = { status: 'done', summary: 'Built.', next: 'Merge.' };
  await assert.rejects(tools('report', done), /Reviewer is still answering/);
  // Ending its turn without reporting does not tell Bot it stopped while waiting.
  h.runtime.chatTurnEnded(owner, 'Waiting for Reviewer.');
  await h.service.idle();
  assert.equal(
    h.service.readRecord().timeline.filter(({ text }) => text.includes('ended its turn')).length,
    0,
  );
  assert.ok(h.service.readRecord().timeline.some(({ text }) => text === 'Asked Reviewer.'));

  await h.answer(ask, 'Clean on abc123.');
  await h.waitFor(
    () =>
      h.heard(owner).some((text) => text.includes('Clean on abc123.')) &&
      h.service.readRecord().inbox.length === 0,
  );
  const saved = h.service.readRecord();
  assert.equal(saved.conversation.filter(({ kind }) => kind === 'teammate').length, 0);
  assert.deepEqual(newsForHome(saved), []);
  assert.ok(saved.timeline.some(({ text }) => text === 'Reviewer answered.'));
  await tools('report', done);
});

test('a worker teammate ask survives a restart and clears when the restart answer arrives', async (t) => {
  const h = await setup(t);
  h.roster.push(REVIEWER);
  const { chat: owner, tools } = await h.agent();
  await tools('teammate_ask', { teammate: 'Reviewer', text: 'Check this.' });
  const [ask] = h.asked;
  h.runtime.stop();
  await h.service.idle();

  const again = await h.run();
  // Recovery did not tell Bot that the worker stopped while waiting for Reviewer.
  assert.equal(
    again.service.readRecord().timeline.filter(({ text }) => text.includes('DROIDEX stopped'))
      .length,
    0,
  );
  const ownerTools = toolsOf(again.runtime, owner, 'writer');
  const done = { status: 'done', summary: 'Built.', next: 'Merge.' };
  await assert.rejects(ownerTools('report', done), /Reviewer is still answering/);

  await h.answer(
    ask,
    'DROIDEX was closed before Reviewer answered. Ask again if it still matters.',
    true,
  );
  await h.waitFor(
    () =>
      h
        .heard(owner)
        .some((text) => text.includes('DROIDEX was closed before Reviewer answered.')) &&
      again.service.readRecord().inbox.length === 0,
  );
  const saved = again.service.readRecord();
  assert.equal(saved.conversation.filter(({ kind }) => kind === 'teammate').length, 0);
  assert.deepEqual(newsForHome(saved), []);
  assert.ok(saved.timeline.some(({ text }) => text === 'Reviewer could not answer.'));
  await ownerTools('report', done);
});

test('a stopped worker is not woken by a late teammate answer and Home hears nothing', async (t) => {
  const h = await setup(t);
  h.roster.push(REVIEWER);
  const { chat: owner, tools } = await h.agent();
  await tools('teammate_ask', { teammate: 'Reviewer', text: 'Check this.' });
  const [ask] = h.asked;
  await h.launcher(h.service).stop(owner, () => undefined);
  const { inbox, conversation, timeline } = h.service.readRecord();

  await h.answer(ask, 'Looks good.');
  await h.service.idle();
  const after = h.service.readRecord();
  assert.deepEqual(
    [after.inbox, after.conversation, after.timeline],
    [inbox, conversation, timeline],
  );
  assert.deepEqual(h.heard(owner), []);
});

test('Home hears of a worker at rest whose teammate does not answer', async (t) => {
  const h = await setup(t);
  h.roster.push(REVIEWER);
  const { tools } = await h.agent();
  await tools('teammate_ask', { teammate: 'Reviewer', text: 'Check this.' });

  await h.service.fireDue(Date.now(), () => false);
  await h.service.fireDue(Date.now() + 61 * 60_000, () => false);
  assert.match(
    h.service.readRecord().inbox.at(-1)?.text ?? '',
    /waited for an answer from teammate Reviewer/,
  );
});

test('a worker teammate ask cut off before binding settles at boot instead of sticking the worker', async (t) => {
  const h = await setup(t);
  h.roster.push(REVIEWER);
  const { chat: owner, tools } = await h.agent();
  let reachedAsk!: () => void;
  const asking = new Promise<void>((resolve) => {
    reachedAsk = resolve;
  });
  // Simulates a hard close after the ask intent is saved in bot.json but before ReportBack binds it.
  h.host.teammates.ask = () => {
    reachedAsk();
    return new Promise(() => undefined);
  };
  void tools('teammate_ask', { teammate: 'Reviewer', text: 'Check this.' });
  await asking;
  h.runtime.stop();
  await h.service.idle();

  const again = await h.run();
  await h.waitFor(
    () =>
      h
        .heard(owner)
        .some((text) => text.includes('DROIDEX was closed before Reviewer answered.')) &&
      again.service.readRecord().inbox.length === 0,
  );
  const saved = again.service.readRecord();
  assert.equal(saved.conversation.filter(({ kind }) => kind === 'teammate').length, 0);
  assert.deepEqual(newsForHome(saved), []);
  assert.ok(saved.timeline.some(({ text }) => text === 'Reviewer could not answer.'));
  await toolsOf(
    again.runtime,
    owner,
    'writer',
  )('report', {
    status: 'done',
    summary: 'Built.',
    next: 'Merge.',
  });
});
