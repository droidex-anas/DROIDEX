import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useComposerPromptSchedule } from './useComposerPromptSchedule';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function installCommitAttachments(
  t: test.TestContext,
  commitAttachments: (paths: string[]) => Promise<void>,
) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { droidex: { commitAttachments } },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  });
}

test('a target switch while attachments settle aborts before pinning', async (t) => {
  let pinCalls = 0;
  installCommitAttachments(t, async () => {
    pinCalls += 1;
  });

  const ready = deferred<[paths: string[], ownedPaths: string[]]>();
  let settleCalls = 0;
  let schedule!: ReturnType<typeof useComposerPromptSchedule>;
  const visibleTargetKeyRef = { current: 'primary:a' };
  function Probe() {
    schedule = useComposerPromptSchedule({
      target: { appSessionId: 'a' },
      visibleTargetKey: 'primary:a',
      visibleTargetKeyRef,
      beginSave: () => ({
        draft: {
          input: 'continue this',
          pastedTexts: [],
          libraryFileCount: 0,
          visualizeSelected: false,
          activeSkills: [],
          provider: 'droid',
          isFastCommand: false,
        },
        whenReady: () => ready.promise,
        resetIfUntouched: () => undefined,
        settle: () => {
          settleCalls += 1;
        },
      }),
    });
    return null;
  }
  renderToStaticMarkup(createElement(Probe));

  const save = schedule.save(1_000, 'UTC');
  visibleTargetKeyRef.current = 'primary:b';
  ready.resolve([['/objects/a.png'], ['/objects/a.png']]);

  await assert.rejects(save, /The conversation changed/);
  assert.equal(pinCalls, 0);
  assert.equal(settleCalls, 1);
});

test('an unchanged target pins owned attachments before creating the automation', async (t) => {
  let pinned: string[] = [];
  installCommitAttachments(t, async (paths) => {
    pinned = paths;
  });

  let schedule!: ReturnType<typeof useComposerPromptSchedule>;
  const visibleTargetKeyRef = { current: 'primary:a' };
  function Probe() {
    schedule = useComposerPromptSchedule({
      target: { appSessionId: 'a' },
      visibleTargetKey: 'primary:a',
      visibleTargetKeyRef,
      beginSave: () => ({
        draft: {
          input: 'continue this',
          pastedTexts: [],
          libraryFileCount: 0,
          visualizeSelected: false,
          activeSkills: [],
          provider: 'droid',
          isFastCommand: false,
        },
        whenReady: async () => [['/objects/a.png'], ['/objects/a.png']],
        resetIfUntouched: () => undefined,
        settle: () => undefined,
      }),
    });
    return null;
  }
  renderToStaticMarkup(createElement(Probe));

  // The fake desktop has no sidecar socket, so creation stops there; the pin is
  // the observable handoff this test is ordering.
  await assert.rejects(schedule.save(1_000, 'UTC'), /DROIDEX is not connected/);
  assert.deepEqual(pinned, ['/objects/a.png']);
});

test('a target switch while attachments pin aborts before creating the automation', async (t) => {
  const pinStarted = deferred<void>();
  const pin = deferred<void>();
  installCommitAttachments(t, async () => {
    pinStarted.resolve();
    await pin.promise;
  });

  let schedule!: ReturnType<typeof useComposerPromptSchedule>;
  const visibleTargetKeyRef = { current: 'primary:a' };
  function Probe() {
    schedule = useComposerPromptSchedule({
      target: { appSessionId: 'a' },
      visibleTargetKey: 'primary:a',
      visibleTargetKeyRef,
      beginSave: () => ({
        draft: {
          input: 'continue this',
          pastedTexts: [],
          libraryFileCount: 0,
          visualizeSelected: false,
          activeSkills: [],
          provider: 'droid',
          isFastCommand: false,
        },
        whenReady: async () => [[], ['/objects/a.png']],
        resetIfUntouched: () => undefined,
        settle: () => undefined,
      }),
    });
    return null;
  }
  renderToStaticMarkup(createElement(Probe));

  const save = schedule.save(1_000, 'UTC');
  await pinStarted.promise;
  visibleTargetKeyRef.current = 'primary:b';
  pin.resolve();

  await assert.rejects(save, /The conversation changed/);
});
