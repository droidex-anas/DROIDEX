import { useState } from 'react';
import { Settings, Plus } from '@droidex/icons';
import { accentStyle } from '../../components/bots/accents';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Tooltip } from '../../components/ui/Tooltip';
import { WindowBar } from '../../components/ui/WindowBar';
import { useStoreSelector } from '../../hooks/useStore';
import { useShownTeammate, useTeammates } from './client';
import { Conversation } from './Conversation';
import { JobView } from './JobView';
import { TeammateDialog } from './TeammateDialog';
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
    <div style={accentStyle(teammate.look.hue)} className="relative flex h-full min-h-0 flex-col">
      <WindowBar className="absolute inset-x-0 top-0 z-20 justify-end">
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
      <Conversation
        key={teammate.id}
        teammate={teammate}
        onSettings={() => {
          setEditing(true);
        }}
      />
      {dialog}
    </div>
  );
}
