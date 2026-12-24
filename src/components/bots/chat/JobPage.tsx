import { useEffect, useRef, type ReactNode } from 'react';
import type { BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import type { ComposerHandle } from '../../composer/ComposerEditor';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { useScrolling } from '../../ui/useScrolling';
import { nameOf } from '../botView';
import { CriterionRow } from '../kit/OverviewCards';
import { STATUS } from '../kit/status';
import { attempt } from './act';
import { dayName, formatTime } from './chatTime';
import { FileRow, fileKey } from './FilesTab';
import { JobWork } from './JobCard';
import { JobStory, Words } from './JobStory';
import { standingOf, useJobDetail } from './jobs';
import { MessageField } from './MessageField';
import { writeMessage } from './thread';

/** Everything about one job: how it went so far, what done means, who is on it and what it made. */
export function JobPage({ id, snapshot }: { id: string; snapshot: BotSnapshot }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrolling(scrollRef);
  const job = snapshot.activity.find(({ commitmentId }) => commitmentId === id);
  const detail = useJobDetail(id);
  if (!job) return <p className="px-4 pt-2 text-body text-muted">That job is no longer listed.</p>;
  const { label, tone } = STATUS[standingOf(job, detail, snapshot)];
  return (
    <>
      <div
        ref={scrollRef}
        className="scrollbar-while-scrolling flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pb-6 pl-4 pr-2.5 pt-2"
      >
        <header>
          <h2 className="text-pretty text-heading text-primary">{job.title}</h2>
          <p className="mt-2 flex items-center gap-2 text-body text-secondary">
            <Badge tone={tone}>{job.status === 'cancelled' ? 'Cancelled' : label}</Badge>
            <span className="min-w-0 flex-1 truncate">
              {job.status === 'verified'
                ? `${dayName(job.changedAt)} ${formatTime(job.changedAt)}`
                : job.preview}
            </span>
          </p>
          {detail && detail.goal !== job.title && <Words text={detail.goal} className="mt-3" />}
        </header>
        <JobButtons job={job} />
        {detail && <JobStory detail={detail} snapshot={snapshot} />}
        {job.criteria.length > 0 && (
          <Part title="Done when">
            {job.criteria.map(({ id: criterionId, text, state, fact, addedAfterDispatch }) => (
              <CriterionRow
                key={criterionId}
                criterion={{
                  id: criterionId,
                  text,
                  state,
                  fact: fact?.summary ?? (addedAfterDispatch && 'Added after the work began'),
                }}
              />
            ))}
          </Part>
        )}
        {detail && detail.children.length + detail.pullRequests.length > 0 && (
          <Part title="On it">
            <JobWork job={job} detail={detail} snapshot={snapshot} />
          </Part>
        )}
        <JobFiles id={id} count={job.outputs.length} />
      </div>
      <Steer job={job} botName={nameOf(snapshot)} />
    </>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="pb-2 text-label text-muted">{title}</h3>
      <Card className="bot-card overflow-hidden py-1.5">{children}</Card>
    </section>
  );
}

type TargetedCommand = 'cancel' | 'pause' | 'resume' | 'steer';

/** Where a button aims, or undefined while the job does not offer it. */
function targetOf(job: BotActivityRow, command: TargetedCommand) {
  const action = job.actions.find((one) => one.command === `bot.commitment.${command}`);
  return action && 'commitmentId' in action
    ? { commitmentId: action.commitmentId, revision: action.revision }
    : undefined;
}

function JobButtons({ job }: { job: BotActivityRow }) {
  const pause = targetOf(job, 'pause');
  const resume = targetOf(job, 'resume');
  const cancel = targetOf(job, 'cancel');
  if (!pause && !resume && !cancel) return null;
  return (
    <div className="flex gap-2">
      {pause && (
        <Button
          onClick={() => {
            void attempt(bot.pauseCommitment(pause));
          }}
        >
          Pause
        </Button>
      )}
      {resume && (
        <Button
          variant="primary"
          onClick={() => {
            void attempt(bot.resumeCommitment(resume));
          }}
        >
          Resume
        </Button>
      )}
      {cancel && (
        <Button
          onClick={() => {
            void attempt(bot.cancelCommitment(cancel));
          }}
        >
          Cancel it
        </Button>
      )}
    </div>
  );
}

function JobFiles({ id, count }: { id: string; count: number }) {
  const files = useBot((state) => state.files);
  useEffect(() => {
    // Without the list the job still shows, just not its files.
    if (count > 0) bot.listFiles().catch(() => undefined);
  }, [count]);
  const made = files.filter(({ commitmentId }) => commitmentId === id);
  if (made.length === 0) return null;
  return (
    <Part title="Files">
      <div className="px-2">
        {made.map((file) => (
          <FileRow key={fileKey(file.ref)} file={file} />
        ))}
      </div>
    </Part>
  );
}

/** A word to the bot about this job, wherever the conversation is by now. */
function Steer({ job, botName }: { job: BotActivityRow; botName: string }) {
  const field = useRef<ComposerHandle>(null);
  const target = targetOf(job, 'steer');
  if (!target) return null;
  return (
    <div className="shrink-0 px-4 pb-4 pt-2">
      <MessageField
        draftId={job.commitmentId}
        label="Say something about this job"
        placeholder="About this job"
        field={field}
        onSend={async (said) =>
          (await attempt(bot.steerCommitment({ ...target, text: writeMessage(said) }))) !== null
        }
      />
      <p className="mt-2 select-none text-center text-caption text-muted">Goes to {botName}.</p>
    </div>
  );
}
