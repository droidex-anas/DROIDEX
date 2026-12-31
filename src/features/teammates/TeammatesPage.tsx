import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { PanelRight, Plus, Settings } from '@droidex/icons';
import { teammateOf, type SessionSummary, type Teammate } from '@droidex/protocol';
import { ScreenPlace } from '../../components/agent-screen/screenPlace';
import { accentStyle } from '../../components/bots/accents';
import { useBotUi } from '../../components/bots/chat/botUi';
import { closePageWindow } from '../../components/bots/chat/pageControl';
import { PageWindow } from '../../components/bots/chat/PageWindow';
import { fitPanel, halfOf, ROWS_PX } from '../../components/bots/chat/panelFit';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Tooltip } from '../../components/ui/Tooltip';
import { WindowBar } from '../../components/ui/WindowBar';
import { useStoreSelector } from '../../hooks/useStore';
import { useWidth } from '../../hooks/useWidth';
import { getLocalStorage } from '../../lib/localStorage';
import { hasNativeBrowser } from '../../lib/nativeBrowser';
import type { WorkspaceScope } from '../../lib/workspaces';
import type { AutomationEditorState } from '../automations/types';
import { useShownTeammate, useTeammates } from './client';
import { Conversation } from './Conversation';
import { JobView } from './JobView';
import { Routines } from './Routines';
import { TeammateColumn } from './TeammateColumn';
import { TeammateDialog } from './TeammateDialog';
import { TeammatesIcon } from './TeammatesIcon';

// Shown with the page, over the sidebar, so it loads with it.
export { TeammatesList } from './TeammatesList';

const AutomationEditorPane = lazy(async () => {
  const module = await import('../automations/AutomationEditorPane');
  return { default: module.AutomationEditorPane };
});

const COLUMN_KEY = 'droid-teammates-column';

interface Workspaces {
  workspaceScopes: readonly WorkspaceScope[];
  workspaceScopesReady: boolean;
}

/** One teammate at a time, and what it did for other chats. */
export function TeammatesPage(workspaces: Workspaces) {
  const loaded = useTeammates((all) => all.loaded);
  const teammate = useShownTeammate();
  const job = useStoreSelector(({ activeTeammateJobId: id, sessions }) =>
    id && Object.hasOwn(sessions, id) ? sessions[id] : undefined,
  );
  const [adding, setAdding] = useState(false);
  // A job outlives a teammate the user removed.
  if (job && teammateOf(job) !== teammate?.id) return <JobView key={job.appSessionId} job={job} />;
  if (teammate)
    return <Room key={teammate.id} teammate={teammate} job={job} workspaces={workspaces} />;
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
                setAdding(true);
              }}
            >
              New teammate
            </Button>
          </EmptyState>
        ) : (
          <p className="text-body text-muted">Loading teammates…</p>
        )}
      </div>
      {adding && (
        <TeammateDialog
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </div>
  );
}

/** The lasting conversation with a teammate, or one job of its, and beside either what it is at. */
function Room({
  teammate,
  job,
  workspaces,
}: {
  teammate: Teammate;
  job: SessionSummary | undefined;
  workspaces: Workspaces;
}) {
  const { name } = teammate;
  const { pageWindow } = useBotUi();
  const [editing, setEditing] = useState(false);
  const [routine, setRoutine] = useState<AutomationEditorState | null>(null);
  const [pageOf, setPageOf] = useState<string | null>(null);
  // What the user last did with the column. Until then it is there wherever it fits beside the chat.
  const [chosen, setChosen] = useState(() =>
    getLocalStorage()?.getItem(COLUMN_KEY) === 'closed' ? false : null,
  );
  const root = useRef<HTMLDivElement>(null);
  const room = useWidth(root);
  const { width, overlay } = fitPanel(pageOf ? halfOf(room) : ROWS_PX, room);
  const open = chosen ?? !overlay;
  const close = () => {
    setChosen(false);
  };
  const back = () => {
    setPageOf(null);
  };
  const toggle = () => {
    back();
    setChosen(!open);
    // Where its rows go over the chat it opens for a look, which says nothing about the next visit.
    if (!fitPanel(ROWS_PX, room).overlay)
      getLocalStorage()?.setItem(COLUMN_KEY, open ? 'closed' : 'open');
  };
  const openPage = hasNativeBrowser()
    ? (chat: string) => {
        setPageOf(chat);
        setChosen(true);
      }
    : undefined;
  const openSettings = () => {
    setEditing(true);
  };
  // Left from under it, a page you took does not wait for your return.
  useEffect(() => closePageWindow, []);

  const toggleLabel = open ? 'Hide details' : 'Show details';
  return (
    // Its own layer, so the Browser host's page draws over the column that holds its place.
    <div
      ref={root}
      style={accentStyle(teammate.look.hue)}
      className="relative isolate flex h-full min-h-0 overflow-hidden"
    >
      <div
        // On a phone the column covers it whole.
        inert={open && width === room}
        onPointerDown={() => {
          if (open && overlay && !routine) close();
        }}
        className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <ScreenPlace value={{ picture: open && !pageOf ? 'beside' : 'small', openPage }}>
          {job ? (
            <JobView key={job.appSessionId} job={job} />
          ) : (
            <>
              <WindowBar className="absolute inset-x-0 top-0 z-20" />
              <Conversation teammate={teammate} onSettings={openSettings} />
            </>
          )}
        </ScreenPlace>
      </div>
      {/* Once the room is known, so a column that is there from the start does not slide in. */}
      {room > 0 && (
        <AnimatePresence initial={false}>
          {open && (
            <TeammateColumn
              key="column"
              teammate={teammate}
              width={width}
              overlay={overlay}
              jobId={job?.appSessionId}
              pageOf={pageOf}
              openPage={openPage}
              covered={routine !== null}
              onBack={back}
              onClose={close}
            >
              <Routines teammate={teammate} onEdit={setRoutine} />
            </TeammateColumn>
          )}
        </AnimatePresence>
      )}
      {/* Over the chat and the column alike, so neither button moves. Last, for the drag strips under it. */}
      <div
        data-electron-drag-region
        className="window-strip absolute right-0 top-0 z-20 flex items-center gap-1 pr-2"
      >
        <Tooltip label={`${name}’s settings`} placement="bottom">
          <Button
            variant="ghost"
            size="md"
            icon={Settings}
            aria-label={`${name}’s settings`}
            onClick={openSettings}
            className="touch-target"
          />
        </Tooltip>
        <Tooltip label={toggleLabel} placement="bottom">
          <Button
            variant="ghost"
            size="md"
            icon={PanelRight}
            aria-label={toggleLabel}
            aria-pressed={open}
            onClick={toggle}
            className="touch-target"
          />
        </Tooltip>
      </div>
      {/* Here before it is needed, so it can slide in and out. */}
      <Suspense fallback={null}>
        <AutomationEditorPane editor={routine} onEditor={setRoutine} {...workspaces} />
      </Suspense>
      {editing && (
        <TeammateDialog
          teammate={teammate}
          onClose={() => {
            setEditing(false);
          }}
        />
      )}
      {pageWindow && <PageWindow chat={pageWindow} name={name} />}
    </div>
  );
}
