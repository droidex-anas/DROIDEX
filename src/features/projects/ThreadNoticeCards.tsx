import type { CSSProperties } from 'react';
import { MessageSquareText } from '@droidex/icons';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { MessageBody } from '../../components/MessageBody';
import { ModelIcon } from '../../components/ModelIcon';
import { ClampedBlock } from '../../components/transcript/ClampedBlock';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { projectForSession } from '../../lib/projectThreads';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import type { ThreadBrief, ThreadReport, ThreadSender } from './threadNotices';

export function ThreadBriefNotice({ brief }: { brief: ThreadBrief }) {
  return (
    <NoticeCard
      testId="thread-brief-notice"
      lead={brief.lead}
      text={brief.task}
    />
  );
}

/* A project reads like a group chat: the user's filled bubbles on the right,
   the main chat's replies as its own prose, and each thread as a member on
   the left, its harness's mark for a face and a soft bubble a step quieter
   than the user's, so it never reads as them. A message from a chat outside
   the project stays a notice. */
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
    <div data-testid="thread-report-notice" className="flex flex-col gap-4">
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
          <NoticeCard
            key={`${report.lead}:${report.body.slice(0, 40)}`}
            lead={report.lead}
            text={report.body}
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

// MessageBody's markdown uses the text-prose token: 14px on a 22px line.
const BUBBLE_LINE_PX = 22;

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
  const asks = from.action === 'needs a decision';
  return (
    <div
      data-testid="thread-message"
      // A row that just arrived pops its bubbles in one after another.
      style={{ '--bubble-index': index } as CSSProperties}
      className="thread-bubble flex items-start gap-2.5 pr-12"
    >
      <span
        role="img"
        aria-label={provider ? `${PROVIDER_LABELS[provider]} thread` : 'Thread'}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-elevated"
      >
        {provider ? (
          <ModelIcon provider={PROVIDER_MARKS[provider]} size={14} />
        ) : (
          <MessageSquareText className="size-icon-sm text-muted" />
        )}
      </span>
      <div className="min-w-0">
        <p className="flex min-w-0 items-baseline gap-1.5 pb-1 pl-1 pt-1 text-label">
          <span className="truncate text-primary">{from.name}</span>
          {to && <span className="shrink-0 truncate text-muted">→ {to}</span>}
          <span className="flex shrink-0 items-center gap-1 text-muted">
            <span aria-hidden="true">·</span>
            {asks && <ActivityStatusGlyph status="input" decorative />}
            <span className={asks ? 'text-warning' : undefined}>{from.action}</span>
          </span>
        </p>
        <div className="rounded-xl rounded-tl-sm bg-surface px-3.5 py-2.5 text-body text-secondary">
          <ClampedBlock lines={8} lineHeightPx={BUBBLE_LINE_PX} fade="from-surface via-surface/90">
            <MessageBody text={text} live={false} />
          </ClampedBlock>
        </div>
      </div>
    </div>
  );
}

// A brief or a report is the model's own prose: it reads with the same markdown
// the chat gives every other reply.
function NoticeCard({
  lead,
  text,
  cacheId,
  testId,
}: {
  lead: string;
  text: string;
  cacheId: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      // eslint-disable-next-line design-policy/design-tokens -- agent-to-agent project-chat report/instruction: marks the speaker
      className="rounded-xl border border-divider bg-surface/35 px-4 py-3"
    >
      <p className="text-label text-muted">{lead}</p>
      <div className="mt-1.5 text-body text-secondary">
        <MessageBody text={text} live={false} />
      </div>
    </div>
  );
}
