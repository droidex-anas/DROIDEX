import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { newTeammate } from '@droidex/protocol';
import type { ServerEvent, SessionSummary } from '@droidex/protocol';
import { isServerEvent, teammatesCommandSchema } from '@droidex/protocol/wire';
import type { SessionCreateCommand } from '../SessionLifecycle.js';
import { LibraryService } from '../library/LibraryService.js';
import { TeammateChats, type TeammateChatsHost } from './TeammateChats.js';
import { TeammateStore } from './TeammateStore.js';

function createCmd(clientRef: string, teammateId: string): SessionCreateCommand {
  return {
    type: 'session.create',
    clientRef,
    teammateId,
    title: '',
    goal: 'Check the build',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    autonomy: 'low',
    provider: 'claude',
  };
}

test('two creates at once open one conversation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-teammate-chats-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = new TeammateStore(join(dir, 'teammates.json'));
  const teammate = { ...newTeammate(), name: 'Ava' };
  await store.save(teammate);

  let releaseStart = () => {};
  const startGate = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  const chats: SessionSummary[] = [];
  const started: SessionCreateCommand[] = [];
  const errors: Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>[] = [];

  const host: TeammateChatsHost = {
    whenChatsKnown: () => Promise.resolve(),
    listChats: () => chats,
    chat: (id) => chats.find((item) => item.appSessionId === id),
    organization: () => undefined,
    catalog: () =>
      Promise.resolve([
        {
          provider: 'claude',
          readiness: 'ready',
          models: [{ id: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6', isCustom: false }],
          defaultModelId: 'claude-sonnet-4-6',
        },
      ]),
    altCatalog: () => Promise.reject(new Error('unused')),
    limits: () => ({
      read: () => Promise.resolve({ harnesses: [] }),
    }),
    isAutoFixTurn: () => false,
    transcriptPage: () => Promise.resolve({ events: [] }),
    startChat: async (command) => {
      started.push(command);
      await startGate;
      chats.push({
        appSessionId: 'own-1',
        provider: command.provider ?? 'claude',
        droidProfile: command.droidProfile,
        role: 'primary',
        title: command.title,
        goal: command.goal,
        cwd: command.cwd ?? '',
        sessionPurpose: 'chat',
        interactionMode: command.interactionMode ?? 'auto',
        autonomy: command.autonomy,
        phase: 'completed',
        features: [],
        tokensIn: 0,
        tokensOut: 0,
        contextTokens: 0,
        modelId: command.modelId ?? 'claude-sonnet-4-6',
        createdAt: 1,
        updatedAt: 1,
        teammate: command.teammate,
      });
    },
    openIdle: () => Promise.reject(new Error('unused')),
    liveChat: () => undefined,
    memory: () => undefined,
    setAutonomy: () => Promise.resolve(),
    updateModel: () => Promise.resolve(true),
    patchChat: () => {},
    deleteChat: () => Promise.resolve(),
    removeAutomations: () => Promise.resolve(),
    teammateRemoved: () => Promise.resolve(),
    emit: () => {},
    emitError: (error) => {
      errors.push(error);
    },
  };

  const controller = new TeammateChats(store, host);
  const first = controller.create(createCmd('laptop', teammate.id), teammate.id);
  const second = controller.create(createCmd('phone', teammate.id), teammate.id);

  await second;
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.code, 'session.create_failed');
  assert.equal(errors[0]?.clientRef, 'phone');

  releaseStart();
  await first;
  assert.equal(started.length, 1);
  assert.equal(chats.length, 1);
  assert.equal(chats[0]?.teammate?.own, true);

  await controller.create(createCmd('later', teammate.id), teammate.id);
  assert.equal(started.length, 1);
  assert.equal(errors.length, 2);
  assert.equal(errors[1]?.code, 'session.create_failed');
  assert.equal(errors[1]?.clientRef, 'later');
});

test('instructions name the teammate, put user instructions last, and cover my-changes in own chats', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-teammate-store-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = new TeammateStore(join(dir, 'teammates.json'));
  const saved = {
    ...newTeammate(),
    name: 'Speller',
    about: 'Fixes spelling mistakes.',
    instructions: 'Always reply with a single word.',
    hello: "Hi, I'm Speller. I fix typos.",
    starters: ['Check my README'],
  };
  await store.save(saved);
  const text = store.instructionsFor(saved.id, true, 'User prefers UK spelling.');
  assert.ok(text);
  assert.match(text, /You are Speller. Fixes spelling mistakes./);
  assert.match(text, /workspaceFolders/);
  assert.match(text, /You opened this conversation with: "Hi, I'm Speller\. I fix typos\."/);
  assert.doesNotMatch(text, /Check my README/);
  assert.ok(text.indexOf('You are Speller.') < text.indexOf('User prefers UK spelling.'));
  assert.ok(text.indexOf('User prefers UK spelling.') < text.indexOf(saved.instructions));
  const jobText = store.instructionsFor(saved.id, false, 'User prefers UK spelling.');
  assert.ok(jobText);
  assert.doesNotMatch(jobText, /Hi, I'm Speller/);
});

test('removing a teammate takes its automations while keeping its chats, and edits restart live chats', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-teammate-remove-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = new TeammateStore(join(dir, 'teammates.json'));
  const teammate = {
    ...newTeammate(),
    name: 'Scout',
    about: 'Checks builds.',
    autonomy: 'medium' as const,
  };
  await store.save(teammate);
  const live = { restartBeforeNextTurn: false };
  const chats: SessionSummary[] = [
    {
      appSessionId: 'own-1',
      provider: 'claude',
      role: 'primary',
      title: 'Scout',
      goal: 'Check',
      cwd: '',
      sessionPurpose: 'chat',
      interactionMode: 'auto',
      autonomy: 'medium',
      phase: 'completed',
      features: [],
      tokensIn: 0,
      tokensOut: 0,
      contextTokens: 0,
      modelId: 'claude-sonnet-4-6',
      createdAt: 1,
      updatedAt: 1,
      teammate: { id: teammate.id, name: teammate.name, look: teammate.look, own: true },
    },
  ];
  const deletedChats: string[] = [];
  const removedAutomations: string[] = [];
  const removedTeammates: string[] = [];
  const host: TeammateChatsHost = {
    whenChatsKnown: () => Promise.resolve(),
    listChats: () => chats,
    chat: (id) => chats.find((item) => item.appSessionId === id),
    organization: () => undefined,
    catalog: () => Promise.resolve([]),
    altCatalog: () => Promise.reject(new Error('unused')),
    limits: () => ({ read: () => Promise.resolve({ harnesses: [] }) }),
    isAutoFixTurn: () => false,
    transcriptPage: () => Promise.resolve({ events: [] }),
    startChat: () => Promise.resolve(),
    openIdle: () => Promise.resolve(),
    liveChat: (id) => (id === 'own-1' ? live : undefined),
    memory: () => undefined,
    setAutonomy: () => Promise.resolve(),
    updateModel: () => Promise.resolve(true),
    patchChat: () => {},
    deleteChat: (id) => {
      deletedChats.push(id);
      return Promise.resolve();
    },
    removeAutomations: (id) => {
      removedAutomations.push(id);
      return Promise.resolve();
    },
    teammateRemoved: (id) => {
      removedTeammates.push(id);
      return Promise.resolve();
    },
    emit: () => {},
    emitError: () => {},
  };
  const controller = new TeammateChats(store, host);

  await controller.handle({
    type: 'teammates.save',
    requestId: 'req-about',
    teammate: { ...teammate, about: 'Checks deploys.' },
  });
  assert.equal(live.restartBeforeNextTurn, true);

  live.restartBeforeNextTurn = false;
  await controller.handle({
    type: 'teammates.save',
    requestId: 'req-auto',
    teammate: { ...teammate, about: 'Checks deploys.', autonomy: 'high' },
  });
  assert.equal(live.restartBeforeNextTurn, true);

  await assert.rejects(
    controller.saveFor('missing', { name: 'Ghost' }),
    /Session is no longer available/,
  );

  await controller.remove(teammate.id, 'req-rm');
  assert.deepEqual(removedAutomations, [teammate.id]);
  assert.deepEqual(removedTeammates, [teammate.id]);
  assert.deepEqual(deletedChats, []);
});

test('teammates.editMemory adds, rewords, removes and refuses notes through the bridge wire contract', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-teammate-memory-'));
  const library = new LibraryService(join(dir, 'library'));
  t.after(() => {
    library.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const store = new TeammateStore(join(dir, 'teammates.json'));
  const teammate = { ...newTeammate(), name: 'Scout' };
  await store.save(teammate);

  const live = { restartBeforeNextTurn: false };
  const chats: SessionSummary[] = [
    {
      appSessionId: 'own-1',
      provider: 'claude',
      role: 'primary',
      title: 'Scout',
      goal: 'Check',
      cwd: '',
      sessionPurpose: 'chat',
      interactionMode: 'auto',
      autonomy: 'low',
      phase: 'completed',
      features: [],
      tokensIn: 0,
      tokensOut: 0,
      contextTokens: 0,
      modelId: 'claude-sonnet-4-6',
      createdAt: 1,
      updatedAt: 1,
      teammate: { id: teammate.id, name: teammate.name, look: teammate.look, own: true },
    },
  ];
  const emitted: ServerEvent[] = [];
  const host: TeammateChatsHost = {
    whenChatsKnown: () => Promise.resolve(),
    listChats: () => chats,
    chat: (id) => chats.find((item) => item.appSessionId === id),
    organization: () => undefined,
    catalog: () => Promise.resolve([]),
    altCatalog: () => Promise.reject(new Error('unused')),
    limits: () => ({ read: () => Promise.resolve({ harnesses: [] }) }),
    isAutoFixTurn: () => false,
    transcriptPage: () => Promise.resolve({ events: [] }),
    startChat: () => Promise.resolve(),
    openIdle: () => Promise.resolve(),
    liveChat: (id) => (id === 'own-1' ? live : undefined),
    memory: () => library.memory,
    setAutonomy: () => Promise.resolve(),
    updateModel: () => Promise.resolve(true),
    patchChat: () => {},
    deleteChat: () => Promise.resolve(),
    removeAutomations: () => Promise.resolve(),
    teammateRemoved: () => Promise.resolve(),
    emit: (event) => {
      assert.equal(isServerEvent(event), true);
      emitted.push(event);
    },
    emitError: () => {},
  };
  const controller = new TeammateChats(store, host);

  // Add without lineId: saves a user note scoped to this teammate alone, with ms `at`.
  await controller.handle(
    teammatesCommandSchema.parse({
      type: 'teammates.editMemory',
      requestId: 'req-add',
      id: teammate.id,
      text: 'Prefer short bullet points.',
    }),
  );
  const added = emitted.at(-1);
  assert.equal(added?.type, 'teammates.memory');
  assert.equal(added.requestId, 'req-add');
  assert.equal(added.lines.length, 1);
  const line = added.lines[0]!;
  assert.equal(line.text, 'Prefer short bullet points.');
  assert.equal(typeof line.at, 'number');
  assert.ok(line.at > 0);
  assert.equal(live.restartBeforeNextTurn, true);
  const stored = library.memory.find(line.id);
  assert.equal(stored?.sourceKind, 'user');
  assert.equal(stored?.teammateId, teammate.id);
  assert.deepEqual(library.memory.list('active'), []);

  // Reword with lineId + text.
  live.restartBeforeNextTurn = false;
  await controller.handle(
    teammatesCommandSchema.parse({
      type: 'teammates.editMemory',
      requestId: 'req-reword',
      id: teammate.id,
      lineId: line.id,
      text: 'Always use short bullet points.',
    }),
  );
  const reworded = emitted.at(-1);
  assert.equal(reworded?.type, 'teammates.memory');
  assert.equal(reworded.requestId, 'req-reword');
  assert.equal(reworded.lines.length, 1);
  assert.equal(reworded.lines[0]?.text, 'Always use short bullet points.');
  assert.ok((reworded.lines[0]?.at ?? 0) >= line.at);
  assert.equal(live.restartBeforeNextTurn, true);

  // Remove with lineId alone.
  live.restartBeforeNextTurn = false;
  await controller.handle(
    teammatesCommandSchema.parse({
      type: 'teammates.editMemory',
      requestId: 'req-remove',
      id: teammate.id,
      lineId: line.id,
    }),
  );
  const removed = emitted.at(-1);
  assert.equal(removed?.type, 'teammates.memory');
  assert.equal(removed.requestId, 'req-remove');
  assert.deepEqual(removed.lines, []);
  assert.equal(live.restartBeforeNextTurn, true);

  // Refusals: missing text without lineId, unknown teammate, missing lineId, and full memory limit.
  await assert.rejects(
    controller.handle(
      teammatesCommandSchema.parse({
        type: 'teammates.editMemory',
        requestId: 'req-empty',
        id: teammate.id,
      }),
    ),
    /Memory text cannot be empty/,
  );
  await assert.rejects(
    controller.handle(
      teammatesCommandSchema.parse({
        type: 'teammates.editMemory',
        requestId: 'req-ghost',
        id: 'missing',
        text: 'Hello',
      }),
    ),
    /no longer on your team/,
  );
  await assert.rejects(
    controller.handle(
      teammatesCommandSchema.parse({
        type: 'teammates.editMemory',
        requestId: 'req-gone',
        id: teammate.id,
        lineId: line.id,
      }),
    ),
    /no longer remembers/,
  );

  for (let i = 0; i < 16; i += 1) {
    await controller.handle(
      teammatesCommandSchema.parse({
        type: 'teammates.editMemory',
        requestId: `req-fill-${String(i)}`,
        id: teammate.id,
        text: `${String(i).padStart(2, '0')} ${'a'.repeat(247)}`,
      }),
    );
  }
  await assert.rejects(
    controller.handle(
      teammatesCommandSchema.parse({
        type: 'teammates.editMemory',
        requestId: 'req-full',
        id: teammate.id,
        text: 'One note too many.',
      }),
    ),
    /memory is full/i,
  );
});
