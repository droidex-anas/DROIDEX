// A note's body, edited in place (spec §6): built on the shared MarkdownEditor,
// growing with the text, with no Done button — leaving the field or ⌘Enter
// keeps the text, and Escape keeps it too, so a note is never lost to a
// keystroke. Over its limit the text stays open with why.

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type Ref,
} from 'react';
import {
  MarkdownEditor,
  type MarkdownCaretPoint,
  type MarkdownEditorHandle,
} from '../../../components/markdown/MarkdownEditor';
import { pushEscapeLayer } from '../../../components/ui/escapeStack';
import { noteFieldLayout } from './noteFieldLayout';

const utf8 = new TextEncoder();

/** A viewport point in the rendered note, where the caret goes once it is the editor. */
export type CaretPoint = MarkdownCaretPoint;

/**
 * Where a click on a rendered note puts the caret, or null when the click is
 * not asking to edit: it opened a link, or ended a selection made to copy.
 */
export function caretPointOf(event: MouseEvent): CaretPoint | null {
  if (event.target instanceof Element && event.target.closest('a')) return null;
  if (window.getSelection()?.isCollapsed === false) return null;
  return { x: event.clientX, y: event.clientY };
}

export interface NoteBodyEditorHandle {
  /** Keeps the text being edited; false while it is over the limit, which stays open. */
  commit: () => boolean;
}

export function NoteBodyEditor({
  ref,
  body,
  label,
  placeholder,
  maxBytes,
  autoFocus,
  caretAt = null,
  className,
  onCommit,
}: {
  ref?: Ref<NoteBodyEditorHandle>;
  body: string;
  /** The field's accessible name, such as "Text of Rules". */
  label: string;
  placeholder: string;
  maxBytes: number;
  autoFocus: boolean;
  /** Where a focused editor puts its caret; the end of the text when absent. */
  caretAt?: CaretPoint | null;
  /** The frame around the field and its problem line. */
  className?: string;
  /** Keeps the text; `keyboard` when ⌘Enter or Escape asked, so focus can return. */
  onCommit: (body: string, keyboard: boolean) => void;
}) {
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const [draft, setDraft] = useState(body);
  const [problem, setProblem] = useState<string | null>(null);
  const settledRef = useRef(false);
  const popEscapeRef = useRef<(() => void) | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    setDraft(body);
    setProblem(null);
    settledRef.current = false;
  }, [body]);

  useEffect(
    () => () => {
      settledRef.current = true;
      popEscapeRef.current?.();
      popEscapeRef.current = null;
    },
    [],
  );

  const commit = useCallback(
    (keyboard: boolean): boolean => {
      if (settledRef.current) return true;
      const text = editorRef.current?.getValue() ?? draft;
      const bytes = utf8.encode(text).byteLength;
      if (bytes > maxBytes) {
        setProblem(
          `This note is ${String(bytes - maxBytes)} bytes over its ${size(maxBytes)} limit.`,
        );
        return false;
      }
      settledRef.current = true;
      popEscapeRef.current?.();
      popEscapeRef.current = null;
      onCommitRef.current(text, keyboard);
      return true;
    },
    [draft, maxBytes],
  );

  useImperativeHandle(ref, () => ({ commit: () => commit(false) }), [commit]);

  const extraExtensions = useMemo(() => [noteFieldLayout], []);

  return (
    <div className={className}>
      <MarkdownEditor
        key={body}
        ref={editorRef}
        value={draft}
        onChange={(next) => {
          setDraft(next);
          if (problem !== null) setProblem(null);
        }}
        label={label}
        placeholder={placeholder}
        variant="bare"
        toolbar="none"
        autoFocus={autoFocus}
        caretAt={caretAt}
        extraExtensions={extraExtensions}
        editorClassName="kit-note-field"
        onCommit={() => {
          commit(true);
        }}
        onFocus={() => {
          popEscapeRef.current?.();
          popEscapeRef.current = pushEscapeLayer(() => {
            commit(true);
          });
        }}
        onBlur={() => {
          if (settledRef.current) return;
          popEscapeRef.current?.();
          popEscapeRef.current = null;
          commit(false);
        }}
      />
      {problem !== null && (
        <p role="alert" className="pt-1 text-caption tabular-nums text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}

function size(bytes: number): string {
  return bytes % 1024 === 0 ? `${String(bytes / 1024)} KiB` : `${String(bytes)}-byte`;
}
