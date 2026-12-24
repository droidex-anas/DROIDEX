// The composer's editing surface: a CodeMirror view that renders markdown live
// (see liveMarkdown.ts) and reports its text and caret upward, so the composer
// state in PromptInput stays the single owner of the draft. Text flows down
// only as external edits — seeds, history recall, formatting actions — and the
// editor is the only writer while the user types.

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { Compartment, EditorState, type Transaction } from '@codemirror/state';
import { EditorView, placeholder as cmPlaceholder } from '@codemirror/view';
import {
  caretFollowsInsets,
  composerInsetTargetsChanged,
  linkHrefAt,
  liveMarkdown,
} from './liveMarkdown';
import { diffEdit } from './composerEditorSync';
import { inlineSkills, setSkillLabels, type SkillLabels } from './inlineSkills';
import { isLongPaste } from '../../lib/pastedText';
import { noteComposerInteractive } from '../../lib/rendererPerf';

export interface ComposerHandle {
  focus(): void;
  select(start: number, end?: number): void;
  selection(): { start: number; end: number };
  // Types text over the selection, as if the user had typed it.
  insert(text: string): void;
  // The address of the link under a screen point, so a right-click on a link in
  // the draft can offer to open or copy it.
  linkAt(x: number, y: number): string | null;
}

interface ComposerEditorProps {
  value: string;
  placeholder: string;
  // Owned horizontal padding: the field's lead and trail, plus the width of
  // the skill/plugin chips sharing the draft's first line.
  leadPx: number;
  trailPx: number;
  indentPx: number;
  ariaLabel: string;
  // What a chip reads for each skill the prompt can name: inline code naming one
  // draws as its chip.
  skillLabels: SkillLabels;
  onChange: (text: string) => void;
  onCaret: (caret: number) => void;
  // Text pasted or dropped into the draft, which now reads `text`.
  onPasted: (text: string, from: number, to: number) => void;
  // Capture-phase keydown from inside the editor: the composer decides (and
  // prevents) Enter-to-send, menu navigation, and formatting shortcuts before
  // the editor's own keymap sees them.
  onKeyDown: (event: KeyboardEvent) => void;
  onContextMenu: (event: React.MouseEvent) => void;
  onPasteFiles: (files: File[]) => void;
  // A paste too long to sit in the draft.
  onPasteLongText: (text: string) => void;
  // The editor loads lazily; edits queued before it exists apply on this.
  onReady: () => void;
}

const ComposerEditor = forwardRef<ComposerHandle, ComposerEditorProps>(function ComposerEditor(
  {
    value,
    placeholder,
    leadPx,
    trailPx,
    indentPx,
    ariaLabel,
    skillLabels,
    onChange,
    onCaret,
    onPasted,
    onKeyDown,
    onContextMenu,
    onPasteFiles,
    onPasteLongText,
    onReady,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const placeholderCompartment = useRef(new Compartment());
  const insetTargetsRef = useRef({ leadPx, trailPx, indentPx });
  insetTargetsRef.current = { leadPx, trailPx, indentPx };
  // External syncs dispatch with this flag up so the update listener reports
  // them as value changes, not as user typing (which would reset history
  // recall mode in the composer).
  const applyingExternal = useRef(false);
  const callbacks = {
    onChange,
    onCaret,
    onPasted,
    onKeyDown,
    onPasteFiles,
    onPasteLongText,
    onReady,
  };
  const propsRef = useRef(callbacks);
  propsRef.current = callbacks;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    noteComposerInteractive();
    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          liveMarkdown(),
          inlineSkills(skillLabels),
          caretFollowsInsets(insetTargetsRef.current),
          EditorView.lineWrapping,
          placeholderCompartment.current.of(cmPlaceholder(placeholder)),
          EditorView.contentAttributes.of({
            'aria-label': ariaLabel,
            'aria-multiline': 'true',
            spellcheck: 'true',
            autocorrect: 'off',
            autocapitalize: 'off',
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !applyingExternal.current) {
              propsRef.current.onChange(update.state.doc.toString());
            }
            applyingExternal.current = false;
            const brought = (transaction: Transaction) =>
              transaction.isUserEvent('input.paste') || transaction.isUserEvent('input.drop');
            if (update.transactions.some(brought)) {
              update.changes.iterChangedRanges((_fromA, _toA, from, to) => {
                propsRef.current.onPasted(update.state.doc.toString(), from, to);
              });
            }
            if (update.docChanged || update.selectionSet) {
              propsRef.current.onCaret(update.state.selection.main.head);
            }
          }),
        ],
      }),
      parent: host,
    });
    viewRef.current = view;
    // The composer's keydown handling runs before the editor's: capture on the
    // host sees events headed for the content element first, and stopping
    // propagation keeps the editor keymap out of keys it must not interpret.
    const onHostKeyDown = (event: KeyboardEvent) => {
      propsRef.current.onKeyDown(event);
    };
    const onHostPaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      const text = event.clipboardData?.getData('text/plain') ?? '';
      // A rendered table's cell takes its own paste.
      const intoTable =
        event.target instanceof HTMLElement && event.target.closest('.cm-md-tableframe') !== null;
      if (files.length === 0 && (intoTable || !isLongPaste(text))) return;
      event.preventDefault();
      event.stopPropagation();
      if (files.length > 0) {
        propsRef.current.onPasteFiles(files);
        return;
      }
      // Like any paste, it takes the place of what was selected.
      if (!view.state.selection.main.empty) view.dispatch(view.state.replaceSelection(''));
      propsRef.current.onPasteLongText(text);
    };
    host.addEventListener('keydown', onHostKeyDown, true);
    host.addEventListener('paste', onHostPaste, true);
    propsRef.current.onReady();
    return () => {
      host.removeEventListener('keydown', onHostKeyDown, true);
      host.removeEventListener('paste', onHostPaste, true);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the imperative editor mounts once and reads event callbacks through propsRef; ariaLabel and the first skill labels are read at mount
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: placeholderCompartment.current.reconfigure(cmPlaceholder(placeholder)),
    });
  }, [placeholder]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setSkillLabels.of(skillLabels) });
  }, [skillLabels]);

  // External text (seeds, history recall, formatting) edits the document.
  // Typing never comes through here: the editor already holds that text.
  // Only the changed span is dispatched, so the caret keeps its place instead
  // of being thrown to the end of the draft.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const edit = diffEdit(view.state.doc.toString(), value);
    if (!edit) return;
    applyingExternal.current = true;
    view.dispatch({ changes: edit, scrollIntoView: true });
  }, [value]);

  // Chips over the first line indent the whole draft block; the theme adds
  // this to the content padding it owns. The editor receives the same numbers
  // so it can redraw the caret through the padding ease without measuring style.
  useLayoutEffect(() => {
    hostRef.current?.style.setProperty('--composer-indent', `${String(indentPx)}px`);
    viewRef.current?.dispatch({
      effects: composerInsetTargetsChanged.of({ leadPx, trailPx, indentPx }),
    });
  }, [leadPx, trailPx, indentPx]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => viewRef.current?.focus(),
      select: (start: number, end?: number) => {
        const view = viewRef.current;
        if (!view) return;
        const doc = view.state.doc;
        const clamp = (pos: number) => Math.max(0, Math.min(pos, doc.length));
        const anchor = clamp(start);
        const head = end === undefined ? anchor : clamp(end);
        view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
      },
      insert: (text: string) => {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true });
        view.focus();
      },
      selection: () => {
        const selection = viewRef.current?.state.selection.main;
        return selection ? { start: selection.from, end: selection.to } : { start: 0, end: 0 };
      },
      linkAt: (x: number, y: number) => {
        const view = viewRef.current;
        const pos = view?.posAtCoords({ x, y });
        return view && pos != null ? linkHrefAt(view.state, pos) : null;
      },
    }),
    [],
  );

  return (
    <div ref={hostRef} className="w-full text-prose text-primary" onContextMenu={onContextMenu} />
  );
});

export default ComposerEditor;
