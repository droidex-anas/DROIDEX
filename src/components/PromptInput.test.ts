import assert from 'node:assert/strict';
import test from 'node:test';
import {
  queuedSend,
  shouldResumeQueuedPromptAfterUpdate,
} from './composer/useQueuedPromptDelivery';
import { chooseDesignSystem, designSystemChoice } from '../features/canvas/designSystemChoices';
import { canvasContextOf } from '../features/canvas/framePins';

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
