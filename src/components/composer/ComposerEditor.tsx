// The composer's editing surface: a CodeMirror view that renders markdown live
// (see liveMarkdown.ts) and reports its text and caret upward, so the composer
// state in PromptInput stays the single owner of the draft. Text flows down
// only as external edits — seeds, history recall, formatting actions — and the
// editor is the only writer while the user types.

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { Compartment, EditorState, Transaction, type Extension } from '@codemirror/state';
import { EditorView, placeholder as cmPlaceholder } from '@codemirror/view';
import {
  caretFollowsInsets,
  composerInsetTargetsChanged,
  linkHrefAt,
  liveMarkdown,
} from './liveMarkdown';
import { diffEdit } from './composerEditorSync';
import type { SkillInfo } from '@droidex/protocol';
import { ghostText } from './ghostText';
import { inlineChips, setKnownSkills } from './inlineSkills';
import { setKnownTeammates } from './teammateMentions';
import { isLongPaste } from '../../lib/pastedText';
import { noteComposerInteractive } from '../../lib/rendererPerf';

export interface ComposerHandle {
  focus(): void;
  select(start: number, end?: number): void;
  selection(): { start: number; end: number };
  /** Every character in the draft was typed: none pasted, dropped, dictated or filled in. */
  isTyped(): boolean;
  // Types text over the selection, as if the user had typed it.
  insert(text: string): void;
  // The address of the link under a screen point, so a right-click on a link in
  // the draft can offer to open or copy it.
  linkAt(x: number, y: number): string | null;
}

// A line break carries plain 'input'; a paste, a drop and a completion carry their own.
const isTyping = (change: Transaction): boolean =>
  !change.docChanged ||
  change.annotation(Transaction.userEvent) === 'input' ||
  change.isUserEvent('input.type') ||
  change.isUserEvent('delete');

interface ComposerEditorProps {
  value: string;
  placeholder: string;
  /** What the user may send next, shown in place of the placeholder. */
  prediction?: string;
  // Owned horizontal padding: the field's lead and trail, plus the width of
  // the skill/plugin chips sharing the draft's first line.
  leadPx: number;
  trailPx: number;
  indentPx: number;
  ariaLabel: string;
  // Read at mount. The composer's own geometry unless the field has another.
  theme?: Extension;
  // The skills the prompt can name: inline code naming one draws as its chip.
  skills: readonly SkillInfo[];
  // The teammates it can name after `@`.
  teammates: readonly SkillInfo[];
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

function emptyFieldText(placeholder: string, prediction: string | undefined): Extension {
  return prediction ? ghostText(prediction) : cmPlaceholder(placeholder);
}

const ComposerEditor = forwardRef<ComposerHandle, ComposerEditorProps>(function ComposerEditor(
  {
    value,
    placeholder,
    prediction,
    leadPx,
    trailPx,
    indentPx,
    ariaLabel,
    theme,
    skills,
    teammates,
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
  const isTyped = useRef(value === '');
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

  // Before paint, so the field never closes up between its placeholder and the editor.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    noteComposerInteractive();
    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          liveMarkdown(theme),
          inlineChips(skills, teammates),
          caretFollowsInsets(insetTargetsRef.current),
          EditorView.lineWrapping,
          placeholderCompartment.current.of(emptyFieldText(placeholder, prediction)),
          EditorView.contentAttributes.of({
            'aria-label': ariaLabel,
            'aria-multiline': 'true',
            spellcheck: 'true',
            autocorrect: 'off',
            autocapitalize: 'off',
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              isTyped.current =
                update.state.doc.length === 0 ||
                (isTyped.current && update.transactions.every(isTyping));
            }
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
    });
    // Attached whole. Given the host, it attaches before it has its theme, and its padding eases in from 0.
    host.append(view.dom);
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
    return () => {
      host.removeEventListener('keydown', onHostKeyDown, true);
      host.removeEventListener('paste', onHostPaste, true);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the imperative editor mounts once and reads event callbacks through propsRef; ariaLabel, theme and the first skills and teammates are read at mount
  }, []);

  useEffect(() => {
    propsRef.current.onReady();
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: placeholderCompartment.current.reconfigure(emptyFieldText(placeholder, prediction)),
    });
  }, [placeholder, prediction]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setKnownSkills.of(skills) });
  }, [skills]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setKnownTeammates.of(teammates) });
  }, [teammates]);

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
      isTyped: () => isTyped.current,
      linkAt: (x: number, y: number) => {
        const view = viewRef.current;
        const pos = view?.posAtCoords({ x, y });
        return view && pos != null ? linkHrefAt(view.state, pos) : null;
      },
    }),
    [],
  );

  return (
    <div
      ref={hostRef}
      className="w-full text-prose text-primary"
      // As tall as a line before the editor is in it, or the chat above grows for a moment and loses its end.
      style={{ minHeight: 'var(--composer-min-height)' }}
      onContextMenu={onContextMenu}
    />
  );
});

export default ComposerEditor;
