import { useState, type CSSProperties, type ReactNode } from 'react';
import { MessageSquareText } from '@droidex/icons';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { MessageBody } from '../../components/MessageBody';
import { ModelIcon } from '../../components/ModelIcon';
import { Caret } from '../../components/transcript/primitives';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { projectForSession } from '../../lib/projectThreads';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import {
  messagePreview,
  type ThreadBrief,
  type ThreadReport,
  type ThreadSender,
} from './threadNotices';

export function ThreadBriefNotice({ brief }: { brief: ThreadBrief }) {
  return (
    <AgentMessage
      testId="thread-brief-notice"
      mark={<MessageSquareText className="size-icon-sm text-muted" />}
      markLabel="Task"
      head={<span className="truncate text-primary">{brief.lead}</span>}
      text={brief.task}
    />
  );
}

/* A project reads like a group chat: the user's filled bubbles on the right,
   the main chat's replies as its own prose, and each thread as a member on
   the left, its harness's mark for a face and a soft bubble a step quieter
   than the user's, so it never reads as them. What agents say to each other
   stays short until opened, so the chat the user reads is the lead's. */
export function ThreadReportNotice({
  reports,
  to,
}: {
  reports: readonly ThreadReport[];
  /** The conversation the reports arrived in. */
  to: string;
}) {
  const recipient = useStoreSelector((state) => recipientName(state, to));
  return (
    <div data-testid="thread-report-notice" className="flex flex-col gap-3">
      {reports.map((report, index) =>
        report.from ? (
          <ThreadMessage
            key={`${report.from.threadId}:${report.body.slice(0, 40)}`}
            from={report.from}
            to={recipient}
            text={report.body}
            index={index}
          />
        ) : (
          <AgentMessage
            key={`${report.lead}:${report.body.slice(0, 40)}`}
            mark={<MessageSquareText className="size-icon-sm text-muted" />}
            markLabel="Chat"
            head={<span className="truncate text-primary">{report.lead}</span>}
            text={report.body}
            index={index}
          />
        ),
      )}
    </div>
  );
}

/** Who a project message was sent to: the lead, or the thread that started the sender. */
function recipientName(state: AppState, appSessionId: string): string {
  const project = projectForSession(state.projects, appSessionId);
  const thread = project?.threads.find((candidate) => candidate.appSessionId === appSessionId);
  if (!thread) return '';
  return thread.ownerAppSessionId ? thread.title : 'Lead';
}

// What a thread says when it is stopped on the reader: these open unfolded.
const ASKS: readonly string[] = ['needs a decision', 'needs approval'];

function ThreadMessage({
  from,
  to,
  text,
  index,
}: {
  from: ThreadSender;
  to: string;
  text: string;
  index: number;
}) {
  const provider = useStoreSelector((state) =>
    Object.hasOwn(state.sessions, from.threadId)
      ? state.sessions[from.threadId].provider
      : undefined,
  );
  const asks = ASKS.includes(from.action);
  return (
    <AgentMessage
      testId="thread-message"
      mark={
        provider ? (
          <ModelIcon provider={PROVIDER_MARKS[provider]} size={12} />
        ) : (
          <MessageSquareText className="size-icon-sm text-muted" />
        )
      }
      markLabel={provider ? `${PROVIDER_LABELS[provider]} thread` : 'Thread'}
      head={
        <>
          <span className="truncate text-primary">{from.name}</span>
          {to && <span className="shrink-0 truncate text-muted">→ {to}</span>}
          <span className="flex shrink-0 items-center gap-1 text-muted">
            <span aria-hidden="true">·</span>
            {asks && <ActivityStatusGlyph status="input" decorative />}
            <span className={asks ? 'text-warning' : undefined}>{from.action}</span>
          </span>
        </>
      }
      text={text}
      opensUnfolded={asks}
      index={index}
    />
  );
}

/* One message between agents: who spoke, and a bubble that holds two lines of
   it until the reader opens it. Opened, it reads with the same markdown the
   chat gives every other reply. Both share one grid cell, so the bubble keeps
   its width and its type, and grows from the opening's height to the message's
   while one fades into the other. */
const FOLD_LAYER =
  'col-start-1 row-start-1 min-w-0 transition-opacity duration-fast ease-smooth-out motion-reduce:transition-none';

function AgentMessage({
  mark,
  markLabel,
  head,
  text,
  cacheId,
  testId,
  opensUnfolded = false,
  index = 0,
}: {
  mark: ReactNode;
  markLabel: string;
  head: ReactNode;
  text: string;
  cacheId: string;
  testId?: string;
  opensUnfolded?: boolean;
  index?: number;
}) {
  const [unfolded, setUnfolded] = useState(opensUnfolded);
  const toggle = () => {
    setUnfolded((current) => !current);
  };
  return (
    <div
      data-testid={testId}
      // A row that just arrived pops its bubbles in one after another.
      style={{ '--bubble-index': index } as CSSProperties}
      className="thread-bubble flex items-start gap-2 pr-12"
    >
      <span
        role="img"
        aria-label={markLabel}
        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-elevated"
      >
        {mark}
      </span>
      <div className="group flex min-w-0 flex-col items-start">
        <button
          type="button"
          aria-expanded={unfolded}
          onClick={toggle}
          className="flex h-control-sm max-w-full items-center gap-1.5 rounded-sm pl-1 text-left text-label"
        >
          {head}
          <Caret open={unfolded} />
        </button>
        <div
          className={`relative max-w-full rounded-xl rounded-tl-sm bg-surface px-3.5 py-2.5 transition-colors duration-quick ease-out ${
            unfolded ? '' : 'hover:bg-elevated active:bg-raised'
          }`}
        >
          <div data-open={unfolded || undefined} className="expand-rows">
            {/* Not clipped itself, so the folded row is exactly as tall as the opening. */}
            <div
              aria-hidden={unfolded}
              inert={unfolded}
              className={`${FOLD_LAYER} ${unfolded ? 'opacity-0' : ''}`}
            >
              <p className="line-clamp-2 break-words text-prose text-secondary">
                {messagePreview(text)}
              </p>
            </div>
            <div
              aria-hidden={!unfolded}
              inert={!unfolded}
              className={`${FOLD_LAYER} min-h-0 overflow-hidden ${unfolded ? '' : 'opacity-0'}`}
            >
              <MessageBody text={text} live={false} />
            </div>
          </div>
          {/* The header is the accessible toggle; this gives the pointer the whole
              folded bubble. It stays mounted and keeps `aria-expanded` because the
              feed holds the disclosure a reader clicked in place by that element. */}
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            aria-expanded={unfolded}
            onClick={toggle}
            className={`absolute inset-0 rounded-xl rounded-tl-sm ${
              unfolded ? 'pointer-events-none' : ''
            }`}
          />
        </div>
      </div>
    </div>
  );
}
