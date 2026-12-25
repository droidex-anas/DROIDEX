import assert from 'node:assert/strict';
import test from 'node:test';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { wrappedLines } from './wrappedLines';

test('text typed at a wrapped line break is never drawn as part of the space', () => {
  const doc = `${'word '.repeat(13)}end\nnext words`;
  const breakAt = doc.indexOf('\n');
  const start = EditorState.create({ doc, extensions: [markdown(), wrappedLines] });
  const joined = (changes: { from: number; to?: number; insert: string }) => {
    const { state } = start.update({ changes });
    const spans: string[] = [];
    state.field(wrappedLines).joins.between(0, state.doc.length, (from, to) => {
      spans.push(state.sliceDoc(from, to));
    });
    return spans;
  };
  assert.deepEqual(joined({ from: 0, insert: 'A ' }), ['\n']);
  assert.deepEqual(joined({ from: breakAt + 1, insert: 'X' }), ['\n']);
  assert.deepEqual(joined({ from: breakAt, insert: 'X' }), ['\n']);
  assert.deepEqual(joined({ from: breakAt, to: breakAt + 1, insert: 'Q' }), []);
});
