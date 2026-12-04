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

test('a target switch while attachments settle aborts before pinning', async (t) => {
  const previousWindow = globalThis.window;
  let pinCalls = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      droidex: {
        commitAttachments: async () => {
          pinCalls += 1;
        },
      },
    },
  });
  t.after(() => {
    if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
    else
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: previousWindow,
      });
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
  const previousWindow = globalThis.window;
  let pinned: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      droidex: {
        commitAttachments: async (paths: string[]) => {
          pinned = paths;
        },
      },
    },
  });
  t.after(() => {
    if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
    else
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: previousWindow,
      });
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
