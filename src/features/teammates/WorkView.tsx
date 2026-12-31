import { useMemo } from 'react';
import { teammateOf, type SessionSummary } from '@droidex/protocol';
import { accentStyle } from '../../components/bots/accents';
import { openBotChat } from '../../components/bots/botChatOpen';
import PromptInput from '../../components/PromptInput';
import { BackButton } from '../../components/ui/BackButton';
import { WindowBar } from '../../components/ui/WindowBar';
import { useStoreApi, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';
import { sessionIsLive } from '../../lib/sessions';
import { SessionFeed } from '../projects/SessionFeed';
import { viewRowLeadPx } from '../tabs/tabStrip';
import { useTeammates } from './client';
import { COLUMN } from './Conversation';
import { TeammateBubble } from './TeammateBubble';
import { TeammateFace } from './TeammateFace';

/** One piece of a teammate's work, or a chat it started for that, in place of its conversation. */
export function WorkView({ work, fromBot }: { work: SessionSummary; fromBot: boolean }) {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  const id = work.appSessionId;
  const teammateId = teammateOf(work);
  const teammate = useTeammates((all) => all.teammates).find((one) => one.id === teammateId);
  // One that is gone stands here as the chat knew it, and takes no more messages.
  const look = (teammate ?? work.teammate)?.look;
  const title = useStoreSelector((state) => chatDisplayTitle(work, state.chatMetadata[id]));
  const lead = useStoreSelector(viewRowLeadPx);
  const parts = useMemo(() => [{ appSessionId: id }], [id]);
  const goBack = () => {
    const { activeTeammateWorkFrom: from, activeProjectId } = getState();
    if (from === 'session') dispatch({ type: 'CLOSE_TEAMMATES' });
    else if (from === 'automations') dispatch({ type: 'OPEN_AUTOMATIONS' });
    else if (from === 'project' && activeProjectId)
      dispatch({ type: 'OPEN_PROJECT', projectId: activeProjectId });
    else dispatch({ type: 'OPEN_TEAMMATES', teammateId });
    if (fromBot) openBotChat();
  };
  return (
    <div style={look && accentStyle(look.hue)} className="flex h-full min-h-0 flex-col">
      {/* The page's own controls stand at the end of it. */}
      <WindowBar lead={lead} className="pr-20">
        <BackButton onClick={goBack} />
        {look && <TeammateFace look={look} size={28} />}
        {!teammate && work.teammate && (
          <span className="shrink-0 text-body text-muted">{work.teammate.name}</span>
        )}
        <h1 className="min-w-0 flex-1 truncate text-body-strong text-primary">{title}</h1>
      </WindowBar>
      <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <SessionFeed
          parts={parts}
          live={sessionIsLive(work)}
          cwd={work.cwd}
          className={`${COLUMN} min-w-0 py-6`}
          empty="Nothing said yet."
          bubble={look && TeammateBubble}
        />
        {teammate && (
          <div className="shrink-0 pb-2">
            <PromptInput
              appSessionId={id}
              placeholder={work.teammate && `Message ${work.teammate.name}`}
              messaging
            />
          </div>
        )}
      </section>
    </div>
  );
}
