import type { BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { BotCard, BotCardRow, Tile } from '../kit/BotCard';
import { StatusIcon } from '../kit/status';
import { StepText } from '../kit/StepText';
import { showPage } from './botUi';
import { JobPeek } from './JobPeek';
import { JobWork } from './JobWork';
import { isOver, standingOf, useJobDetail } from './jobs';

/**
 * A job in the chat, under the text that asked for it: where it stands, who is
 * on it now and its open pull requests. Once it is over it folds to one line. Pressing
 * it opens everything about it beside the chat.
 */
export function JobCard({ job, snapshot }: { job: BotActivityRow; snapshot: BotSnapshot }) {
  const over = isOver(job);
  const detail = useJobDetail(job.commitmentId, !over);
  const status = standingOf(job);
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
