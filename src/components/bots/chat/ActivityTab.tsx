import { useState } from 'react';
import { Activity, Globe } from '@droidex/icons';
import type { BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { useStoreSelector } from '../../../hooks/useStore';
import { formatRelativeTime } from '../../../lib/time';
import { cn } from '../../ui/cn';
import { EmptyState } from '../../ui/EmptyState';
import { Row } from '../../ui/Row';
import { nameOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { StatusIcon, type BotStatus } from '../kit/status';
import { ActivityGroup } from './ActivityGroup';
import { showPage } from './botUi';
import { JobPeek } from './JobPeek';
import { isOver, standingOf } from './jobs';
import { ShowEarlier } from './JobStory';
import { MadeFile } from './MadeFile';
import { SuggestedTasks } from './SuggestedTasks';

const SHOWN_AT_FIRST = 8;

type Group = 'Needs you' | 'In progress' | 'Finished';

function groupOf(job: BotActivityRow): Group {
  if (job.status === 'needs-user') return 'Needs you';
  return isOver(job) ? 'Finished' : 'In progress';
}

/** What the bot took on: what waits on you, what could come next, what is going on and what is behind it. */
export function ActivityTab({ snapshot }: { snapshot: BotSnapshot }) {
  const { activity } = snapshot;
  return (
    <div className="flex flex-col">
      <OwnBrowser chat={snapshot.home.activeAppSessionId} />
      <JobGroup title="Needs you" snapshot={snapshot} />
      <SuggestedTasks />
      <JobGroup title="In progress" snapshot={snapshot} />
      <JobGroup title="Finished" snapshot={snapshot} />
      {activity.length === 0 && (
        <EmptyState
          icon={Activity}
          title="Nothing yet"
          description={`Work ${nameOf(snapshot)} does shows up here.`}
        />
      )}
    </div>
  );
}

function JobGroup({ title, snapshot }: { title: Group; snapshot: BotSnapshot }) {
  const [all, setAll] = useState(false);
  const jobs = snapshot.activity.filter((job) => groupOf(job) === title);
  if (jobs.length === 0) return null;
  const earlier = jobs.length - SHOWN_AT_FIRST;
  return (
    <ActivityGroup title={title} count={jobs.length}>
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
    </ActivityGroup>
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

const RADIUS = 6.5;
const AROUND = 2 * Math.PI * RADIUS;

/** Where a job stands. One under way shows how much of it is proven, once any of it is. */
function JobMark({ job, status }: { job: BotActivityRow; status: BotStatus }) {
  const done = job.criteria.filter(({ state }) => state === 'verified').length;
  if (status !== 'running' || done === 0) return <StatusIcon status={status} />;
  const part = done / job.criteria.length;
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      strokeWidth={2}
      role="img"
      aria-label={`Working, ${String(done)} of ${String(job.criteria.length)} done`}
      className="size-icon-md"
    >
      <circle cx={8} cy={8} r={RADIUS} className="stroke-active" />
      <circle
        cx={8}
        cy={8}
        r={RADIUS}
        strokeLinecap="round"
        strokeDasharray={`${String(part * AROUND)} ${String(AROUND)}`}
        transform="rotate(-90 8 8)"
        className="stroke-success"
      />
    </svg>
  );
}

function JobRow({ job, snapshot }: { job: BotActivityRow; snapshot: BotSnapshot }) {
  const status = standingOf(job);
  const made = job.outputs.findLast((output) => output.kind === 'library');
  return (
    <li className="relative rounded-lg transition-colors duration-quick ease-out hover:bg-elevated">
      <JobPeek job={job} snapshot={snapshot} placement="left-start">
        <button
          type="button"
          onClick={() => {
            showPage({ kind: 'job', id: job.commitmentId });
          }}
          className="flex w-full gap-3 rounded-lg px-3 py-2.5 text-left focus-visible:-outline-offset-2 active:bg-active"
        >
          <span className="mt-px flex shrink-0">
            <JobMark job={job} status={status} />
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
            <span
              className={cn(
                'mt-0.5 line-clamp-2 text-pretty text-body',
                status === 'needs-you' ? 'text-warning' : 'text-muted',
              )}
            >
              {job.preview}
            </span>
          </span>
        </button>
      </JobPeek>
      {made && (
        <div
          // eslint-disable-next-line design-policy/design-tokens -- rules.md: the line runs from a job's mark to what it made
          className="pb-3 pl-9 pr-3 before:absolute before:bottom-16 before:left-5 before:top-8 before:w-3 before:rounded-bl-md before:border-b before:border-l before:border-divider empty:hidden"
        >
          <MadeFile made={made} />
        </div>
      )}
    </li>
  );
}
