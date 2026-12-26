import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { ComposerDraftKey } from '../../features/composer-drafts/composerDrafts';
import {
  composerDraftStagingEntry,
  rekeyComposerDraftStaging,
} from '../../features/composer-drafts/composerDraftStaging';
import { activeDraftTileId } from '../../features/tabs/tabNavigation';
import {
  initialState,
  reducer,
  StaticStoreProvider,
  type Action,
  type AppState,
} from '../../hooks/useStore';
import { sessionSummary } from '../../test/sessionSummary';
import { useComposerDraft } from './useComposerDraft';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function installDom(
  t: test.TestContext,
  saveAttachment: (name: string) => Promise<string>,
  discarded: string[],
) {
  const document = {
    nodeType: 9,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  const window = {
    document,
    HTMLIFrameElement: class {},
    droidex: {
      saveAttachment,
      discardAttachment: async (path: string) => {
        discarded.push(path);
      },
      discardImage: async (path: string) => {
        discarded.push(path);
      },
    },
  };
  const globals = {
    window,
    document,
    IS_REACT_ACT_ENVIRONMENT: true,
    FileReader: class {
      result = 'data:text/plain;base64,eA==';
      onload = () => {};
      onerror = () => {};
      readAsDataURL() {
        queueMicrotask(() => this.onload());
      }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return document;
}

function mountDraftHarness(
  t: test.TestContext,
  initialKey: ComposerDraftKey,
  baseState: AppState,
  document: unknown,
) {
  const container = {
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: document,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    addEventListener() {},
    removeEventListener() {},
    textContent: '',
  };
  // React's DOM type expects a real element; this harness supplies the minimal node protocol.
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the harness implements only the DOM node protocol React uses
  const root = createRoot(container as unknown as HTMLElement);
  let draft!: ReturnType<typeof useComposerDraft>;
  let state = baseState;
  let dispatch!: React.Dispatch<Action>;
  function Probe({ draftKey }: { draftKey: ComposerDraftKey }) {
    draft = useComposerDraft(draftKey, 'original');
    return null;
  }
  function Harness({ draftKey }: { draftKey: ComposerDraftKey }) {
    const [current, reduceAction] = useReducer(reducer, baseState);
    state = current;
    dispatch = reduceAction;
    return createElement(StaticStoreProvider, {
      state: current,
      dispatch: reduceAction,
      children: createElement(Probe, { draftKey }),
    });
  }
  const render = async (draftKey: ComposerDraftKey) => {
    await act(async () => root.render(createElement(Harness, { draftKey })));
  };
  return {
    render,
    draft: () => draft,
    state: () => state,
    dispatch: (action: Action) => dispatch(action),
  };
}

function chatState(): AppState {
  return {
    ...initialState,
    sessions: { a: sessionSummary('a'), b: sessionSummary('b') },
  };
}

test('a paste that settles after a chat switch lands in its originating chat only', async (t) => {
  const save = deferred<string>();
  const saveRequested = deferred<void>();
  const discarded: string[] = [];
  const document = installDom(
    t,
    () => {
      saveRequested.resolve();
      return save.promise;
    },
    discarded,
  );
  const harness = mountDraftHarness(t, 'chat:a', chatState(), document);
  await harness.render('chat:a');

  await act(async () => {
    harness.draft().fileAttachments.addBlob(new File(['x'], 'note.txt', { type: 'text/plain' }));
    await saveRequested.promise;
  });
  await harness.render('chat:b');
  await act(async () => {
    save.resolve('/objects/note.txt');
    await tick();
  });

  assert.equal(harness.state().composerDrafts['chat:a']?.pastedFiles.length, 1);
  assert.equal(harness.state().composerDrafts['chat:a']?.pastedFiles[0]?.path, '/objects/note.txt');
  assert.equal(harness.state().composerDrafts['chat:b'], undefined);
  assert.deepEqual(discarded, []);
});

test('a queued prompt taken back to edit joins the draft, its durable files owned and discardable', async (t) => {
  const discarded: string[] = [];
  const document = installDom(t, async () => '/objects/unused.txt', discarded);
  const harness = mountDraftHarness(t, 'chat:a', chatState(), document);
  await harness.render('chat:a');
  const image = `/home/u/chat-attachments/objects/${'a'.repeat(64)}.png`;
  const file = `/home/u/chat-attachments/objects/${'b'.repeat(64)}.pdf`;

  await act(async () => {
    harness.draft().appendAttachedPaths(['/workspace/notes.txt']);
    harness.draft().appendAttachedPaths([file, image]);
  });

  const draft = harness.state().composerDrafts['chat:a'];
  assert.deepEqual(
    draft?.attachedFiles.map((item) => item.path),
    ['/workspace/notes.txt'],
  );
  assert.deepEqual(
    draft?.pastedFiles.map((item) => [item.path, item.name]),
    [[file, '']],
  );
  assert.deepEqual(
    draft?.images.map((item) => item.path),
    [image],
  );

  await act(async () => {
    harness.draft().imageAttachments.remove(draft?.images[0]?.id ?? '');
  });
  await act(async () => {
    harness.draft().fileAttachments.remove(draft?.pastedFiles[0]?.id ?? '');
  });
  assert.deepEqual(discarded, [image, file]);
});

test('a paste settling during submit is synchronously visible without becoming a user edit', async (t) => {
  const save = deferred<string>();
  const saveRequested = deferred<void>();
  const discarded: string[] = [];
  const document = installDom(
    t,
    () => {
      saveRequested.resolve();
      return save.promise;
    },
    discarded,
  );
  const submitState: AppState = {
    ...chatState(),
    sessions: { ...chatState().sessions, submit: sessionSummary('submit') },
  };
  const harness = mountDraftHarness(t, 'chat:submit', submitState, document);
  await harness.render('chat:submit');

  await act(async () => {
    harness.draft().fileAttachments.addBlob(new File(['x'], 'note.txt', { type: 'text/plain' }));
    await saveRequested.promise;
  });
  const cutoff = harness.draft().intakeSequence();
  const revision = harness.draft().revision();
  const ready = harness.draft().fileAttachments.whenReady(cutoff);

  // Resolve outside act so React cannot flush the draft record before whenReady reads it.
  save.resolve('/objects/note.txt');
  const files = await ready;

  assert.deepEqual(
    files.map((file) => [file.path, file.name]),
    [['/objects/note.txt', 'note.txt']],
  );
  assert.equal(harness.draft().revision(), revision);
  await act(async () => {
    await tick();
  });
  assert.equal(harness.state().composerDrafts['chat:submit']?.pastedFiles.length, 1);
});

test('a paste settling after its chat is deleted discards the new uncommitted object', async (t) => {
  const save = deferred<string>();
  const saveRequested = deferred<void>();
  const discarded: string[] = [];
  const document = installDom(
    t,
    () => {
      saveRequested.resolve();
      return save.promise;
    },
    discarded,
  );
  const harness = mountDraftHarness(t, 'chat:a', chatState(), document);
  await harness.render('chat:a');

  await act(async () => {
    harness.draft().fileAttachments.addBlob(new File(['x'], 'note.txt', { type: 'text/plain' }));
    await saveRequested.promise;
  });
  await act(async () => {
    harness.dispatch({
      type: 'chats.organization',
      imported: true,
      chats: { a: { deletedAt: 1 } },
    });
  });
  await act(async () => {
    save.resolve('/objects/note.txt');
    await tick();
  });

  assert.equal(harness.state().composerDrafts['chat:a'], undefined);
  assert.deepEqual(discarded, ['/objects/note.txt']);
});

test('a paste in flight across draft promotion settles into the created chat', async (t) => {
  const save = deferred<string>();
  const saveRequested = deferred<void>();
  const discarded: string[] = [];
  const document = installDom(
    t,
    () => {
      saveRequested.resolve();
      return save.promise;
    },
    discarded,
  );
  const base = { ...initialState, mainView: 'session' as const };
  const tileId = activeDraftTileId(base);
  assert.ok(tileId);
  const draftKey = `draft:${tileId}` as const;
  const harness = mountDraftHarness(t, draftKey, base, document);
  await harness.render(draftKey);

  await act(async () => {
    harness.draft().fileAttachments.addBlob(new File(['x'], 'note.txt', { type: 'text/plain' }));
    harness.draft().setInput('promoted words');
    await saveRequested.promise;
  });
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
    { type: 'SESSION_CREATED', clientRef: 'c1', session: sessionSummary('created') },
  ] satisfies Action[]) {
    await act(async () => {
      harness.dispatch(action);
    });
  }
  assert.equal(harness.draft().input, 'promoted words');
  rekeyComposerDraftStaging(draftKey, 'chat:created');
  await act(async () => {
    save.resolve('/objects/note.txt');
    await tick();
  });

  assert.equal(harness.state().composerDrafts['chat:created']?.pastedFiles.length, 1);
  assert.equal(harness.state().composerDrafts[draftKey], undefined);
  assert.deepEqual(discarded, []);
});

test('draft staging rekeys preserve the same in-flight sequence owner', () => {
  const key = 'draft:tile-staging' as const;
  const before = composerDraftStagingEntry(key, 2);
  assert.equal(before.nextSequence, 2);
  rekeyComposerDraftStaging(key, 'chat:created-staging');
  assert.equal(composerDraftStagingEntry('chat:created-staging'), before);
});
