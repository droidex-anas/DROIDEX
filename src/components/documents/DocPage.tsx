import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { MarkdownEditor, type MarkdownEditorHandle } from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { SegmentedControl } from '../ui/SegmentedControl';
import { StatusText } from '../ui/StatusText';
import { docImages } from './docImages';
import { DocOutline } from './DocOutline';
import { DOC_FONT_CLASS, DOC_WIDTH_CLASS, useDocPreferences } from './docPreferences';
import { namedAs, useDocState, type DocCopy, type DocSession } from './docSession';
import { DocSelectionBar, DocToolbar } from './DocToolbar';
import { selectionTip } from './selectionTip';

const TITLE_CLASS = 'mb-4 w-full bg-transparent text-headline text-primary';
const TITLE_STYLE = { fontSize: 'calc(var(--font-size-headline) * var(--doc-scale, 1))' };
const SCROLLER_CLASS = 'h-full overflow-y-auto px-10 pb-24 pt-6';

function usePageStyle() {
  const { prefs } = useDocPreferences();
  return {
    className: cn(
      'mx-auto select-text',
      DOC_WIDTH_CLASS[prefs.width],
      DOC_FONT_CLASS[prefs.fontStyle],
    ),
    style: { '--doc-scale': String(prefs.scale) } as CSSProperties,
  };
}

/**
 * The page every document is read and edited on: Library docs and the Markdown
 * files of a repository. `titled` shows the name as the page's title; a file is
 * named by its own first heading.
 */
export function DocPage({
  session,
  titled = false,
  earlier = null,
}: {
  session: DocSession;
  titled?: boolean;
  /** An older copy to read in the page's place. */
  earlier?: DocCopy | null;
}) {
  const doc = useDocState(session);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const page = usePageStyle();
  const [selectionHost, setSelectionHost] = useState<HTMLElement | null>(null);
  const extensions = useMemo(() => [docImages, selectionTip(setSelectionHost)], []);
  const [showsTheirs, setShowsTheirs] = useState(false);
  const theirs = showsTheirs ? doc.theirs : null;
  const other = theirs ?? earlier;
  const isBlank = doc.editable && !doc.text && doc.title === namedAs('');

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-bg"
      onKeyDown={(event) => {
        if (event.key !== 's' || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        void session.flush();
      }}
    >
      <DocConflict session={session} showsTheirs={theirs !== null} onShowTheirs={setShowsTheirs} />
      <div className="relative min-h-0 flex-1">
        {other && (
          <div className={SCROLLER_CLASS}>
            <div {...page}>
              {titled && (
                <p style={TITLE_STYLE} className={TITLE_CLASS}>
                  {other.title}
                </p>
              )}
              <MarkdownEditor
                key={other.stamp}
                label={theirs ? 'Their version' : 'Earlier version'}
                value={other.text}
                variant="editorial"
                readOnly
                extraExtensions={[docImages]}
              />
            </div>
          </div>
        )}
        {/* Yours stays mounted behind it, with its undo history. */}
        <div
          className={cn(SCROLLER_CLASS, other && 'hidden')}
          onClick={(event) => {
            if (event.target === event.currentTarget) editorRef.current?.focus();
          }}
        >
          <div {...page}>
            {titled && (
              <input
                type="text"
                aria-label="Document title"
                value={doc.title}
                placeholder="Title"
                maxLength={160}
                readOnly={!doc.editable}
                // A doc just made is named first.
                autoFocus={isBlank}
                onFocus={(event) => {
                  if (isBlank) event.target.select();
                }}
                onChange={(event) => {
                  session.edit({ title: event.target.value });
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  editorRef.current?.focus();
                }}
                style={TITLE_STYLE}
                className={cn(TITLE_CLASS, 'placeholder:text-muted/45 focus:outline-none')}
              />
            )}
            <MarkdownEditor
              ref={editorRef}
              label="Document content"
              value={doc.text}
              onChange={(text) => {
                session.edit({ text });
              }}
              placeholder={doc.editable ? 'Start typing…' : 'Empty document.'}
              variant="editorial"
              readOnly={!doc.editable}
              extraExtensions={extensions}
            />
          </div>
        </div>
        {!other && (
          <div className="absolute left-0.5 top-5">
            <DocOutline text={doc.text} onGoTo={(line) => editorRef.current?.scrollToLine(line)} />
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
          <div className="pointer-events-auto">
            <DocToolbar
              editorRef={editorRef}
              text={(other ?? doc).text}
              editable={doc.editable && !other}
            />
          </div>
        </div>
      </div>
      {selectionHost && createPortal(<DocSelectionBar editorRef={editorRef} />, selectionHost)}
    </div>
  );
}

/** Asks which copy to keep once a newer one was saved over the one being edited. */
export function DocConflict({
  session,
  showsTheirs,
  onShowTheirs,
}: {
  session: DocSession;
  showsTheirs: boolean;
  onShowTheirs: (shown: boolean) => void;
}) {
  if (!useDocState(session).theirs) return null;
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-elevated px-3 py-2"
    >
      <span className="text-body text-primary">
        This was changed elsewhere while you edited it.
      </span>
      <div className="flex items-center gap-2">
        <SegmentedControl
          label="Version shown"
          size="sm"
          options={[
            { value: 'mine', label: 'Yours' },
            { value: 'theirs', label: 'Theirs' },
          ]}
          value={showsTheirs ? 'theirs' : 'mine'}
          onChange={(shown) => {
            onShowTheirs(shown === 'theirs');
          }}
        />
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            if (showsTheirs) session.takeTheirs();
            else session.keepMine();
            onShowTheirs(false);
          }}
        >
          {showsTheirs ? 'Keep theirs' : 'Keep yours'}
        </Button>
      </div>
    </div>
  );
}

/** Whether the document is saved, in a word, with the way on when it is not. */
export function DocStatus({ session, idle = '' }: { session: DocSession; idle?: string }) {
  const doc = useDocState(session);
  if (!doc.editable) return <StatusText>Read only</StatusText>;
  if (doc.theirs) return <StatusText tone="warning">Not saved</StatusText>;
  if (doc.error)
    return (
      <span className="flex shrink-0 items-center gap-1">
        <StatusText tone="danger" title={doc.error}>
          Not saved
        </StatusText>
        <Button variant="ghost" size="sm" onClick={() => void session.flush()}>
          Retry
        </Button>
      </span>
    );
  const word = doc.dirty || doc.saving ? 'Saving…' : doc.saved ? 'Saved' : idle;
  return (
    <span role="status" className="shrink-0 text-caption tabular-nums text-muted">
      {word}
    </span>
  );
}

/** Holds the page's place while its text loads, under the name already known. */
export function DocPageSkeleton({ title }: { title?: string }) {
  const page = usePageStyle();
  return (
    <div role="status" aria-label="Opening document" className="h-full bg-bg">
      <div className={SCROLLER_CLASS}>
        <div {...page}>
          {title && (
            <p style={TITLE_STYLE} className={TITLE_CLASS}>
              {title}
            </p>
          )}
          <div className="skeleton-delayed space-y-3 pt-2">
            {(['92%', '78%', '86%', '40%', '88%', '64%'] as const).map((width) => (
              <div key={width} className="skeleton-block h-3" style={{ width }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
