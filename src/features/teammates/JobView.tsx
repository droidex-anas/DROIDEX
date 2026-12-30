import { useMemo } from 'react';
import { ArrowLeft } from '@droidex/icons';
import { teammateOf, type SessionSummary } from '@droidex/protocol';
import { accentStyle } from '../../components/bots/accents';
import PromptInput from '../../components/PromptInput';
import { Button } from '../../components/ui/Button';
import { WindowBar } from '../../components/ui/WindowBar';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';
import { sessionIsLive } from '../../lib/sessions';
import { SessionFeed } from '../projects/SessionFeed';
import { viewRowLeadPx } from '../tabs/tabStrip';
import { useTeammates } from './client';
import { COLUMN } from './Conversation';
import { TeammateBubble } from './TeammateBubble';
import { TeammateFace } from './TeammateFace';

/** One job of a teammate, or a chat it started for one, in place of its conversation. */
export function JobView({ job }: { job: SessionSummary }) {
  const dispatch = useStoreDispatch();
  const id = job.appSessionId;
  const teammateId = teammateOf(job);
  const teammate = useTeammates((all) => all.teammates).find((one) => one.id === teammateId);
  const title = useStoreSelector((state) => chatDisplayTitle(job, state.chatMetadata[id]));
  const lead = useStoreSelector(viewRowLeadPx);
  const parts = useMemo(() => [{ appSessionId: id }], [id]);
  const back = `Back to ${teammate?.name ?? 'teammates'}`;
  return (
    <div
      style={teammate && accentStyle(teammate.look.hue)}
      className="flex h-full min-h-0 flex-col"
    >
      {/* The page's own controls stand at the end of it. */}
      <WindowBar lead={lead} className="pr-20">
        <Button
          variant="ghost"
          size="sm"
          icon={ArrowLeft}
          aria-label={back}
          title={back}
          onClick={() => {
            dispatch({ type: 'OPEN_TEAMMATES', teammateId });
          }}
        />
        {teammate && <TeammateFace look={teammate.look} size={28} />}
        <h1 className="min-w-0 flex-1 truncate text-body-strong text-primary">{title}</h1>
      </WindowBar>
      <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <SessionFeed
          parts={parts}
          live={sessionIsLive(job)}
          cwd={job.cwd}
          className={`${COLUMN} min-w-0 py-6`}
          empty="Nothing said yet."
          bubble={teammate && TeammateBubble}
        />
        <div className="shrink-0 pb-2">
          <PromptInput appSessionId={id} messaging />
        </div>
      </section>
    </div>
  );
}
