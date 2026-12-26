import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedChildIndex } from './PromptInput';
import type { ChildSessionInfo } from '../hooks/storeChildSession';
import {
  queuedSend,
  shouldResumeQueuedPromptAfterUpdate,
} from './composer/useQueuedPromptDelivery';
import { chooseDesignSystem, designSystemChoice } from '../features/canvas/designSystemChoices';
import { canvasContextOf } from '../features/canvas/framePins';

function childSession(
  id: string,
  startedAt: number,
  status: ChildSessionInfo['status'] = 'running',
): ChildSessionInfo {
  return {
    parentAppSessionId: 'parent',
    childSessionId: id,
    role: 'worker',
    status,
    modelId: 'model',
    transcriptAvailable: true,
    startedAt,
  };
}

test('selected child ordinal reuses ordering until the immutable child map changes', () => {
  let orderingReads = 0;
  const timedChild = (id: string, startedAt: number): ChildSessionInfo => ({
    ...childSession(id, startedAt),
    get startedAt() {
      orderingReads += 1;
      return startedAt;
    },
  });
  const children = {
    first: timedChild('first', 20),
    second: timedChild('second', 10),
    third: timedChild('third', 30),
  };
  const selection = { parentAppSessionId: 'parent', childSessionId: 'first' };

  assert.equal(selectedChildIndex('parent', null, children), -1);
  assert.equal(selectedChildIndex('other-parent', selection, children), -1);
  assert.equal(
    selectedChildIndex('parent', { ...selection, childSessionId: 'missing' }, children),
    -1,
  );
  assert.equal(orderingReads, 0);

  assert.equal(selectedChildIndex('parent', selection, children), 1);
  const initialOrderingReads = orderingReads;
  assert.ok(initialOrderingReads > 0);
  assert.equal(selectedChildIndex('parent', selection, children), 1);
  assert.equal(orderingReads, initialOrderingReads);

  const changedChildren = { ...children, third: timedChild('third', 30) };
  assert.equal(selectedChildIndex('parent', selection, changedChildren), 1);
  assert.ok(orderingReads > initialOrderingReads);
});

test('an idle queued prompt resumes only when an update window returns control', () => {
  assert.equal(shouldResumeQueuedPromptAfterUpdate(true, false, false, true, 'presented'), true);
  assert.equal(shouldResumeQueuedPromptAfterUpdate(true, false, false, true, 'downloaded'), false);
  assert.equal(shouldResumeQueuedPromptAfterUpdate(false, false, false, true, 'presented'), false);
  assert.equal(shouldResumeQueuedPromptAfterUpdate(true, false, true, true, 'presented'), false);
  assert.equal(shouldResumeQueuedPromptAfterUpdate(true, false, false, false, 'presented'), false);
});

test('request A queued under kit v1 stays pinned when the user selects v2 before A executes', () => {
  const kit = (version: number) => ({
    ref: { id: 'kit_ocean', version, mode: 'dark' as const },
    name: 'Ocean',
  });
  const composed = () =>
    canvasContextOf([], {
      designSystem: designSystemChoice('cv_queue')?.ref ?? null,
      imageAssetIds: [],
    });
  chooseDesignSystem('cv_queue', kit(1));
  const requestA = {
    id: 'q-a',
    text: 'Make it calmer',
    skills: [],
    files: [],
    canvasContext: composed(),
  };

  chooseDesignSystem('cv_queue', kit(2));

  assert.deepEqual(queuedSend(requestA).options.canvasContext?.designSystem, kit(1).ref);
  assert.deepEqual(composed()?.designSystem, kit(2).ref);
  chooseDesignSystem('cv_queue', null);
});
