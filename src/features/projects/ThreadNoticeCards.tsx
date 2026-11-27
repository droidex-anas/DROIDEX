import { useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, MessageSquareText } from '@droidex/icons';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { MessageBody } from '../../components/MessageBody';
import { ModelIcon } from '../../components/ModelIcon';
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
   chat gives every other reply. */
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
  const Chevron = unfolded ? ChevronDown : ChevronRight;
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
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-elevated"
      >
        {mark}
      </span>
      <div className="flex min-w-0 flex-col items-start">
        <button
          type="button"
          aria-expanded={unfolded}
          onClick={toggle}
          className="flex max-w-full items-baseline gap-1.5 rounded-sm pb-1 pl-1 pt-0.5 text-left text-label"
        >
          {head}
          <Chevron aria-hidden="true" className="size-icon-sm shrink-0 self-center text-muted" />
        </button>
        {unfolded ? (
          <div className="max-w-full rounded-xl rounded-tl-sm bg-surface px-3.5 py-2.5 text-body text-secondary">
            <MessageBody text={text} live={false} />
          </div>
        ) : (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onClick={toggle}
            className="max-w-full rounded-xl rounded-tl-sm bg-surface px-3 py-2 text-left text-label text-secondary transition-colors hover:bg-elevated"
          >
            <span className="line-clamp-2 break-words">{messagePreview(text)}</span>
          </button>
        )}
      </div>
    </div>
  );
}
