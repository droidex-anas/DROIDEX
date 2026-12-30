import type { SessionSummary } from '@droidex/protocol';
import { BotCard, BotCardRow, HarnessMark, Tile } from '../../components/bots/kit/BotCard';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';
import { notificationSnippet } from '../../lib/finishNotifications';
import { sessionIsLive } from '../../lib/sessions';
import { useReply } from './client';

/** Something it did for another chat: what, for whom, and how it ended. Opens that chat. */
export function JobCard({ job }: { job: SessionSummary }) {
  const dispatch = useStoreDispatch();
  const title = useStoreSelector((state) =>
    chatDisplayTitle(job, state.chatMetadata[job.appSessionId]),
  );
  const reply = useReply(job.appSessionId);
  let detail = reply ? notificationSnippet(reply) : 'Done';
  if (sessionIsLive(job)) detail = 'Working…';
  else if (job.phase === 'failed') detail = 'Failed before it finished.';
  return (
    <div className="mx-auto mb-4 min-w-0 max-w-transcript">
      <BotCard label={`Job: ${title}`}>
        <BotCardRow
          leading={
            <Tile>
              <HarnessMark provider={job.provider} />
            </Tile>
          }
          title={title}
          detail={detail}
          onOpen={() => {
            dispatch({ type: 'SET_ACTIVE_SESSION', id: job.appSessionId });
          }}
        />
      </BotCard>
    </div>
  );
}
