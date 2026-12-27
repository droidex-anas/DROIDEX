import assert from 'node:assert/strict';
import test from 'node:test';
import { queuedSend } from './composer/useQueuedPromptDelivery';
import { chooseDesignSystem, designSystemChoice } from '../features/canvas/designSystemChoices';
import { canvasContextOf } from '../features/canvas/framePins';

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
