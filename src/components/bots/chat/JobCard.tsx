import type { BotActivityDetail, BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { PR_STATE_BADGE } from '../../../features/pull-requests/lib/prStateBadge';
import { openExternal } from '../../../lib/onboarding';
import { BotCard, BotCardRow, Tile } from '../kit/BotCard';
import { CHECK_STATUS, StatusIcon } from '../kit/status';
import { StepText } from '../kit/StepText';
import { AgentRow } from '../kit/WorkCards';
import { showPage } from './botUi';
import { JobPeek } from './JobPeek';
import { agentOf, isOver, pullRequestNumber, standingOf, useJobDetail } from './jobs';

/**
 * A job in the chat, under the text that asked for it: where it stands, who is
 * on it and its pull requests. Once it is over it folds to one line. Pressing
 * it opens everything about it beside the chat.
 */
export function JobCard({ job, snapshot }: { job: BotActivityRow; snapshot: BotSnapshot }) {
  const over = isOver(job);
  const detail = useJobDetail(job.commitmentId, !over);
  const status = standingOf(job, detail, snapshot);
  return (
    <BotCard label={job.title}>
      <JobPeek job={job} snapshot={snapshot} placement="top-start">
        <BotCardRow
          leading={
            <Tile>
              <StatusIcon status={status} />
            </Tile>
          }
          title={job.title}
          detail={<StepText text={job.preview} live={status === 'running'} />}
          onOpen={() => {
            showPage({ kind: 'job', id: job.commitmentId });
          }}
        />
      </JobPeek>
      {!over && detail && <JobWork job={job} detail={detail} snapshot={snapshot} />}
    </BotCard>
  );
}

/** The agents on a job and the pull requests they opened. */
export function JobWork({
  job,
  detail,
  snapshot,
}: {
  job: BotActivityRow;
  detail: BotActivityDetail;
  snapshot: BotSnapshot;
}) {
  return (
    <>
      {detail.children.map((child) => (
        <AgentRow
          key={child.chat}
          agent={agentOf(child, job, snapshot)}
          onOpen={() => {
            showPage({ kind: 'agent', id: job.commitmentId, chat: child.chat });
          }}
        />
      ))}
      {detail.pullRequests.map((pr) => (
        <PullRequestRow key={pr.url} pr={pr} />
      ))}
    </>
  );
}

const PR_WORD = { open: 'Open', merged: 'Merged', closed: 'Closed', unknown: 'Not followed' };

function PullRequestRow({ pr }: { pr: BotActivityDetail['pullRequests'][number] }) {
  const { icon: Icon } = PR_STATE_BADGE[pr.state === 'unknown' ? 'open' : pr.state];
  return (
    <BotCardRow
      leading={
        <Tile>
          <Icon className="size-icon-md" aria-hidden="true" />
        </Tile>
      }
      title={`Pull request ${pullRequestNumber(pr.url)}`}
      detail={PR_WORD[pr.state]}
      trailing={pr.state === 'open' && <StatusIcon status={CHECK_STATUS[pr.ci]} />}
      onOpen={() => {
        void openExternal(pr.url);
      }}
      opensOutside
    />
  );
}
