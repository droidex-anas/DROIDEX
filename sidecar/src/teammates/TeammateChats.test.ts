import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ServerEvent, SessionSummary } from '@droidex/protocol';
import type { SessionCreateCommand } from '../SessionLifecycle.js';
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
  const teammate = store.list()[0];
  assert.ok(teammate);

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
    liveChat: () => undefined,
    memory: () => undefined,
    setAutonomy: () => Promise.resolve(),
    updateModel: () => Promise.resolve(true),
    patchChat: () => {},
    deleteChat: () => Promise.resolve(),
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
