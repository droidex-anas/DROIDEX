import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

class DocImage extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string,
  ) {
    super();
  }

  override eq(other: DocImage): boolean {
    return other.src === this.src && other.alt === this.alt;
  }

  toDOM(view: EditorView): HTMLElement {
    const image = document.createElement('img');
    image.src = this.src;
    image.alt = this.alt;
    image.className = 'inline-block max-w-full rounded-md align-middle';
    image.addEventListener('load', () => {
      view.requestMeasure();
    });
    return image;
  }
}

// Web images draw in place; one being edited, or a file path, stays as its text.
function buildImages(state: EditorState): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const { from: selFrom, to: selTo } = state.selection.main;
  syntaxTree(state).iterate({
    enter: ({ name, from, to, node }) => {
      if (name !== 'Image') return;
      const url = node.getChild('URL');
      if (!url) return;
      // A document opens with its caret at the start, which edits nothing yet.
      const editing = !state.readOnly && selTo > 0 && selFrom <= to && selTo >= from;
      if (editing) return;
      const src = state.doc.sliceString(url.from, url.to).replace(/^<(.*)>$/, '$1');
      if (!/^https?:\/\//i.test(src)) return;
      const alt = /^!\[([^\]]*)/.exec(state.doc.sliceString(from, to))?.[1] ?? '';
      ranges.push(Decoration.replace({ widget: new DocImage(src, alt) }).range(from, to));
    },
  });
  return Decoration.set(ranges, true);
}

export const docImages = StateField.define<DecorationSet>({
  create: buildImages,
  update: (current, tr) =>
    tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      ? buildImages(tr.state)
      : current,
  provide: (field) => EditorView.decorations.from(field),
});
