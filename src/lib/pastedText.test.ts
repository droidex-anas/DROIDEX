import assert from 'node:assert/strict';
import test from 'node:test';
import { isLongPaste, lineCountLabel, splitPastedTexts, withPastedTexts } from './pastedText';

const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}`).join('\n');

test('a paste becomes a chip at 100 lines or 10,000 characters', () => {
  assert.equal(isLongPaste(lines(99)), false);
  assert.equal(isLongPaste(`${lines(99)}\n`), false);
  assert.equal(isLongPaste(lines(100)), true);
  assert.equal(isLongPaste('x'.repeat(9_999)), false);
  assert.equal(isLongPaste('x'.repeat(10_000)), true);
  assert.equal(isLongPaste('\n'.repeat(500)), false);
});

test('a paste is counted the way an editor counts lines', () => {
  assert.equal(lineCountLabel('one'), '1 line');
  assert.equal(lineCountLabel('one\ntwo\n'), '2 lines');
  assert.equal(lineCountLabel(lines(1_200)), '1,200 lines');
});

test('pasted texts come back word for word from the prompt they were sent in', () => {
  const pastes = [
    { text: '  indented\n\n\tand spaced \n' },
    { text: 'a copied prompt:\n<pasted-content>\ninner\n</pasted-content>\nand its end' },
    { text: 'costs $& and $1' },
  ];
  const sent = withPastedTexts('/review this', pastes);
  assert.ok(sent.startsWith('/review this\n\n'));
  assert.deepEqual(splitPastedTexts(sent), { text: '/review this', pastedTexts: pastes });
  assert.deepEqual(splitPastedTexts(withPastedTexts('', pastes)), {
    text: '',
    pastedTexts: pastes,
  });
});

test('quotes come back word for word and stay apart from pastes, whatever tags they hold', () => {
  const carried = [
    {
      text: '    if (lines) {\n\n<b>bold</b>',
      quoted: true,
      reply: 'Close </reply-to-quote> here',
    },
    { text: 'a paste about\n\n<quoted-text>\ninner\n</quoted-text>' },
    { text: 'ends\n</quoted-text>\n\n<pasted-content>\nx\n</pasted-content>', quoted: true },
  ];
  const sent = withPastedTexts('What does this mean here?', carried);
  assert.ok(sent.startsWith('What does this mean here?\n\n<quoted-text>\n    if (lines) {'));
  assert.deepEqual(splitPastedTexts(sent), {
    text: 'What does this mean here?',
    pastedTexts: carried,
  });
});

test('words that only mention the tag are left as they were typed', () => {
  const typed = 'What does <pasted-content> mean here?';
  assert.deepEqual(splitPastedTexts(typed), { text: typed, pastedTexts: [] });
});

test('a tagged block typed as an example is left as it was typed', () => {
  const fenced = 'Why this?\n\n```\n<pasted-content>\ninner\n</pasted-content>\n```';
  assert.deepEqual(splitPastedTexts(fenced), { text: fenced, pastedTexts: [] });
  assert.deepEqual(splitPastedTexts(withPastedTexts(fenced, [{ text: 'real' }])), {
    text: fenced,
    pastedTexts: [{ text: 'real' }],
  });
});

test('a paste sent with only a skill comes back beside the skill', () => {
  assert.deepEqual(
    splitPastedTexts(`/review ${withPastedTexts('', [{ text: 'one' }, { text: 'two' }])}`),
    {
      text: '/review',
      pastedTexts: [{ text: 'one' }, { text: 'two' }],
    },
  );
});
