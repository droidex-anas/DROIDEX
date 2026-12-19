import assert from 'node:assert/strict';
import test from 'node:test';
import { organized } from '../test/chatOrganization';
import type { SkillInfo } from '@droidex/protocol';
import { activeDraftTileId } from '../features/tabs/tabNavigation';
import type { ComposerDraft, ComposerDraftPatch } from '../features/composer-drafts/composerDrafts';
import { settleComposerDraftLifecycle } from '../features/composer-drafts/composerDraftLifecycle';
import { sessionSummary } from '../test/sessionSummary';
import { initialState, reducer, type Action, type AppState } from './useStore';

const skill: SkillInfo = {
  provider: 'droid',
  kind: 'skill',
  name: 'review',
  description: 'Review the change',
  execution: 'harness',
  location: 'project',
  filePath: '/repo/skills/review/SKILL.md',
};

function write(key: string, patch: ComposerDraftPatch): Action {
  return { type: 'COMPOSER_EDIT', key: key as `chat:${string}`, update: () => patch };
}

function image(id: string, sequence = 0) {
  return { id, path: `/objects/${id}.png`, sequence };
}

function file(id: string, sequence = 1) {
  return { id, path: `/objects/${id}.txt`, name: `${id}.txt`, sequence };
}

function draft(patch: Partial<ComposerDraft>): ComposerDraft {
  return {
    text: '',
    attachedFiles: [],
    images: [],
    pastedFiles: [],
    activeSkills: [],
    visualizeSelected: false,
    nextSequence: 0,
    ...patch,
  };
}

test('composer drafts are isolated by chat and by draft tile', () => {
  const tileId = activeDraftTileId({ ...initialState, mainView: 'session' });
  assert.ok(tileId);
  let state: AppState = {
    ...initialState,
    sessions: { a: sessionSummary('a'), b: sessionSummary('b') },
  };
  state = reducer(state, {
    type: 'COMPOSER_EDIT',
    key: 'chat:a',
    update: () => ({
      text: 'draft for a',
      images: [image('a-image')],
      pastedFiles: [file('a-file')],
      activeSkills: [skill],
      visualizeSelected: true,
    }),
  });
  state = reducer(state, write('chat:b', { text: 'draft for b' }));
  state = reducer(state, write(`draft:${tileId}`, { text: 'unsent draft' }));
  state = reducer(state, write('chat:b', { text: 'edited b', visualizeSelected: true }));

  assert.equal(state.composerDrafts['chat:a']?.text, 'draft for a');
  assert.deepEqual(state.composerDrafts['chat:a']?.activeSkills, [skill]);
  assert.equal(state.composerDrafts['chat:a']?.visualizeSelected, true);
  assert.equal(state.composerDrafts['chat:b']?.text, 'edited b');
  assert.equal(state.composerDrafts['chat:b']?.images.length, 0);
  assert.equal(state.composerDrafts[`draft:${tileId}`]?.text, 'unsent draft');
});

test('a draft tile draft promotes to its created chat and a sent draft clears', () => {
  const tileId = activeDraftTileId({ ...initialState, mainView: 'session' });
  assert.ok(tileId);
  let state: AppState = { ...initialState, mainView: 'session' };
  state = reducer(state, {
    type: 'COMPOSER_EDIT',
    key: `draft:${tileId}`,
    update: () => ({ text: 'post-submit typing', images: [image('late', 4)], nextSequence: 5 }),
  });
  const before = state.composerDrafts[`draft:${tileId}`];
  for (const action of [
    { type: 'HOLD_COMPOSE_ORIGIN', holdId: 'c1' },
    {
      type: 'SET_PENDING_COMPOSE',
      clientRef: 'c1',
      text: 'hi',
      skills: [],
      files: [],
      originHoldId: 'c1',
    },
    { type: 'RELEASE_COMPOSE_ORIGIN', holdId: 'c1' },
  ] satisfies Action[]) {
    state = reducer(state, action);
  }
  state = reducer(state, {
    type: 'SESSION_CREATED',
    clientRef: 'c1',
    session: sessionSummary('created'),
  });

  assert.equal(state.composerDrafts[`draft:${tileId}`], undefined);
  assert.equal(state.composerDrafts['chat:created'], before);
  assert.equal(state.composerDraftAliases[`draft:${tileId}`], 'chat:created');

  state = reducer(state, write(`draft:${tileId}`, { text: 'settled after promotion' }));
  assert.equal(state.composerDrafts[`draft:${tileId}`], undefined);
  assert.equal(state.composerDrafts['chat:created']?.text, 'settled after promotion');

  state = reducer(state, {
    type: 'COMPOSER_EDIT',
    key: 'chat:created',
    update: () => ({
      text: '',
      images: [],
      pastedFiles: [],
      attachedFiles: [],
      activeSkills: [],
      visualizeSelected: false,
    }),
  });
  assert.equal(state.composerDrafts['chat:created']?.text, '');
  assert.equal(state.composerDrafts['chat:created']?.images.length, 0);
});

function sendCompose(clientRef: string): Action[] {
  return [
    { type: 'HOLD_COMPOSE_ORIGIN', holdId: clientRef },
    {
      type: 'SET_PENDING_COMPOSE',
      clientRef,
      text: 'hi',
      skills: [],
      files: [],
      originHoldId: clientRef,
    },
    { type: 'RELEASE_COMPOSE_ORIGIN', holdId: clientRef },
  ];
}

test('returning to a new chat after promotion mints a fresh draft tile', () => {
  const tileId = activeDraftTileId({ ...initialState, mainView: 'session' });
  assert.ok(tileId);
  let state: AppState = { ...initialState, mainView: 'session' };
  state = reducer(state, write(`draft:${tileId}`, { text: 'promoted draft' }));
  for (const action of sendCompose('c1')) state = reducer(state, action);
  state = reducer(state, {
    type: 'SESSION_CREATED',
    clientRef: 'c1',
    session: sessionSummary('created'),
  });
  assert.equal(state.composerDraftAliases[`draft:${tileId}`], 'chat:created');

  state = reducer(state, { type: 'START_CHAT', cwd: '/workspace', executionMode: 'worktree' });
  const nextTileId = activeDraftTileId(state);
  assert.ok(nextTileId);
  assert.notEqual(nextTileId, tileId);
  state = reducer(state, write(`draft:${nextTileId}`, { text: 'next draft' }));

  assert.equal(state.composerDrafts[`draft:${nextTileId}`]?.text, 'next draft');
  assert.equal(state.composerDrafts['chat:created']?.text, 'promoted draft');
});

test('returning a promoted split tile to a new chat mints a fresh tile id', () => {
  let state: AppState = {
    ...initialState,
    mainView: 'session',
    sessions: { a: sessionSummary('a') },
  };
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'a' });
  state = reducer(state, {
    type: 'SPLIT_TILE',
    targetTileId: null,
    edge: 'right',
    appSessionId: null,
  });
  const tileId = activeDraftTileId(state);
  assert.ok(tileId);
  state = reducer(state, write(`draft:${tileId}`, { text: 'promoted draft' }));
  for (const action of sendCompose('c3')) state = reducer(state, action);
  state = reducer(state, {
    type: 'SESSION_CREATED',
    clientRef: 'c3',
    session: sessionSummary('created'),
  });
  assert.equal(state.composerDraftAliases[`draft:${tileId}`], 'chat:created');

  state = reducer(state, { type: 'START_CHAT', cwd: '/workspace', executionMode: 'worktree' });
  const nextTileId = activeDraftTileId(state);
  assert.ok(nextTileId);
  assert.notEqual(nextTileId, tileId);
  state = reducer(state, write(`draft:${nextTileId}`, { text: 'next draft' }));

  assert.equal(state.composerDrafts[`draft:${nextTileId}`]?.text, 'next draft');
  assert.equal(state.composerDrafts['chat:created']?.text, 'promoted draft');
});

test('a chat promoted into its own tab does not alias the draft tile it leaves behind', () => {
  let state: AppState = {
    ...initialState,
    mainView: 'session',
    sessions: { a: sessionSummary('a') },
  };
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'a' });
  state = reducer(state, {
    type: 'SPLIT_TILE',
    targetTileId: null,
    edge: 'right',
    appSessionId: null,
  });
  const tileId = activeDraftTileId(state);
  assert.ok(tileId);
  state = reducer(state, write(`draft:${tileId}`, { text: 'mission draft' }));
  for (const action of sendCompose('c2')) state = reducer(state, action);
  state = reducer(state, {
    type: 'SESSION_CREATED',
    clientRef: 'c2',
    session: { ...sessionSummary('mission'), sessionPurpose: 'mission-control' },
  });

  assert.equal(state.composerDraftAliases[`draft:${tileId}`], undefined);
  assert.equal(state.composerDrafts['chat:mission'], undefined);
});

test('closing a draft tile removes only its draft, while archive keeps a chat draft', () => {
  const tileId = activeDraftTileId({ ...initialState, mainView: 'session' });
  assert.ok(tileId);
  let state: AppState = {
    ...initialState,
    mainView: 'session',
    sessions: { a: sessionSummary('a') },
  };
  state = reducer(state, write(`draft:${tileId}`, { text: 'tile draft' }));
  state = reducer(state, write('chat:a', { text: 'chat draft' }));
  state = reducer(state, { type: 'OPEN_AUTOMATIONS' });
  assert.equal(state.composerDrafts[`draft:${tileId}`], undefined);
  assert.equal(state.composerDrafts['chat:a']?.text, 'chat draft');

  const archived = reducer(state, organized(state, 'a', { archivedAt: 1 }));
  assert.equal(archived.composerDrafts['chat:a']?.text, 'chat draft');
  const deleted = reducer(state, organized(state, 'a', { deletedAt: 1 }));
  assert.equal(deleted.composerDrafts['chat:a'], undefined);
});

test('scoped session lists never prune drafts; complete catalogs prune confirmed-gone chats', () => {
  const withDraft: AppState = {
    ...initialState,
    sessions: { gone: sessionSummary('gone'), kept: sessionSummary('kept') },
    listConfirmedSessionIds: null,
    composerDrafts: {
      'chat:gone': draft({ text: 'keep until catalog' }),
      'chat:kept': draft({ text: 'kept' }),
    },
  };
  const scoped = reducer(withDraft, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept')],
    earlierSessionsByCwd: {},
  });
  assert.equal(scoped.composerDrafts['chat:gone']?.text, 'keep until catalog');

  const disconnected = reducer(scoped, { type: 'SET_CONNECTION', status: 'error' });
  assert.equal(disconnected.composerDrafts['chat:gone']?.text, 'keep until catalog');

  const catalog = reducer(scoped, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept')],
    earlierSessionsByCwd: {},
    catalogComplete: true,
  });
  assert.equal(catalog.composerDrafts['chat:gone'], undefined);
  assert.equal(catalog.composerDrafts['chat:kept']?.text, 'kept');
});

test('a locally created chat survives a complete catalog that raced its creation', () => {
  let state = reducer(initialState, {
    type: 'SESSION_CREATED',
    clientRef: 'other-window',
    session: sessionSummary('racing'),
  });
  state = reducer(state, write('chat:racing', { text: 'post-submit draft' }));

  const staleCatalog = reducer(state, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept')],
    earlierSessionsByCwd: {},
    catalogComplete: true,
  });
  assert.equal(staleCatalog.composerDrafts['chat:racing']?.text, 'post-submit draft');
  assert.equal(staleCatalog.sessions.racing?.appSessionId, 'racing');

  const seenCatalog = reducer(staleCatalog, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept'), sessionSummary('racing')],
    earlierSessionsByCwd: {},
    catalogComplete: true,
  });
  const goneCatalog = reducer(seenCatalog, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept')],
    earlierSessionsByCwd: {},
    catalogComplete: true,
  });
  assert.equal(goneCatalog.composerDrafts['chat:racing'], undefined);
});

test('draft cleanup discards every removed item once, including shared paths', (t) => {
  const images: string[] = [];
  const files: string[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      droidex: {
        discardImage: async (path: string) => {
          images.push(path);
        },
        discardAttachment: async (path: string) => {
          files.push(path);
        },
      },
    },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  const kept = draft({
    text: 'kept',
    images: [{ id: 'kept-image', path: '/objects/shared.png', sequence: 0 }],
    pastedFiles: [
      { id: 'kept-file', path: '/objects/shared.txt', name: 'shared.txt', sequence: 1 },
    ],
  });
  const removed = draft({
    text: 'removed',
    images: [
      { id: 'shared-image', path: '/objects/shared.png', sequence: 0 },
      { id: 'orphan-image', path: '/objects/orphan.png', sequence: 1 },
    ],
    pastedFiles: [
      { id: 'shared-file', path: '/objects/shared.txt', name: 'shared.txt', sequence: 2 },
      { id: 'orphan-file', path: '/objects/orphan.txt', name: 'orphan.txt', sequence: 3 },
    ],
  });
  settleComposerDraftLifecycle(
    { ...initialState, composerDrafts: { 'chat:gone': removed, 'chat:kept': kept } },
    { ...initialState, composerDrafts: { 'chat:kept': kept } },
  );

  assert.deepEqual(images, ['/objects/shared.png', '/objects/orphan.png']);
  assert.deepEqual(files, ['/objects/shared.txt', '/objects/orphan.txt']);
});
