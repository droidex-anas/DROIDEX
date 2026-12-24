import type { ReactNode } from 'react';
import { Check } from '@droidex/icons';
import type { BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { Tooltip } from '../../ui/Tooltip';
import { StepMark, toSteps } from './JobStory';
import { useJobDetail } from './jobs';

const LATEST = 2;

/** Resting on a job shows what it is for and what happened last, without opening it. */
export function JobPeek({
  job,
  snapshot,
  placement,
  children,
}: {
  job: BotActivityRow;
  snapshot: BotSnapshot;
  placement: 'left-start' | 'top-start';
  children: ReactNode;
}) {
  return (
    <Tooltip
      variant="card"
      placement={placement}
      className="block min-w-0"
      label={<Peek job={job} snapshot={snapshot} />}
    >
      {children}
    </Tooltip>
  );
}

function Peek({ job, snapshot }: { job: BotActivityRow; snapshot: BotSnapshot }) {
  const detail = useJobDetail(job.commitmentId);
  const steps = detail ? toSteps(detail, snapshot) : [];
  const latest = steps.slice(-LATEST);
  const earlier = steps.length - latest.length;
  const about = detail && detail.goal !== job.title ? detail.goal : job.preview;
  return (
    <div className="w-80 p-4">
      <p className="line-clamp-2 text-pretty text-body-strong text-primary">{job.title}</p>
      <p className="mt-1 line-clamp-3 text-pretty text-body text-secondary">{about}</p>
      {latest.length > 0 && (
        <ol className="mt-4 flex flex-col gap-3">
          {earlier > 0 && (
            <li className="flex gap-2.5 text-body text-muted">
              <StepMark>
                <Check className="size-icon-sm" />
              </StepMark>
              {earlier} earlier {earlier === 1 ? 'step' : 'steps'}
            </li>
          )}
          {latest.map(({ at, kind, title, mark, words }) => (
            <li key={`${String(at)}-${kind}`} className="flex gap-2.5">
              <StepMark>{mark}</StepMark>
              <div className="min-w-0 flex-1">
                <p className="text-pretty text-body-strong text-primary">{title}</p>
                {words && (
                  <p className="mt-0.5 line-clamp-2 break-words text-body text-secondary">
                    {words}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
