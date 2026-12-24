import assert from 'node:assert/strict';
import test from 'node:test';
import { organized } from '../../test/chatOrganization';
import type { SkillInfo } from '@droidex/protocol';
import { withLocalStorageMap } from '../../test/localStorage';
import type { AppState } from '../../hooks/useStore';
import { initialState, reducer } from '../../hooks/useStore';
import { writeComposerDraft, type ComposerDraft } from './composerDrafts';
import { loadComposerDrafts } from './composerDraftStorage';
import { saveComposerDraftsNow, serializeComposerDrafts } from './composerDraftWriter';
import { bootComposerDrafts, mergeHydratedComposerDrafts } from './composerDraftBoot';
import {
  reconcilePersistedComposerDrafts,
  retainedComposerAttachmentPaths,
} from './composerDraftReconciliation';

const skill: SkillInfo = {
  provider: 'droid',
  kind: 'skill',
  name: 'review',
  description: 'Review the change',
  execution: 'harness',
  location: 'project',
  filePath: '/repo/skills/review/SKILL.md',
};

function draft(text: string): ComposerDraft {
  return {
    text,
    pastedTexts: [
      { id: 'paste', text: 'a long paste' },
      { id: 'quote', text: 'one query', quoted: true },
    ],
    attachedFiles: [{ path: '/objects/document.pdf', sequence: 0 }],
    images: [{ id: 'image', path: '/objects/image.png', sequence: 1 }],
    pastedFiles: [{ id: 'file', path: '/objects/file.txt', name: 'file.txt', sequence: 2 }],
    activeSkills: [skill],
    visualizeSelected: true,
    nextSequence: 3,
  };
}

test('composer draft persistence round-trips metadata only, never image bytes', () => {
  const storage = new Map<string, string>();
  withLocalStorageMap(storage, () => {
    saveComposerDraftsNow({
      'chat:a': draft('restore me'),
    });
    const raw = storage.get('droid-composer-drafts');
    assert.ok(raw);
    assert.equal(raw.includes('data:'), false);
    assert.equal(raw.includes('base64'), false);

    const loaded = loadComposerDrafts();
    assert.equal(loaded['chat:a']?.text, 'restore me');
    assert.deepEqual(loaded['chat:a']?.images, [
      { id: 'image', path: '/objects/image.png', sequence: 1 },
    ]);
    assert.deepEqual(loaded['chat:a']?.activeSkills, [skill]);
    assert.equal(loaded['chat:a']?.nextSequence, 3);
    assert.deepEqual(loaded['chat:a']?.pastedTexts, [
      { id: 'paste', text: 'a long paste' },
      { id: 'quote', text: 'one query', quoted: true },
    ]);
  });
});

test('a draft saved before pasted texts were kept apart still loads', () => {
  const older = { ...draft('typed last week'), pastedTexts: undefined };
  const stored = JSON.stringify({ version: 1, drafts: { 'chat:a': older } });
  withLocalStorageMap({ 'droid-composer-drafts': stored }, () => {
    const loaded = loadComposerDrafts()['chat:a'];
    assert.equal(loaded?.text, 'typed last week');
    assert.deepEqual(loaded?.pastedTexts, []);
  });
});

test('a restored durable file with an unresolved empty name survives save and reload', () => {
  const sha = 'a'.repeat(64);
  const durablePath = `/userdata/chat-attachments/objects/${sha}.pdf`;
  const restored = {
    ...draft('restored queue edit'),
    pastedFiles: [{ id: 'restored', path: durablePath, name: '', sequence: 2 }],
  };
  const storage = new Map<string, string>();
  withLocalStorageMap(storage, () => {
    saveComposerDraftsNow({ 'chat:a': restored });
    const loaded = loadComposerDrafts();
    assert.deepEqual(loaded['chat:a']?.pastedFiles, [
      { id: 'restored', path: durablePath, name: '', sequence: 2 },
    ]);
  });

  const nonDurable = {
    ...restored,
    pastedFiles: [{ id: 'plain', path: '/tmp/plain.pdf', name: '', sequence: 2 }],
  };
  const hostile = new Map<string, string>();
  withLocalStorageMap(hostile, () => {
    saveComposerDraftsNow({ 'chat:a': nonDurable });
    assert.equal(loadComposerDrafts()['chat:a'], undefined);
  });
});

test('composer draft hydration rejects corrupt schemas and base64 payload paths', () => {
  const corrupt = JSON.stringify({
    version: 1,
    drafts: {
      'chat:bad': {
        ...draft('bad'),
        images: [{ id: 'x', path: 'data:image/png;base64,xx', sequence: 0 }],
      },
      'chat:good': draft('good'),
      'chat:shape': { text: 42 },
      'chat:icon': {
        ...draft('bad icon'),
        activeSkills: [{ ...skill, icon: { url: 'data:image/png;base64,xx' } }],
      },
    },
  });
  withLocalStorageMap({ 'droid-composer-drafts': corrupt }, () => {
    assert.deepEqual(Object.keys(loadComposerDrafts()), ['chat:good']);
  });
});

test('startup hydration keeps every valid draft and reconciles all persisted paths', async (t) => {
  const second = {
    ...draft('unconfirmed but valid'),
    attachedFiles: [{ path: '/objects/unconfirmed.pdf', sequence: 0 }],
    images: [{ id: 'z-image', path: '/objects/unconfirmed.png', sequence: 1 }],
    pastedFiles: [],
  };
  const storage = new Map<string, string>();
  withLocalStorageMap(storage, () => {
    saveComposerDraftsNow({ 'chat:a': draft('confirmed'), 'chat:z': second });
    let hydratedKeys: string[] = [];
    let retained: string[] | null = null;
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: globalThis.localStorage,
        droidex: {
          reconcileDraftAttachments: async (paths: string[]) => {
            retained = paths;
          },
        },
      },
    });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, 'window', previous);
      else Reflect.deleteProperty(globalThis, 'window');
    });

    bootComposerDrafts({ ...initialState, listConfirmedSessionIds: ['a'] }, (merge) => {
      hydratedKeys = Object.keys(merge({}, { edited: {}, removed: {} }));
    });
    assert.deepEqual(hydratedKeys.sort(), ['chat:a', 'chat:z']);
    assert.ok(retained?.includes('/objects/unconfirmed.pdf'));
    assert.ok(retained?.includes('/objects/unconfirmed.png'));
    assert.ok(retained?.includes('/objects/document.pdf'));
  });
});

test('hydration honors edits and removals made before the reducer applies it', () => {
  const storage = new Map<string, string>();
  withLocalStorageMap(storage, () => {
    saveComposerDraftsNow({
      'chat:edit': draft('persisted text'),
      'chat:removed': draft('removed before reduce'),
    });
    let state = initialState;
    bootComposerDrafts(state, (merge) => {
      state = reducer(state, {
        type: 'COMPOSER_EDIT',
        key: 'chat:edit',
        update: () => ({ text: 'edited before reduce' }),
      });
      state = reducer(state, organized(state, 'removed', { deletedAt: 1 }));
      state = reducer(state, { type: 'COMPOSER_HYDRATE', merge });
    });

    assert.equal(state.composerDrafts['chat:edit']?.text, 'edited before reduce');
    assert.deepEqual(state.composerDrafts['chat:edit']?.images, [
      { id: 'image', path: '/objects/image.png', sequence: 1 },
    ]);
    assert.equal(state.composerDrafts['chat:removed'], undefined);
  });
});

test('hydration merge preserves early edits and never resurrects early removals', () => {
  const persisted = {
    'chat:edit': draft('persisted text'),
    'chat:removed': draft('removed before hydration'),
  };
  const early = draft('');
  const merged = mergeHydratedComposerDrafts(
    { 'chat:edit': { ...early, text: 'early edit', images: [] } },
    persisted,
    {
      edited: { 'chat:edit': { text: true } },
      removed: { 'chat:removed': true },
    },
  );

  assert.equal(merged['chat:edit']?.text, 'early edit');
  assert.deepEqual(merged['chat:edit']?.images, [
    { id: 'image', path: '/objects/image.png', sequence: 1 },
  ]);
  assert.equal(merged['chat:removed'], undefined);
});

test('editing a draft makes it newest for bounded serialization eviction', () => {
  const written = writeComposerDraft(
    { 'chat:oldest-edit': draft('old'), 'chat:newest-create': draft('new') },
    'chat:oldest-edit',
    () => ({ text: 'edited later' }),
  );

  assert.deepEqual(Object.keys(written), ['chat:newest-create', 'chat:oldest-edit']);
});

test('composer draft serialization is bounded and keeps the freshest drafts', () => {
  const drafts = Object.fromEntries(
    Array.from({ length: 80 }, (_, index) => [`chat:${String(index)}`, draft('x'.repeat(8_000))]),
  );
  const serialized = serializeComposerDrafts(drafts);
  assert.ok(serialized.length <= 256 * 1024);
  const parsed = JSON.parse(serialized) as { drafts: Record<string, unknown> };
  const keys = Object.keys(parsed.drafts);
  assert.ok(keys.length < 80);
  assert.ok(keys.includes('chat:79'));
  assert.equal(keys.includes('chat:0'), false);
});

test('composer draft serialization stores oldest-first and never writes drafts the reader rejects', () => {
  const serialized = serializeComposerDrafts({
    'chat:oldest': draft('old'),
    'chat:newest': draft('new'),
  });
  const parsed = JSON.parse(serialized) as { drafts: Record<string, unknown> };
  assert.deepEqual(Object.keys(parsed.drafts), ['chat:oldest', 'chat:newest']);

  const tooLong = { ...draft('x'.repeat(100 * 1024 + 1)), images: [] };
  const pastedTooLong = {
    ...draft('short'),
    pastedTexts: [{ id: 'paste', text: 'x'.repeat(100 * 1024) }],
  };
  const tooMany = {
    ...draft('many'),
    images: Array.from({ length: 201 }, (_, index) => ({
      id: String(index),
      path: `/objects/${index}.png`,
      sequence: index,
    })),
  };
  const bounded = serializeComposerDrafts({
    'chat:too-long': tooLong,
    'chat:pasted-too-long': pastedTooLong,
    'chat:too-many': tooMany,
    'chat:valid': draft('valid'),
  });
  assert.deepEqual(Object.keys((JSON.parse(bounded) as { drafts: object }).drafts), ['chat:valid']);
});

test('startup reconciliation retains the union of persisted draft and queued attachment paths', async (t) => {
  const state: AppState = {
    ...initialState,
    composerDrafts: { 'chat:a': draft('restore me') },
    promptQueue: {
      'chat:a': [
        {
          id: 'q1',
          text: 'queued',
          skills: [],
          files: ['/objects/image.png', '/objects/queued.bin'],
        },
      ],
    },
  };
  assert.deepEqual(retainedComposerAttachmentPaths(state), [
    '/objects/document.pdf',
    '/objects/image.png',
    '/objects/file.txt',
    '/objects/queued.bin',
  ]);

  let retained: string[] | null = null;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      droidex: {
        reconcileDraftAttachments: async (paths: string[]) => {
          retained = paths;
        },
      },
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  await reconcilePersistedComposerDrafts(state);
  assert.deepEqual(retained, retainedComposerAttachmentPaths(state));
});
