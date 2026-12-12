import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { ProviderStatus, SessionSummary } from '@droidex/protocol';

import type { ChatLaunch, ProjectPort } from '../projects/sessions.js';
import { deferred } from '../testing/projectServiceHarness.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { CHAT_BRIEF, SpawnedChats } from './spawnedChats.js';

const CATALOG: ProviderStatus[] = [
  {
    provider: 'droid',
    readiness: 'ready',
    models: [
      { id: 'droid-core', displayName: 'Droid Core', isCustom: false },
      { id: 'glm-5.3-flash', displayName: 'GLM-5.3-Flash', isCustom: false },
      {
        id: 'custom:glm-5.3-flash',
        displayName: 'GLM-5.3 Flash [Z.AI Chat Completions]',
        isCustom: true,
      },
    ],
  },
];

/** SpawnedChats over a fake session port whose `owner` chat asks for starts. */
function startedChats(owner: Partial<SessionSummary> = {}) {
  const sessions = new Map<string, SessionSummary>();
  sessions.set(
    'owner',
    sessionSummary({
      appSessionId: 'owner',
      title: 'Release notes',
      provider: 'droid',
      autonomy: 'medium',
      cwd: '/work',
      sessionPurpose: 'chat',
      ...owner,
    }),
  );
  const launched: ChatLaunch[] = [];
  const state = {
    catalogGate: undefined as Promise<void> | undefined,
    failAfterBind: false,
  };
  let next = 0;
  const port: Pick<ProjectPort, 'get' | 'catalog' | 'create'> = {
    get: (id) => sessions.get(id),
    catalog: async () => {
      if (state.catalogGate) await state.catalogGate;
      return CATALOG;
    },
    create: async (input, bind) => {
      const session = sessionSummary({
        appSessionId: `chat-${String((next += 1))}`,
        provider: input.provider,
        title: input.title,
        autonomy: input.autonomy,
        cwd: input.cwd ?? '',
        sessionPurpose: 'chat',
        streaming: true,
      });
      sessions.set(session.appSessionId, session);
      await bind(session);
      if (state.failAfterBind) throw new Error('The harness exited on start.');
      launched.push(input);
      return session;
    },
  };
  return { chats: new SpawnedChats(port), sessions, launched, state };
}

const task = { title: 'Listing', prompt: 'List the open issues.' };

test('a started chat opens with the chat brief, who started it and the task', async () => {
  const { chats, launched } = startedChats();
  const started = await chats.start('owner', task);
  assert.deepEqual(started, { appSessionId: 'chat-1', title: 'Listing' });
  assert.equal(launched.length, 1);
  assert.equal(
    launched[0]?.prompt,
    `${CHAT_BRIEF}\n\nStarted by: Release notes\n\nTask:\nList the open issues.`,
  );
  assert.equal(launched[0]?.cwd, '/work');
  assert.equal(launched[0]?.autonomy, 'medium');
});

test("the user's Stop of the asking chat cancels a start still in flight", async () => {
  const { chats, launched, state } = startedChats();
  const catalog = deferred();
  state.catalogGate = catalog.promise;
  const starting = chats.start('owner', { ...task, modelId: 'droid-core' });
  chats.userStopped('owner');
  catalog.resolve();
  await assert.rejects(starting, /cancelled/);
  assert.deepEqual(launched, []);
});

test('one chat has at most eight started chats working, counting starts in flight', async () => {
  const { chats, sessions, state } = startedChats();
  const catalog = deferred();
  state.catalogGate = catalog.promise;
  const burst = Array.from({ length: 8 }, (_, index) =>
    chats.start('owner', { ...task, title: `Chat ${String(index)}`, modelId: 'droid-core' }),
  );
  await assert.rejects(chats.start('owner', task), /already has 8 chats/);
  catalog.resolve();
  await Promise.all(burst);
  await assert.rejects(chats.start('owner', task), /already has 8 chats/);

  const finished = sessions.get('chat-1');
  assert.ok(finished);
  sessions.set('chat-1', { ...finished, streaming: false });
  await chats.start('owner', task);
});

test('a chat another chat started cannot start chats of its own', async () => {
  const { chats } = startedChats();
  const { appSessionId } = await chats.start('owner', task);
  await assert.rejects(chats.start(appSessionId, task), /cannot start chats of its own/);
});

test("a named model resolves to the asking chat's own model, not its hosted twin", async () => {
  const { chats, launched } = startedChats({ modelId: 'custom:glm-5.3-flash' });
  await chats.start('owner', { ...task, modelId: 'glm-5.3-flash' });
  assert.equal(launched[0]?.modelId, 'custom:glm-5.3-flash');
});

test('a start above the asking chat autonomy is refused', async () => {
  const { chats, launched } = startedChats({ autonomy: 'low' });
  await assert.rejects(
    chats.start('owner', { ...task, autonomy: 'high' }),
    /cannot exceed the autonomy/,
  );
  assert.deepEqual(launched, []);
});

const git = (cwd: string, args: string[]) => promisify(execFile)('git', ['-C', cwd, ...args]);

async function gitRepository(t: TestContext): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), 'droidex-chat-start-'));
  t.after(() => rm(repository, { recursive: true, force: true }));
  await git(tmpdir(), ['init', '-q', repository]);
  await git(repository, [
    ...['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'],
    ...['commit', '-q', '--allow-empty', '-m', 'Start'],
  ]);
  return repository;
}

test('a worktree start works in a worktree of its own, which a failed start removes', async (t) => {
  const repository = await gitRepository(t);
  const { chats, launched, state } = startedChats({ cwd: repository });
  const started = await chats.start('owner', { ...task, workspace: 'worktree' });
  assert.ok(started.cwd && started.branch);
  assert.notEqual(started.cwd, repository);
  assert.ok(existsSync(started.cwd));
  assert.equal(launched[0]?.cwd, started.cwd);
  assert.match(launched[0]?.prompt ?? '', new RegExp(`on branch ${started.branch}`));

  state.failAfterBind = true;
  await assert.rejects(
    chats.start('owner', { ...task, workspace: 'worktree', branch: 'droidex/failed-start' }),
    /exited on start/,
  );
  const { stdout } = await git(repository, ['worktree', 'list', '--porcelain']);
  assert.doesNotMatch(stdout, /failed-start/);
});
