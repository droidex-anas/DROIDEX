import { useState } from 'react';
import { Project } from '@droidex/icons';
import type { ProjectView, SessionSummary } from '@droidex/protocol';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { useFollowLatest } from '../../hooks/useFollowLatest';
import { CompactComposer } from '../../components/composer/CompactComposer';
import PromptInput from '../../components/PromptInput';
import { EmptyState } from '../../components/ui/EmptyState';
import { messageProject } from './client';
import { SessionFeed } from './SessionFeed';
import { WaitingStrip } from './WaitingStrip';

const COLUMN = 'mx-auto w-full max-w-4xl px-10';

/* The Project's main pane: the lead's chat, what waits on the user, and the
   composer. The user writes in the lead's chat as in any other; before the
   lead has a chat, a message wakes it. */
export function LeadChat({
  project,
  onOpenWorker,
}: {
  project: ProjectView;
  onOpenWorker: (taskId: string) => void;
}) {
  const follow = useFollowLatest();
  const leadId = project.lead.appSessionId;
  const lead = useStoreSelector((state): SessionSummary | undefined => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return leadId ? sessions[leadId] : undefined;
  });
  const archived = project.archivedAt !== undefined;

  return (
    <section aria-label="Project chat" className="flex min-w-0 flex-1 flex-col">
      {lead ? (
        <SessionFeed
          session={lead}
          follow={follow}
          className={`${COLUMN} min-w-0 py-6`}
          empty="The lead hasn't said anything yet."
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center px-10">
          <EmptyState
            icon={Project}
            title={archived ? 'This project is archived' : 'The lead is getting ready'}
            description={
              archived
                ? 'Unarchive it in settings to wake the lead again.'
                : 'It reads the goal and writes a plan first. Anything you send reaches it then.'
            }
          />
        </div>
      )}
      <div className={`${COLUMN} shrink-0`}>
        <WaitingStrip project={project} onOpenWorker={onOpenWorker} />
      </div>
      {archived ? (
        lead && (
          <p className={`${COLUMN} shrink-0 pb-5 text-center text-caption text-muted`}>
            Unarchive the project to message the lead.
          </p>
        )
      ) : lead ? (
        // The composer pads its own 12px, so the column keeps the rest of the feed's inset.
        <div className="mx-auto w-full max-w-4xl shrink-0 px-7 pb-2">
          <PromptInput appSessionId={lead.appSessionId} compact placeholder="Message the lead" />
        </div>
      ) : (
        <div className={`${COLUMN} shrink-0 pb-5`}>
          <WakeComposer projectId={project.id} onSent={follow.pinToLatest} />
        </div>
      )}
    </section>
  );
}

/* Before the lead has a chat, the user's message goes to its inbox and wakes it. */
function WakeComposer({ projectId, onSent }: { projectId: string; onSent: () => void }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    const sent = text;
    const message = sent.trim();
    if (!message || sending) return;
    setSending(true);
    setError(null);
    try {
      await messageProject(projectId, message);
      // Words typed while the message was on its way have not been sent.
      setText((current) => (current === sent ? '' : current));
      onSent();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <CompactComposer
        value={text}
        onChange={setText}
        onSend={() => void send()}
        canSend={!sending && text.trim() !== ''}
        placeholder="Message the lead"
        label="Message the lead"
        sendLabel="Send to the lead"
        maxHeight={240}
      />
      {error && (
        <p role="alert" className="px-3.5 pt-1.5 text-caption text-danger">
          {error}
        </p>
      )}
    </>
  );
}
