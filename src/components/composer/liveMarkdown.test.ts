import assert from 'node:assert/strict';
import test from 'node:test';

import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { buildMarkdownDecorations } from './liveMarkdownDecorations';
import { liveMarkdown } from './liveMarkdown';

function editorState(doc: string, caret = doc.length): EditorState {
  const state = EditorState.create({
    doc,
    selection: { anchor: caret },
    extensions: liveMarkdown(),
  });
  // A new state parses for 20 ms at most, which a busy machine can overrun. The
  // editor redraws once the rest is parsed; here an empty update takes it over.
  assert.ok(ensureSyntaxTree(state, doc.length, 10_000));
  return state.update({}).state;
}

function scanDecorations(state: EditorState) {
  const decorations = buildMarkdownDecorations(state);
  const classes = new Set<string>();
  const styled = new Map<string, string[]>();
  const blockReplacements: string[] = [];
  decorations.all.between(0, state.doc.length, (from, to, value) => {
    const className = typeof value.spec.class === 'string' ? value.spec.class : null;
    if (className !== null) {
      classes.add(className);
      const texts = styled.get(className) ?? [];
      texts.push(state.doc.sliceString(from, to));
      styled.set(className, texts);
    }
    if (value.spec.block === true) blockReplacements.push(state.doc.sliceString(from, to));
  });
  const hiddenRanges: Array<{ from: number; to: number; text: string }> = [];
  decorations.hidden.between(0, state.doc.length, (from, to) => {
    hiddenRanges.push({ from, to, text: state.doc.sliceString(from, to) });
  });
  hiddenRanges.sort((left, right) => left.from - right.from || left.to - right.to);
  return {
    classes,
    blockReplacements,
    hiddenTexts: hiddenRanges.map((range) => range.text),
    styledTexts(className: string) {
      return styled.get(className) ?? [];
    },
  };
}

test('live markdown decorates GFM strikethrough and task markers', () => {
  const state = editorState('~~gone~~\n\n- [x] done\n- [ ] open');
  const scan = scanDecorations(state);

  assert.deepEqual(scan.styledTexts('cm-md-strike'), ['~~gone~~']);
  assert.deepEqual(scan.styledTexts('cm-md-task-done'), ['[x]']);
  assert.deepEqual(scan.styledTexts('cm-md-task'), ['[ ]']);
  assert.deepEqual(scan.hiddenTexts, ['~~', '~~']);
});
