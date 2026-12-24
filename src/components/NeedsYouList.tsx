import { useEffect, useRef, useState } from 'react';
import type { NeedsYouAnswer, NeedsYouItem } from '@droidex/protocol';
import { ApprovalBody } from '../features/projects/ApprovalBody';
import { useStoreDispatch, useStoreSelector, type AppState } from '../hooks/useStore';
import { chatDisplayTitle } from '../lib/chatMetadata';
import { settleNeedsYou } from '../lib/commands';
import { FOCUSABLE_SELECTOR } from '../lib/focusTrap';
import { formatRelativeTime } from '../lib/time';
import { ActivityStatusGlyph } from './ActivityStatusGlyph';
import { QuestionCard } from './AskUserInline';
import { Card } from './ui/Card';

/* What the chats this chat started wait on the user for, below its
   conversation, oldest first. Only the user answers them here, and each
   answer goes straight to the chat that asked. */
export default function NeedsYouList({ parentAppSessionId }: { parentAppSessionId: string }) {
  const items = useStoreSelector(
    (state) => state.needsYou.filter((item) => item.parentAppSessionId === parentAppSessionId),
    sameItems,
  );
  const now = useMinuteClock();
  const sectionRef = useRef<HTMLElement>(null);
  const previousItems = useRef(items);
  // An item answered while focus was in the list, and the tile around it.
  const answered = useRef<{ id: number; tile: Element | null }>(undefined);
  // Its entry leaves with the control that had focus, so focus moves to the
  // entry now in its place, or the last one, or the composer; never back to
  // the page. Focus the user moved elsewhere meanwhile stays where it is.
  useEffect(() => {
    const before = previousItems.current;
    previousItems.current = items;
    const left = answered.current;
    if (!left || items.some((item) => item.id === left.id)) return;
    answered.current = undefined;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const index = Math.min(
      before.findIndex((item) => item.id === left.id),
      items.length - 1,
    );
    const next = sectionRef.current?.children[index];
    const target = next
      ? next.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
      : left.tile?.querySelector<HTMLElement>('[role="textbox"][aria-label="Prompt"]');
    target?.focus();
  }, [items]);
  if (items.length === 0) return null;
  return (
    <section
      ref={sectionRef}
      aria-label="Needs you"
      data-testid="needs-you"
      className="mx-auto flex min-w-0 max-w-transcript flex-col gap-6 pt-6"
    >
      {items.map((item) => (
        <NeedsYouEntry
          key={item.id}
          item={item}
          now={now}
          onSettle={() => {
            const section = sectionRef.current;
            if (section?.contains(document.activeElement))
              answered.current = { id: item.id, tile: section.closest('[data-tile-id]') };
          }}
        />
      ))}
    </section>
  );
}

function NeedsYouEntry({
  item,
  now,
  onSettle,
}: {
  item: NeedsYouItem;
  now: number;
  onSettle: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const settle = (answer: NeedsYouAnswer) => {
    if (busy) return;
    onSettle();
    setBusy(true);
    setError(undefined);
    // On success the item leaves the list, and this entry with it.
    settleNeedsYou(item.id, answer).catch((failure: unknown) => {
      setBusy(false);
      setError(failure instanceof Error ? failure.message : String(failure));
    });
  };
  const { ask } = item;
  const alert = (inset: string) =>
    error && (
      <p role="alert" className={`${inset} text-caption text-danger`}>
        {error}
      </p>
    );
  return (
    <div
      data-testid="needs-you-item"
      className="flex w-full min-w-0 max-w-chat-card flex-col gap-2"
    >
      <EntryHeading item={item} now={now} />
      {ask.kind === 'approval' ? (
        <Card role="group" aria-busy={busy} className="flex flex-col p-1.5">
          <ApprovalBody
            sentence={ask.title || 'The chat asks for permission'}
            {...(shownDetail(ask.title, ask.detail) && { command: ask.detail.trim() })}
            {...(ask.diff && { request: ask })}
            allowLabel="Approve"
            busy={busy}
            archived={false}
            onAnswer={(approve) => {
              settle({ decision: approve ? 'approve' : 'deny' });
            }}
          />
          {alert('px-2 pb-1 pt-0.5')}
        </Card>
      ) : (
        <div aria-busy={busy} className="flex flex-col gap-1">
          {ask.questions.length > 0 ? (
            <QuestionCard
              question={{
                appSessionId: item.sourceAppSessionId,
                requestId: String(item.id),
                questions: ask.questions,
              }}
              busy={busy}
              onAnswer={(answers) => {
                settle({ answers });
              }}
              {...(!item.live && {
                onCancel: () => {
                  settle({ dismissed: true });
                },
              })}
            />
          ) : (
            // Nothing here to answer; the chat itself takes the user's words.
            <p className="px-1 text-body text-muted">Open the chat to answer it there.</p>
          )}
          {alert('px-1')}
        </div>
      )}
      {!item.live && (
        <p className="px-1 text-caption text-muted">
          Asked before DROIDEX restarted.{' '}
          {ask.kind === 'approval'
            ? 'Approving reaches the chat as your message; Deny just clears it.'
            : 'Your answer reaches the chat as your message; Dismiss just clears it.'}
        </p>
      )}
    </div>
  );
}

/* One line: the mark of what it waits for, the chat that asks, what it wants, and when. The
   chat's name opens it. */
function EntryHeading({ item, now }: { item: NeedsYouItem; now: number }) {
  const dispatch = useStoreDispatch();
  const source = item.sourceAppSessionId;
  const title = useStoreSelector((state) => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    const session = sessions[source];
    return session ? chatDisplayTitle(session, state.chatMetadata[source]) : undefined;
  });
  const name = title ?? 'A chat you started';
  const ago = formatRelativeTime(item.createdAt, now);
  return (
    <div className="flex h-control-sm min-w-0 items-center gap-2 px-1 text-body">
      <ActivityStatusGlyph
        status={item.ask.kind === 'approval' ? 'approval' : 'input'}
        decorative
      />
      {title === undefined ? (
        <span className="min-w-0 truncate text-body-strong text-primary">{name}</span>
      ) : (
        <button
          type="button"
          title={`Open ${name}`}
          onClick={() => {
            dispatch({ type: 'SET_ACTIVE_SESSION', id: source });
            dispatch({ type: 'SELECT_CHILD', selection: null });
          }}
          className="inline-link -my-0.5 flex h-control-sm min-w-control-sm items-center rounded-md text-body-strong text-primary"
        >
          <span className="truncate">{name}</span>
        </button>
      )}
      {/* Laid out by the gap; the space keeps the words apart when read as text. */}{' '}
      <span className="shrink-0 text-muted">
        {item.ask.kind === 'approval' ? 'asks for approval' : 'asks you'}
      </span>
      {ago && (
        <span className="ml-auto shrink-0 text-caption tabular-nums text-muted">
          {ago === 'now' ? 'just now' : `${ago} ago`}
        </span>
      )}
    </div>
  );
}

/* A request's detail is shown unless it repeats the title: a reason that
   mentions the command still leaves the exact command to show. */
function shownDetail(title: string, detail: string): boolean {
  const text = detail.trim();
  return text !== '' && text !== '{}' && text !== title.trim();
}

function sameItems(previous: NeedsYouItem[], next: NeedsYouItem[]): boolean {
  return (
    previous.length === next.length &&
    previous.every((item, index) => item.id === next[index].id && item.live === next[index].live)
  );
}

function useMinuteClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}
