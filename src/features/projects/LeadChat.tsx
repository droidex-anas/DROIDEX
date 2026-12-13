import { useState } from 'react';
import { Project } from '@droidex/icons';
import type { ProjectView, SessionSummary } from '@droidex/protocol';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { useFollowLatest } from '../../hooks/useFollowLatest';
import { sessionIsLive } from '../../lib/sessions';
import AskUserInline from '../../components/AskUserInline';
import { CompactComposer } from '../../components/composer/CompactComposer';
import PermissionInline from '../../components/PermissionInline';
import PlanApprovalInline from '../../components/PlanApprovalInline';
import { EmptyState } from '../../components/ui/EmptyState';
import { messageProject } from './client';
import { SessionFeed } from './SessionFeed';
import { WaitingStrip } from './WaitingStrip';

const COLUMN = 'mx-auto w-full max-w-4xl px-10';

/* The Project's main pane: the lead's chat, what waits on the user, and the
   composer. The user's messages reach the lead on its next turn. */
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
      <div className={`${COLUMN} shrink-0 pb-5`}>
        {leadId && (
          <div className="empty:hidden">
            <PlanApprovalInline appSessionId={leadId} />
            <PermissionInline appSessionId={leadId} />
            <AskUserInline appSessionId={leadId} className="mb-2.5" />
          </div>
        )}
        <WaitingStrip project={project} onOpenWorker={onOpenWorker} />
        <LeadComposer
          projectId={project.id}
          archived={archived}
          leadBusy={lead !== undefined && sessionIsLive(lead)}
          onSent={follow.pinToLatest}
        />
      </div>
    </section>
  );
}

function LeadComposer({
  projectId,
  archived,
  leadBusy,
  onSent,
}: {
  projectId: string;
  archived: boolean;
  leadBusy: boolean;
  onSent: () => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);

  const send = async () => {
    const sent = text;
    const message = sent.trim();
    if (!message || sending) return;
    setSending(true);
    setNote(null);
    try {
      await messageProject(projectId, message);
      // Words typed while the message was on its way have not been sent.
      setText((current) => (current === sent ? '' : current));
      onSent();
      if (leadBusy)
        setNote({ text: 'The lead reads this when its current turn ends.', failed: false });
    } catch (error) {
      setNote({ text: error instanceof Error ? error.message : String(error), failed: true });
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <CompactComposer
        value={text}
        onChange={(value) => {
          setText(value);
          if (note && !note.failed) setNote(null);
        }}
        onSend={() => void send()}
        canSend={!archived && !sending && text.trim() !== ''}
        placeholder={archived ? 'Unarchive the project to message the lead' : 'Message the lead'}
        label="Message the lead"
        sendLabel="Send to the lead"
        maxHeight={240}
      />
      {note && (
        <p
          role={note.failed ? 'alert' : 'status'}
          className={`px-3.5 pt-1.5 text-caption ${note.failed ? 'text-danger' : 'text-muted'}`}
        >
          {note.text}
        </p>
      )}
    </>
  );
}
