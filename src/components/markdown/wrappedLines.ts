import { syntaxTree } from '@codemirror/language';
import {
  Annotation,
  RangeSet,
  RangeValue,
  StateField,
  type ChangeSpec,
  type EditorState,
  type Range,
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

/** Marks a change that brings in a newer copy of the text, rather than typing. */
export const newerCopy = Annotation.define<boolean>();

// A line that ends because the next word would not fit was wrapped by hand or
// by a formatter. A shorter one, or a long unwrapped one, was ended on purpose.
const WRAP_FROM = 64;
const WRAP_TO = 120;

class Space extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const space = document.createElement('span');
    space.textContent = ' ';
    // Where the page wraps here too, it hangs at the end and does not indent the next line.
    space.style.whiteSpace = 'normal';
    return space;
  }
}

class Wrap extends RangeValue {
  // Text typed at either end stays outside.
  override startSide = 1;
  override endSide = -1;
}
const wrap = new Wrap();
const joined = Decoration.replace({ widget: new Space() });

interface WrappedLines {
  wraps: RangeSet<Wrap>;
  /** How far the text has been read for them; the parser may still be on its way. */
  readTo: number;
  joins: DecorationSet;
}

function findWraps({ doc }: EditorState, tree: ReturnType<typeof syntaxTree>, after: number) {
  const found: Range<Wrap>[] = [];
  tree.iterate({
    from: after,
    enter: ({ name, from, to }) => {
      if (name !== 'Paragraph' && name !== 'Task') return;
      for (let line = doc.lineAt(from); line.to < to; ) {
        const next = doc.line(line.number + 1);
        const [, lead, word] = /^([\s>]*)(\S*)/.exec(next.text) ?? ['', '', ''];
        const fits = line.length + 1 + word.length <= WRAP_FROM;
        const isWrap = !fits && line.length <= WRAP_TO && !/( {2}|\\)$/.test(line.text);
        if (isWrap && line.to >= after) found.push(wrap.range(line.to, next.from + lead.length));
        line = next;
      }
      return false;
    },
  });
  return found;
}

// Editing can turn the text around a wrap into something where lines count, such as code.
function joinsIn(state: EditorState, wraps: RangeSet<Wrap>): DecorationSet {
  const tree = syntaxTree(state);
  const ranges: Range<Decoration>[] = [];
  wraps.between(0, state.doc.length, (from, to) => {
    let node: ReturnType<typeof tree.resolve> | null = tree.resolve(from, 1);
    while (node && node.name !== 'Paragraph' && node.name !== 'Task') node = node.parent;
    if (node && node.to >= to) ranges.push(joined.range(from, to));
  });
  return Decoration.set(ranges);
}

function read(state: EditorState, wraps: RangeSet<Wrap>, readTo: number): WrappedLines {
  const tree = syntaxTree(state);
  const all =
    tree.length > readTo
      ? wraps.update({ add: findWraps(state, tree, readTo), sort: true })
      : wraps;
  return { wraps: all, readTo: Math.max(readTo, tree.length), joins: joinsIn(state, all) };
}

/** Turns the wraps of the paragraphs under the selection into real spaces. */
export function unwrapSelection(state: EditorState): ChangeSpec[] {
  const joins = state.field(wrappedLines, false)?.joins;
  if (!joins) return [];
  const { from, to } = state.selection.main;
  const changes: ChangeSpec[] = [];
  let paragraph: { from: number; to: number }[] = [];
  const close = () => {
    if (paragraph.length === 0) return;
    const start = state.doc.lineAt(paragraph[0].from).from;
    const end = state.doc.lineAt(paragraph[paragraph.length - 1].to).to;
    if (from <= end && to >= start) {
      changes.push(...paragraph.map((span) => ({ ...span, insert: ' ' })));
    }
    paragraph = [];
  };
  joins.between(0, state.doc.length, (start, end) => {
    const last = paragraph.at(-1);
    if (last && state.doc.lineAt(start).from !== state.doc.lineAt(last.to).from) close();
    paragraph.push({ from: start, to: end });
  });
  close();
  return changes;
}

/**
 * Lets a paragraph that was wrapped at a column flow to the page's own width.
 * Only the breaks the text came with are drawn as spaces; one typed here stays
 * a new line, and the text itself never changes.
 */
export const wrappedLines = StateField.define<WrappedLines>({
  create: (state) => read(state, RangeSet.of<Wrap>([]), 0),
  update(current, tr) {
    if (tr.docChanged && tr.annotation(newerCopy)) return read(tr.state, RangeSet.of<Wrap>([]), 0);
    if (!tr.docChanged && syntaxTree(tr.startState) === syntaxTree(tr.state)) return current;
    return read(
      tr.state,
      current.wraps.map(tr.changes).update({
        // Something typed over the break is text to show.
        filter: (from, to) => /^\n[\s>]*$/.test(tr.state.sliceDoc(from, to)),
      }),
      Math.min(tr.changes.mapPos(current.readTo, 1), tr.state.doc.length),
    );
  },
  provide: (field) => [
    EditorView.decorations.from(field, ({ joins }) => joins),
    EditorView.atomicRanges.of((view) => view.state.field(field).joins),
  ],
});
