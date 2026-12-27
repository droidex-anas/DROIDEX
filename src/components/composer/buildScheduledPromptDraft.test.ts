import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultAutomationDraft } from '../../features/automations/schedule';
import { splitPastedTexts } from '../../lib/pastedText';
import { buildScheduledPromptDraft, type ScheduledPromptDraft } from './buildScheduledPromptDraft';

const defaults = defaultAutomationDraft(null, null, null);
const draft: ScheduledPromptDraft = {
  input: '  Continue\n the review  ',
  pastedTexts: [],
  libraryFileCount: 0,
  visualizeSelected: false,
  activeSkills: [],
  provider: 'droid',
  isFastCommand: false,
};
const schedule = { appSessionId: 'original-chat', runAt: 1_800_000_000_000, timezone: 'UTC' };

test('a pasted text is scheduled inside the prompt, while Library files are refused', () => {
  const scheduled = buildScheduledPromptDraft({
    draft: { ...draft, input: 'Sum this up', pastedTexts: [{ text: 'one\ntwo' }] },
    paths: [],
    defaults,
    ...schedule,
  });
  assert.deepEqual(splitPastedTexts(scheduled.prompt), {
    text: 'Sum this up',
    pastedTexts: [{ text: 'one\ntwo' }],
  });
  assert.equal(scheduled.title, 'Sum this up');

  assert.throws(
    () =>
      buildScheduledPromptDraft({
        draft: { ...draft, libraryFileCount: 1 },
        paths: [],
        defaults,
        ...schedule,
      }),
    { message: 'Library files cannot be scheduled yet. Remove them, or send this prompt now.' },
  );
});
