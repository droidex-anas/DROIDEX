import { Activity, Globe } from '@droidex/icons';
import type { BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { useStoreSelector } from '../../../hooks/useStore';
import { EmptyState } from '../../ui/EmptyState';
import { Row } from '../../ui/Row';
import { cn } from '../../ui/cn';
import { nameOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { COMMITMENT_STATUS, STATUS, StatusIcon } from '../kit/status';
import { showPage } from './botUi';
import { groupByDay } from './chatTime';

/** What the bot took on, newest first by day; a row opens everything about it. */
export function ActivityTab({ snapshot }: { snapshot: BotSnapshot }) {
  const { activity } = snapshot;
  const days = groupByDay(activity.map((job) => ({ job, at: job.changedAt })));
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
      {days.map(({ day, entries }) => (
        <section key={day} aria-label={day}>
          <h3 className="px-3 pb-1 pt-3 text-label text-muted">{day}</h3>
          {entries.map(({ job }) => (
            <JobRow key={job.commitmentId} job={job} />
          ))}
        </section>
      ))}
    </div>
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

function JobRow({ job }: { job: BotActivityRow }) {
  const status = COMMITMENT_STATUS[job.status];
  return (
    <button
      type="button"
      onClick={() => {
        showPage({ kind: 'job', id: job.commitmentId });
      }}
      className="group flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors duration-quick ease-out hover:bg-elevated"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-elevated transition-colors duration-quick ease-out group-hover:bg-active">
        <StatusIcon status={status} labelled />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-strong text-primary">{job.title}</span>
        <span className="line-clamp-2 text-caption text-muted">
          <span className={cn(status === 'needs-you' && 'text-warning')}>
            {STATUS[status].label}
          </span>{' '}
          · {job.preview}
        </span>
      </span>
      <OpensMark />
    </button>
  );
}
