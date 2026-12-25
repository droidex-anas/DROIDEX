import { useState } from 'react';
import { Activity, Globe } from '@droidex/icons';
import type { BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { useStoreSelector } from '../../../hooks/useStore';
import { formatRelativeTime } from '../../../lib/time';
import { EmptyState } from '../../ui/EmptyState';
import { Row } from '../../ui/Row';
import { nameOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { STATUS, StatusIcon, type StatusTone } from '../kit/status';
import { showPage } from './botUi';
import { JobPeek } from './JobPeek';
import { isOver, standingOf, useJobDetail } from './jobs';
import { ShowEarlier } from './JobStory';
import { MadeFile } from './MadeFile';

const SHOWN_AT_FIRST = 8;

const TONE: Record<StatusTone, string> = {
  neutral: 'text-secondary',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

/** What waits on you comes first, then what is going on, then what is behind it. */
function groupOf(job: BotActivityRow): 'Needs you' | 'In progress' | 'Finished' {
  if (job.status === 'needs-user') return 'Needs you';
  return isOver(job) ? 'Finished' : 'In progress';
}

/** What the bot took on; a row opens everything about it. */
export function ActivityTab({ snapshot }: { snapshot: BotSnapshot }) {
  const { activity } = snapshot;
  return (
    <div className="flex flex-col">
      <OwnBrowser chat={snapshot.home.activeAppSessionId} />
      {activity.length === 0 && (
        <EmptyState
          icon={Activity}
          title="Nothing yet"
          description={`Work ${nameOf(snapshot)} does shows up here.`}
        />
      )}
      {(['Needs you', 'In progress', 'Finished'] as const).map((group) => {
        const its = activity.filter((job) => groupOf(job) === group);
        return (
          its.length > 0 && <JobGroup key={group} title={group} jobs={its} snapshot={snapshot} />
        );
      })}
    </div>
  );
}

function JobGroup({
  title,
  jobs,
  snapshot,
}: {
  title: string;
  /** Newest first. */
  jobs: BotActivityRow[];
  snapshot: BotSnapshot;
}) {
  const [all, setAll] = useState(false);
  const earlier = jobs.length - SHOWN_AT_FIRST;
  return (
    <section aria-label={title}>
      <h3 className="px-3 pb-1 pt-4 text-label text-muted">
        {title} <span className="tabular-nums">· {jobs.length}</span>
      </h3>
      <ul>
        {(all ? jobs : jobs.slice(0, SHOWN_AT_FIRST)).map((job) => (
          <JobRow key={job.commitmentId} job={job} snapshot={snapshot} />
        ))}
      </ul>
      {earlier > 0 && (
        <div className="px-3 pt-1">
          <ShowEarlier
            count={earlier}
            open={all}
            onToggle={() => {
              setAll(!all);
            }}
          />
        </div>
      )}
    </section>
  );
}

/** The bot's own browser, while it has one open. */
function OwnBrowser({ chat }: { chat: string | undefined }) {
  const url = useStoreSelector((state) =>
    chat && chat in state.browsers ? state.browsers[chat].url : undefined,
  );
  if (!chat || !url) return null;
  return (
    <Row
      icon={<Globe />}
      label="In its browser"
      meta={URL.canParse(url) ? new URL(url).host : undefined}
      trailing={<OpensMark />}
      onClick={() => {
        showPage({ kind: 'browser', chat });
      }}
    />
  );
}

function JobRow({ job, snapshot }: { job: BotActivityRow; snapshot: BotSnapshot }) {
  const detail = useJobDetail(job.commitmentId, job.status === 'running');
  const status = standingOf(job, detail, snapshot);
  const { label, tone } = STATUS[status];
  const made = job.outputs.findLast((output) => output.kind === 'library');
  return (
    <li className="rounded-lg transition-colors duration-quick ease-out hover:bg-elevated">
      <JobPeek job={job} snapshot={snapshot} placement="left-start">
        <button
          type="button"
          onClick={() => {
            showPage({ kind: 'job', id: job.commitmentId });
          }}
          className="flex w-full gap-2.5 rounded-lg px-3 py-2.5 text-left active:bg-active"
        >
          <span className="flex h-5 shrink-0 items-center">
            <StatusIcon status={status} labelled />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-3">
              <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
                {job.title}
              </span>
              <span className="shrink-0 text-caption tabular-nums text-muted">
                {formatRelativeTime(job.changedAt)}
              </span>
            </span>
            <span className="mt-0.5 block truncate text-body text-muted">
              {status === 'needs-you' ? (
                <span className={TONE[tone]}>{job.preview}</span>
              ) : (
                <>
                  <span className={TONE[tone]}>{label}</span> · {job.preview}
                </>
              )}
            </span>
          </span>
        </button>
      </JobPeek>
      {made && (
        <div className="pb-3 pl-9 pr-3">
          <MadeFile made={made} />
        </div>
      )}
    </li>
  );
}
