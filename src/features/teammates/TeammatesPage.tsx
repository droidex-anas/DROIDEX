import { useState } from 'react';
import { Settings, Plus } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Tooltip } from '../../components/ui/Tooltip';
import { WindowBar } from '../../components/ui/WindowBar';
import { useStoreSelector } from '../../hooks/useStore';
import { viewRowLeadPx } from '../tabs/tabStrip';
import { useShownTeammate, useTeammates } from './client';
import { Conversation } from './Conversation';
import { JobView } from './JobView';
import { TeammateDialog } from './TeammateDialog';
import { TeammateFace } from './TeammateFace';
import { TeammatesIcon } from './TeammatesIcon';

// Shown with the page, over the sidebar, so it loads with it.
export { TeammatesList } from './TeammatesList';

/** One teammate at a time: the lasting conversation with it, and what it did for other chats. */
export function TeammatesPage() {
  const loaded = useTeammates((all) => all.loaded);
  const teammate = useShownTeammate();
  const job = useStoreSelector(({ activeTeammateJobId: id, sessions }) =>
    id && Object.hasOwn(sessions, id) ? sessions[id] : undefined,
  );
  const lead = useStoreSelector(viewRowLeadPx);
  const [editing, setEditing] = useState(false);
  const dialog = editing && (
    <TeammateDialog
      teammate={teammate}
      onClose={() => {
        setEditing(false);
      }}
    />
  );
  // A job outlives a teammate the user removed.
  if (job) return <JobView key={job.appSessionId} job={job} />;
  if (!teammate)
    return (
      <div className="flex h-full min-h-0 flex-col">
        <WindowBar />
        <div className="flex min-h-0 flex-1 items-center justify-center px-10">
          {loaded ? (
            <EmptyState
              illustration={<TeammatesIcon />}
              title="No teammates yet"
              description="Give one a name and a job, then talk to it here or tag it in any chat."
            >
              <Button
                icon={Plus}
                onClick={() => {
                  setEditing(true);
                }}
              >
                New teammate
              </Button>
            </EmptyState>
          ) : (
            <p className="text-body text-muted">Loading teammates…</p>
          )}
        </div>
        {dialog}
      </div>
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <WindowBar lead={lead}>
        <TeammateFace look={teammate.look} size={28} />
        <h1 className="shrink-0 text-body-strong text-primary">{teammate.name}</h1>
        <p className="min-w-0 flex-1 truncate text-body text-muted">{teammate.about}</p>
        <Tooltip label={`${teammate.name}’s settings`}>
          <Button
            variant="ghost"
            size="sm"
            icon={Settings}
            aria-label={`${teammate.name}’s settings`}
            onClick={() => {
              setEditing(true);
            }}
          />
        </Tooltip>
      </WindowBar>
      <Conversation key={teammate.id} teammate={teammate} />
      {dialog}
    </div>
  );
}
