// Unified native live-markdown editor built on CodeMirror 6 (`liveMarkdown`).
// Used across Library documents, Memory entries, Profile personalization,
// Automation prompts, and inline system-document notes so every markdown
// surface shares one editing engine, live formatting, and keyboard model.

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import {
  Compartment,
  EditorState,
  StateField,
  type Extension,
  type Range,
} from '@codemirror/state';
import { insertNewline, redo, undo } from '@codemirror/commands';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Quote,
  RotateCcw,
  SquareCode,
  Table,
  Undo,
  type IconComponent,
} from '@droidex/icons';
import { insertNewlineContinueMarkup, liveMarkdown } from '../composer/liveMarkdown';
import { markdownStyles } from '../composer/liveMarkdownTheme';
import { applyDraftFormat, type DraftFormatAction } from '../../lib/composerFormatting';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../ui/cn';

const utf8 = new TextEncoder();

export type MarkdownEditorVariant = 'editorial' | 'document' | 'field' | 'bare';
export type MarkdownEditorToolbar = 'none' | 'compact' | 'full' | 'floating';

export interface MarkdownCaretPoint {
  x: number;
  y: number;
}

export interface MarkdownEditorHandle {
  focus: () => void;
  getValue: () => string;
  applyFormat: (action: DraftFormatAction) => void;
  scrollToLine: (lineNumber: number) => void;
}

export interface MarkdownEditorProps {
  ref?: Ref<MarkdownEditorHandle>;
  value: string;
  onChange?: (value: string) => void;
  /** Accessible name announced to screen readers. */
  label: string;
  placeholder?: string;
  variant?: MarkdownEditorVariant;
  toolbar?: MarkdownEditorToolbar;
  /** Optional controls rendered on the trailing edge of the top toolbar. */
  toolbarTrailing?: ReactNode;
  readOnly?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  caretAt?: MarkdownCaretPoint | null;
  /** Optional minimum height in pixels for `field` or `document` variants. */
  minHeightPx?: number;
  /** Optional maximum height in pixels before the editor scrolls internally. */
  maxHeightPx?: number;
  maxBytes?: number;
  maxChars?: number;
  showWordCount?: boolean;
  extraExtensions?: Extension[];
  className?: string;
  editorClassName?: string;
  /** Invoked on Mod-Enter. */
  onCommit?: (value: string) => void;
  /** Invoked on Mod-S. */
  onSave?: (value: string) => void;
  onFocus?: () => void;
  onBlur?: (value: string) => void;
}

interface ActiveMarks {
  heading1: boolean;
  heading2: boolean;
  heading3: boolean;
  bulletList: boolean;
  numberedList: boolean;
  taskList: boolean;
  quote: boolean;
}

const EMPTY_MARKS: ActiveMarks = {
  heading1: false,
  heading2: false,
  heading3: false,
  bulletList: false,
  numberedList: false,
  taskList: false,
  quote: false,
};

function detectActiveMarks(state: EditorState): ActiveMarks {
  const line = state.doc.lineAt(state.selection.main.head).text;
  const isTask = /^- \[[ xX]\] /.test(line);
  return {
    heading1: line.startsWith('# '),
    heading2: line.startsWith('## '),
    heading3: line.startsWith('### '),
    taskList: isTask,
    bulletList: line.startsWith('- ') && !isTask,
    numberedList: /^\d+\. /.test(line),
    quote: line.startsWith('> '),
  };
}

function sameMarks(a: ActiveMarks, b: ActiveMarks): boolean {
  return (
    a.heading1 === b.heading1 &&
    a.heading2 === b.heading2 &&
    a.heading3 === b.heading3 &&
    a.bulletList === b.bulletList &&
    a.numberedList === b.numberedList &&
    a.taskList === b.taskList &&
    a.quote === b.quote
  );
}

// In editorial document mode, heading hash prefixes ("# ", "## ", "### ") stay
// hidden even while the caret sits at the start of the heading, so the page
// reads like a real document. Atomic ranges make a single Backspace at the
// start of the heading cleanly unwrap it back to a paragraph.
function buildEditorialHeadingHides(doc: EditorState['doc']): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  let inFence = false;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (/^\s*(`{3,}|~{3,})/.test(line.text)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^( {0,3}#{1,6} )/.exec(line.text);
    if (!match) continue;
    const level = match[1].trim().length;
    ranges.push(Decoration.line({ class: `cm-md-h${String(level)}` }).range(line.from));
    ranges.push(Decoration.replace({}).range(line.from, line.from + match[1].length));
  }
  return Decoration.set(ranges, true);
}

const editorialHeadingField = StateField.define<DecorationSet>({
  create: (state) => buildEditorialHeadingHides(state.doc),
  update(current, tr) {
    return tr.docChanged ? buildEditorialHeadingHides(tr.state.doc) : current;
  },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
});

function createVariantTheme(
  variant: MarkdownEditorVariant,
  minHeightPx?: number,
  maxHeightPx?: number,
): Extension {
  if (variant === 'bare') {
    return EditorView.theme({
      '&': { fontSize: 'inherit' },
      '.cm-scroller': { overflow: 'visible', lineHeight: 'inherit' },
      '.cm-content': { padding: '0' },
      '.cm-line': { padding: '0' },
    });
  }
  if (variant === 'editorial') {
    return EditorView.theme({
      '&': {
        fontSize: 'calc(var(--font-size-prose) * var(--doc-scale, 1))',
        // The same tone as rendered markdown, so editing a document and reading
        // it look like one page.
        color: 'color-mix(in srgb, var(--text) 90%, transparent)',
        minHeight: `${String(minHeightPx ?? 360)}px`,
        ...(maxHeightPx ? { maxHeight: `${String(maxHeightPx)}px` } : {}),
      },
      '.cm-scroller': {
        lineHeight: 'var(--line-height-prose)',
        overflow: maxHeightPx ? 'auto' : 'visible',
        fontFamily: 'inherit',
      },
      '.cm-content': {
        padding: '0 0 96px 0',
        minHeight: `${String(minHeightPx ?? 360)}px`,
        userSelect: 'text',
        WebkitUserSelect: 'text',
        cursor: 'text',
      },
      '.cm-line': { padding: '2px 0' },
      '.cm-md-h1': {
        fontSize: 'calc(var(--font-size-heading) * var(--doc-scale, 1))',
        fontWeight: '600',
        lineHeight: '1.25',
        letterSpacing: '-0.02em',
        paddingTop: '18px',
        paddingBottom: '4px',
      },
      '.cm-md-h2': {
        fontSize: 'calc(var(--font-size-prose) * var(--doc-scale, 1))',
        fontWeight: '600',
        lineHeight: '1.3',
        letterSpacing: '-0.015em',
        paddingTop: '14px',
        paddingBottom: '2px',
      },
      '.cm-md-h3': {
        fontSize: 'calc(var(--font-size-prose) * var(--doc-scale, 1))',
        fontWeight: '600',
        lineHeight: '1.38',
        paddingTop: '10px',
        paddingBottom: '2px',
      },
      '.cm-md-h4': {
        fontSize: 'calc(var(--font-size-prose) * var(--doc-scale, 1))',
        fontWeight: '600',
        lineHeight: '1.4',
        paddingTop: '8px',
      },
      '.cm-md-quote': {
        color: 'var(--text-secondary)',
        fontStyle: 'italic',
        borderLeft: '2px solid var(--divider-strong)',
        paddingLeft: '14px',
      },
      '.cm-md-codeline': {
        fontSize: 'calc(var(--code-font-size) * var(--doc-scale, 1))',
        borderRadius: '4px',
      },
    });
  }
  if (variant === 'document') {
    return EditorView.theme({
      '&': {
        fontSize: 'var(--font-size-prose)',
        minHeight: `${String(minHeightPx ?? 320)}px`,
        ...(maxHeightPx ? { maxHeight: `${String(maxHeightPx)}px` } : {}),
      },
      '.cm-scroller': {
        lineHeight: '1.68',
        overflow: maxHeightPx ? 'auto' : 'visible',
      },
      '.cm-content': {
        padding: '18px 20px 32px 20px',
        minHeight: `${String(minHeightPx ?? 320)}px`,
      },
      '.cm-line': { padding: '2px 0' },
    });
  }
  return EditorView.theme({
    '&': {
      fontSize: 'var(--font-size-body)',
      minHeight: `${String(minHeightPx ?? 120)}px`,
      ...(maxHeightPx ? { maxHeight: `${String(maxHeightPx)}px` } : {}),
    },
    '.cm-scroller': {
      lineHeight: '1.55',
      overflow: maxHeightPx ? 'auto' : 'visible',
    },
    '.cm-content': {
      padding: '10px 14px 14px 14px',
      minHeight: `${String(minHeightPx ?? 120)}px`,
    },
    '.cm-line': { padding: '1px 0' },
  });
}

function dispatchFormat(view: EditorView, action: DraftFormatAction): boolean {
  if (view.state.readOnly) return false;
  const doc = view.state.doc.toString();
  const { from, to } = view.state.selection.main;
  const edited = applyDraftFormat(doc, from, to, action);
  view.dispatch({
    changes: { from: 0, to: doc.length, insert: edited.text },
    selection: { anchor: edited.selectionStart, head: edited.selectionEnd },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
  return true;
}

interface ToolbarItem {
  action: DraftFormatAction;
  icon: IconComponent;
  label: string;
  shortcut?: string;
  markKey?: keyof ActiveMarks;
}

const COMPACT_GROUPS: ToolbarItem[][] = [
  [
    { action: 'bold', icon: Bold, label: 'Bold', shortcut: '⌘B' },
    { action: 'italic', icon: Italic, label: 'Italic', shortcut: '⌘I' },
    { action: 'inlineCode', icon: Code, label: 'Inline code', shortcut: '⌘E' },
    { action: 'link', icon: Link, label: 'Link', shortcut: '⌘K' },
  ],
  [
    { action: 'bulletList', icon: List, label: 'Bulleted list', markKey: 'bulletList' },
    { action: 'numberedList', icon: ListOrdered, label: 'Numbered list', markKey: 'numberedList' },
    { action: 'taskList', icon: ListTodo, label: 'Task list', markKey: 'taskList' },
    { action: 'codeBlock', icon: SquareCode, label: 'Code block' },
  ],
];

const FULL_GROUPS: ToolbarItem[][] = [
  [
    {
      action: 'heading1',
      icon: Heading1,
      label: 'Heading 1',
      shortcut: '⌘⌥1',
      markKey: 'heading1',
    },
    {
      action: 'heading2',
      icon: Heading2,
      label: 'Heading 2',
      shortcut: '⌘⌥2',
      markKey: 'heading2',
    },
    {
      action: 'heading3',
      icon: Heading3,
      label: 'Heading 3',
      shortcut: '⌘⌥3',
      markKey: 'heading3',
    },
  ],
  [
    { action: 'bold', icon: Bold, label: 'Bold', shortcut: '⌘B' },
    { action: 'italic', icon: Italic, label: 'Italic', shortcut: '⌘I' },
    { action: 'inlineCode', icon: Code, label: 'Inline code', shortcut: '⌘E' },
    { action: 'link', icon: Link, label: 'Link', shortcut: '⌘K' },
  ],
  [
    { action: 'bulletList', icon: List, label: 'Bulleted list', markKey: 'bulletList' },
    { action: 'numberedList', icon: ListOrdered, label: 'Numbered list', markKey: 'numberedList' },
    { action: 'taskList', icon: ListTodo, label: 'Task list', markKey: 'taskList' },
    { action: 'quote', icon: Quote, label: 'Quote', markKey: 'quote' },
  ],
  [
    { action: 'codeBlock', icon: SquareCode, label: 'Code block' },
    { action: 'table', icon: Table, label: 'Insert table' },
  ],
];

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function formatBytes(bytes: number): string {
  return bytes % 1024 === 0 ? `${String(bytes / 1024)} KiB` : `${String(bytes)} B`;
}

export function MarkdownEditor({
  ref,
  value,
  onChange,
  label,
  placeholder = 'Start writing…',
  variant = 'field',
  toolbar = 'none',
  toolbarTrailing,
  readOnly = false,
  disabled = false,
  autoFocus = false,
  caretAt = null,
  minHeightPx,
  maxHeightPx,
  maxBytes,
  maxChars,
  showWordCount = false,
  extraExtensions,
  className,
  editorClassName,
  onCommit,
  onSave,
  onFocus,
  onBlur,
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [focused, setFocused] = useState(false);
  const [marks, setMarks] = useState<ActiveMarks>(EMPTY_MARKS);

  const labelComp = useRef(new Compartment());
  const readOnlyComp = useRef(new Compartment());
  const placeholderComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());

  const callbacksRef = useRef({ onChange, onCommit, onSave, onFocus, onBlur });
  callbacksRef.current = { onChange, onCommit, onSave, onFocus, onBlur };

  const effectiveReadOnly = readOnly || disabled;

  const applyFormat = useCallback((action: DraftFormatAction) => {
    const view = viewRef.current;
    if (!view) return;
    dispatchFormat(view, action);
  }, []);

  const scrollToLine = useCallback((lineNumber: number) => {
    const view = viewRef.current;
    if (!view) return;
    const clamped = Math.max(1, Math.min(lineNumber, view.state.doc.lines));
    const line = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 48 }),
    });
    const domAt = view.domAtPos(line.from);
    const el = domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement;
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        viewRef.current?.focus();
      },
      getValue: () => viewRef.current?.state.doc.toString() ?? value,
      applyFormat,
      scrollToLine,
    }),
    [applyFormat, scrollToLine, value],
  );

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          liveMarkdown([
            themeComp.current.of(createVariantTheme(variant, minHeightPx, maxHeightPx)),
            markdownStyles,
          ]),
          EditorView.domEventHandlers({
            keydown(event, editor) {
              if (event.key !== 'Escape') return false;
              const domSelection = window.getSelection();
              const hasDomSelection = Boolean(domSelection && !domSelection.isCollapsed);
              const hasCmSelection = !editor.state.selection.main.empty;
              if (!hasDomSelection && !hasCmSelection) return false;
              domSelection?.removeAllRanges();
              if (hasCmSelection) {
                editor.dispatch({ selection: { anchor: editor.state.selection.main.head } });
              }
              return true;
            },
          }),
          ...(variant === 'editorial' ? [editorialHeadingField] : []),
          EditorView.lineWrapping,
          placeholderComp.current.of(cmPlaceholder(placeholder)),
          labelComp.current.of(EditorView.contentAttributes.of({ 'aria-label': label })),
          readOnlyComp.current.of([
            EditorState.readOnly.of(effectiveReadOnly),
            EditorView.editable.of(!effectiveReadOnly),
          ]),
          EditorView.contentAttributes.of({ 'aria-multiline': 'true', spellcheck: 'true' }),
          keymap.of([
            {
              key: 'Enter',
              run: (editor) => insertNewlineContinueMarkup(editor) || insertNewline(editor),
            },
            { key: 'Mod-b', run: (editor) => dispatchFormat(editor, 'bold') },
            { key: 'Mod-i', run: (editor) => dispatchFormat(editor, 'italic') },
            { key: 'Mod-e', run: (editor) => dispatchFormat(editor, 'inlineCode') },
            { key: 'Mod-k', run: (editor) => dispatchFormat(editor, 'link') },
            { key: 'Mod-Alt-1', run: (editor) => dispatchFormat(editor, 'heading1') },
            { key: 'Mod-Alt-2', run: (editor) => dispatchFormat(editor, 'heading2') },
            { key: 'Mod-Alt-3', run: (editor) => dispatchFormat(editor, 'heading3') },
            {
              key: 'Mod-Enter',
              run: (editor) => {
                if (!callbacksRef.current.onCommit) return false;
                callbacksRef.current.onCommit(editor.state.doc.toString());
                return true;
              },
            },
            {
              key: 'Mod-s',
              run: (editor) => {
                if (!callbacksRef.current.onSave) return false;
                callbacksRef.current.onSave(editor.state.doc.toString());
                return true;
              },
            },
          ]),
          EditorView.domEventHandlers({
            focus: () => {
              setFocused(true);
              callbacksRef.current.onFocus?.();
            },
            blur: (_event, editor) => {
              setFocused(false);
              callbacksRef.current.onBlur?.(editor.state.doc.toString());
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              callbacksRef.current.onChange?.(update.state.doc.toString());
            }
            if (update.docChanged || update.selectionSet) {
              const nextMarks = detectActiveMarks(update.state);
              setMarks((prev) => (sameMarks(prev, nextMarks) ? prev : nextMarks));
            }
          }),
          ...(extraExtensions ?? []),
        ],
      }),
      parent: host,
    });
    viewRef.current = view;
    // CodeMirror initially draws only ten lines. Measure the editorial viewport
    // before paint so the bottom of a tall document doesn't pop in a frame later.
    if (variant === 'editorial') view.lineBlockAtHeight(0);
    if (autoFocus && !effectiveReadOnly) {
      view.focus();
      const at = caretAt ? view.posAtCoords(caretAt) : null;
      view.dispatch({ selection: { anchor: at ?? view.state.doc.length } });
    }
    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // Initial mount owns the CodeMirror instance; dynamic props sync via compartments below.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- compartments handle prop updates cleanly without resetting undo history
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    const anchor = Math.min(view.state.selection.main.anchor, value.length);
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      selection: { anchor },
    });
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: labelComp.current.reconfigure(
        EditorView.contentAttributes.of({ 'aria-label': label }),
      ),
    });
  }, [label]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyComp.current.reconfigure([
        EditorState.readOnly.of(effectiveReadOnly),
        EditorView.editable.of(!effectiveReadOnly),
      ]),
    });
  }, [effectiveReadOnly]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: placeholderComp.current.reconfigure(cmPlaceholder(placeholder)),
    });
  }, [placeholder]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeComp.current.reconfigure(createVariantTheme(variant, minHeightPx, maxHeightPx)),
    });
  }, [variant, minHeightPx, maxHeightPx]);

  const showTopToolbar = (toolbar === 'compact' || toolbar === 'full') && !effectiveReadOnly;
  const showFloatingToolbar = toolbar === 'floating' && !effectiveReadOnly;
  const showStats = showWordCount || maxBytes !== undefined || maxChars !== undefined;

  const handleUndo = () => {
    const view = viewRef.current;
    if (!view) return;
    undo(view);
    view.focus();
  };

  const handleRedo = () => {
    const view = viewRef.current;
    if (!view) return;
    redo(view);
    view.focus();
  };

  const shellClass =
    variant === 'bare' || variant === 'editorial'
      ? cn('relative flex flex-col', className)
      : cn(
          'relative flex flex-col overflow-clip transition-colors duration-150 ease-out',
          variant === 'document' ? 'rounded-lg bg-surface' : 'rounded-lg bg-field',
          disabled && 'cursor-not-allowed opacity-50',
          focused && variant === 'field' && 'bg-active/60',
          className,
        );

  return (
    <div className={shellClass} data-focused={focused || undefined}>
      {showTopToolbar && (
        <MarkdownTopToolbar
          label={label}
          toolbar={toolbar}
          variant={variant}
          marks={marks}
          onFormat={applyFormat}
          onUndo={handleUndo}
          onRedo={handleRedo}
          trailing={toolbarTrailing}
        />
      )}

      <div ref={hostRef} className={cn('min-w-0 flex-1 text-primary', editorClassName)} />

      {showFloatingToolbar && (
        <FloatingEditorialToolbar
          label={label}
          marks={marks}
          onFormat={applyFormat}
          onUndo={handleUndo}
          onRedo={handleRedo}
        />
      )}

      {showStats && (
        <MarkdownStatsBar
          value={value}
          showWordCount={showWordCount}
          maxBytes={maxBytes}
          maxChars={maxChars}
        />
      )}
    </div>
  );
}

/**
 * Minimal frosted glass floating pill toolbar anchored cleanly at the bottom
 * of an editorial document surface — keeps the document canvas distraction-free.
 */
function FloatingEditorialToolbar({
  label,
  marks,
  onFormat,
  onUndo,
  onRedo,
}: {
  label: string;
  marks: ActiveMarks;
  onFormat: (action: DraftFormatAction) => void;
  onUndo: () => void;
  onRedo: () => void;
}) {
  return (
    <div className="pointer-events-none sticky bottom-4 z-20 mt-4 flex justify-center">
      <div
        role="toolbar"
        aria-label={`${label} formatting`}
        className="pointer-events-auto inline-flex flex-wrap items-center gap-1 rounded-full bg-raised/90 px-2 py-1 shadow-lg frosted-sm"
      >
        {FULL_GROUPS.map((group, groupIndex) => (
          <div key={groupIndex} className="flex items-center gap-1">
            {groupIndex > 0 && <span className="mx-1 h-4 w-px bg-divider" aria-hidden="true" />}
            {group.map((item) => {
              const Icon = item.icon;
              const active = item.markKey ? marks[item.markKey] : false;
              const tip = item.shortcut ? `${item.label} (${item.shortcut})` : item.label;
              return (
                <Tooltip key={item.action} label={tip} placement="top">
                  <button
                    type="button"
                    aria-label={item.label}
                    aria-pressed={item.markKey ? active : undefined}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => {
                      onFormat(item.action);
                    }}
                    className={cn(
                      'flex size-control-sm cursor-pointer items-center justify-center rounded-full transition-colors duration-150 ease-out',
                      active
                        ? 'bg-active text-primary'
                        : 'text-secondary hover:bg-active/70 hover:text-primary',
                    )}
                  >
                    <Icon className="size-icon-sm" aria-hidden="true" />
                  </button>
                </Tooltip>
              );
            })}
          </div>
        ))}
        <div className="flex items-center gap-1">
          <span className="mx-1 h-4 w-px bg-divider" aria-hidden="true" />
          <Tooltip label="Undo (⌘Z)" placement="top">
            <button
              type="button"
              aria-label="Undo"
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={onUndo}
              className="flex size-control-sm cursor-pointer items-center justify-center rounded-full text-secondary transition-colors duration-150 ease-out hover:bg-active/70 hover:text-primary"
            >
              <Undo className="size-icon-sm" aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Redo (⇧⌘Z)" placement="top">
            <button
              type="button"
              aria-label="Redo"
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={onRedo}
              className="flex size-control-sm cursor-pointer items-center justify-center rounded-full text-secondary transition-colors duration-150 ease-out hover:bg-active/70 hover:text-primary"
            >
              <RotateCcw className="size-icon-sm -scale-x-100" aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

function MarkdownTopToolbar({
  label,
  toolbar,
  variant,
  marks,
  onFormat,
  onUndo,
  onRedo,
  trailing,
}: {
  label: string;
  toolbar: 'compact' | 'full';
  variant: MarkdownEditorVariant;
  marks: ActiveMarks;
  onFormat: (action: DraftFormatAction) => void;
  onUndo: () => void;
  onRedo: () => void;
  trailing?: ReactNode;
}) {
  const groups = toolbar === 'full' ? FULL_GROUPS : COMPACT_GROUPS;
  return (
    <div
      role="toolbar"
      aria-label={`${label} formatting`}
      className={cn(
        'sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 backdrop-blur-sm',
        variant === 'document' ? 'bg-surface/95' : 'bg-elevated/90',
      )}
    >
      <div className="flex flex-wrap items-center gap-1">
        {groups.map((group, groupIndex) => (
          <div
            key={groupIndex}
            className={cn('flex items-center gap-1', groupIndex > 0 && 'pl-1.5')}
          >
            {group.map((item) => {
              const Icon = item.icon;
              const active = item.markKey ? marks[item.markKey] : false;
              const tip = item.shortcut ? `${item.label} (${item.shortcut})` : item.label;
              return (
                <Tooltip key={item.action} label={tip} placement="bottom">
                  <button
                    type="button"
                    aria-label={item.label}
                    aria-pressed={item.markKey ? active : undefined}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => {
                      onFormat(item.action);
                    }}
                    className={cn(
                      'flex size-control-sm cursor-pointer items-center justify-center rounded-md transition-colors duration-150 ease-out',
                      active
                        ? 'bg-active text-primary'
                        : 'text-muted hover:bg-active/70 hover:text-primary',
                    )}
                  >
                    <Icon className="size-icon-sm" aria-hidden="true" />
                  </button>
                </Tooltip>
              );
            })}
          </div>
        ))}
        {toolbar === 'full' && (
          <div className="flex items-center gap-1 pl-1.5">
            <Tooltip label="Undo (⌘Z)" placement="bottom">
              <button
                type="button"
                aria-label="Undo"
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onClick={onUndo}
                className="flex size-control-sm cursor-pointer items-center justify-center rounded-md text-muted transition-colors duration-150 ease-out hover:bg-active/70 hover:text-primary"
              >
                <Undo className="size-icon-sm" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label="Redo (⇧⌘Z)" placement="bottom">
              <button
                type="button"
                aria-label="Redo"
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onClick={onRedo}
                className="flex size-control-sm cursor-pointer items-center justify-center rounded-md text-muted transition-colors duration-150 ease-out hover:bg-active/70 hover:text-primary"
              >
                <RotateCcw className="size-icon-sm -scale-x-100" aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        )}
      </div>
      {trailing && <div className="flex shrink-0 items-center gap-2">{trailing}</div>}
    </div>
  );
}

function MarkdownStatsBar({
  value,
  showWordCount,
  maxBytes,
  maxChars,
}: {
  value: string;
  showWordCount: boolean;
  maxBytes?: number;
  maxChars?: number;
}) {
  const stats = useMemo(() => {
    const byteCount = maxBytes !== undefined ? utf8.encode(value).byteLength : 0;
    const charCount = value.length;
    const wordCount = showWordCount ? countWords(value) : 0;
    const overBytes = maxBytes !== undefined && byteCount > maxBytes;
    const overChars = maxChars !== undefined && charCount > maxChars;
    return { byteCount, charCount, wordCount, overBytes, overChars };
  }, [value, maxBytes, maxChars, showWordCount]);

  return (
    <div
      className={cn(
        'flex items-center justify-end gap-3 px-3 py-1.5 text-caption tabular-nums',
        stats.overBytes || stats.overChars ? 'text-danger' : 'text-muted',
      )}
    >
      {showWordCount && (
        <span>
          {stats.wordCount} {stats.wordCount === 1 ? 'word' : 'words'}
        </span>
      )}
      {maxChars !== undefined && (
        <span>
          {stats.charCount.toLocaleString()} / {maxChars.toLocaleString()} chars
        </span>
      )}
      {maxBytes !== undefined && (
        <span>
          {stats.overBytes
            ? `${String(stats.byteCount - maxBytes)} B over ${formatBytes(maxBytes)} limit`
            : `${formatBytes(stats.byteCount)} / ${formatBytes(maxBytes)}`}
        </span>
      )}
    </div>
  );
}
