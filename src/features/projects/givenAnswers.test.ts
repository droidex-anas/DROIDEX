import test from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptEvent } from '@droidex/protocol';
import { answeredWords, answerRecorded, recordedAnswer, wakeWords } from './givenAnswers';

test("a wake's answer to a question or failure reads as the prompt and the user's words", () => {
  assert.deepEqual(answeredWords(wakeWords('question', 'Keep the old tokenizer?', 'Yes')), {
    prompt: 'Keep the old tokenizer?',
    answer: 'Yes',
  });
  assert.deepEqual(
    answeredWords(wakeWords('failure', 'T2 hit its limit.', 'Wait, then\ncarry on')),
    {
      prompt: 'T2 hit its limit.',
      answer: 'Wait, then\ncarry on',
    },
  );
  assert.equal(answeredWords('Ship the parser today'), null);
});

test("an answer the lead's chat keeps reads as the prompt and the user's choice", () => {
  const row = (kind: TranscriptEvent['kind'], text: string): TranscriptEvent => ({
    id: 'row',
    appSessionId: 'lead',
    sourceSessionId: 'lead',
    role: 'primary',
    kind,
    text,
    ts: 1,
  });
  const prompt = 'T2/W2 wants to deploy: vercel --prod\nWhy: ship it';
  assert.deepEqual(recordedAnswer(row('status', `Asked: ${prompt}\nAnswered: Approve`)), {
    prompt,
    answer: 'Approve',
  });
  // Only DROIDEX's own row: the same words written in the chat stay as written.
  assert.equal(recordedAnswer(row('text', `Asked: ${prompt}\nAnswered: Approve`)), null);
  assert.equal(recordedAnswer(row('status', 'Compacted the conversation')), null);
});

test('an answer is recorded only by a wake that passes on exactly its words', () => {
  const wake = (text: string): TranscriptEvent => ({
    id: 'wake',
    appSessionId: 'lead',
    sourceSessionId: 'lead',
    role: 'primary',
    kind: 'text',
    author: 'user',
    text,
    ts: 1,
  });
  const words = wakeWords('question', 'Keep the old tokenizer?', 'Yes');
  const header =
    'From DROIDEX, not the user: your Project woke you.\n\nThe user sent a message (wake 1):\n';
  assert.equal(answerRecorded([wake(`${header}${words}\n`)], words), true);
  assert.equal(answerRecorded([wake(`${header}${words}\n\nAnother message`)], words), true);
  assert.equal(
    answerRecorded(
      [wake(`${header}${wakeWords('question', 'Keep the old tokenizer?', 'No')}\n`)],
      words,
    ),
    false,
  );
  // An earlier, longer answer to the same question is not this one.
  assert.equal(
    answerRecorded(
      [
        wake(
          `${header}${wakeWords('question', 'Keep the old tokenizer?', 'Yes, with a review')}\n`,
        ),
      ],
      words,
    ),
    false,
  );
  // The lead repeating the question is not the user's answer.
  assert.equal(answerRecorded([{ ...wake(words), author: undefined }], words), false);
});
