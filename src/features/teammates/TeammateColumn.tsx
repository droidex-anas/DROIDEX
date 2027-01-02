import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionSummary, Teammate } from '@droidex/protocol';
import { ScreenPlace } from '../../components/agent-screen/screenPlace';
import { BrowserPage } from '../../components/bots/chat/BrowserPage';
import { ShowEarlier } from '../../components/bots/chat/JobStory';
import { Notes } from '../../components/bots/chat/Notes';
import { SettingsGroup } from '../../components/bots/chat/SettingsGroup';
import { SidePanel } from '../../components/bots/chat/SidePanel';
import { useBotEscape } from '../../components/bots/chat/useBotEscape';
import { WorkRow } from '../../components/bots/chat/WorkRow';
import { StatusIcon } from '../../components/bots/kit/status';
import { ModelIcon } from '../../components/ModelIcon';
import { BackButton } from '../../components/ui/BackButton';
import { cn } from '../../components/ui/cn';
import { useScrolling } from '../../components/ui/useScrolling';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';
import { notificationSnippet } from '../../lib/finishNotifications';
import { sessionIsLive } from '../../lib/sessions';
import { useAutomationSnapshot } from '../automations/client';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import { Automations } from './Automations';
import { editMemory, useMemory } from './client';
import { useStanding } from './useStanding';
import { useTeammateChats } from './useTeammateChats';
import { WorkingScreens } from './WorkingScreens';

const SHOWN_AT_FIRST = 8;
const NOTE_LIMIT = 300;

/** Beside a teammate's chat: the screens it works on now and what is its own, or one page it has open. */
export function TeammateColumn({
  teammate,
  width,
  overlay,
  workId,
  pageOf,
  openPage,
  onBack,
  onClose,
}: {
  teammate: Teammate;
  width: number;
  overlay: boolean;
  /** The piece of work the chat beside it shows. */
  workId: string | undefined;
  /** The chat whose page is open here. */
  pageOf: string | null;
  openPage: ScreenPlace['openPage'];
  onBack: () => void;
  onClose: () => void;
}) {
  const { name } = teammate;
  const back = useRef<HTMLButtonElement>(null);
  const place = useMemo<ScreenPlace>(() => ({ picture: 'large', openPage }), [openPage]);
  useEffect(() => {
    if (pageOf) back.current?.focus({ preventScroll: true });
  }, [pageOf]);
  // Docked, it is part of the page and stays.
  useBotEscape(pageOf ? onBack : onClose, overlay || pageOf !== null);
  return (
    <SidePanel
      label={pageOf ? `${name}’s browser` : `About ${name}`}
      width={width}
      overlay={overlay}
      header={
        pageOf && (
          <>
            <BackButton ref={back} onClick={onBack} />
            <h2 className="min-w-0 flex-1 truncate pr-20 text-body-strong text-primary">Browser</h2>
          </>
        )
      }
    >
      {pageOf ? (
        <BrowserPage key={pageOf} chat={pageOf} name={name} />
      ) : (
        <ScreenPlace value={place}>
          <About
            teammate={teammate}
            workId={workId}
            onLeave={() => {
              if (overlay) onClose();
            }}
          />
        </ScreenPlace>
      )}
    </SidePanel>
  );
}

function About({
  teammate,
  workId,
  onLeave,
}: {
  teammate: Teammate;
  workId: string | undefined;
  /** Another chat takes the place of the one beside it. */
  onLeave: () => void;
}) {
  const { id, name, look } = teammate;
  const { own, runs, work } = useTeammateChats(id);
  const memory = useMemory(id);
  const { scheduler } = useAutomationSnapshot();
  const [all, setAll] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  useScrolling(scroll);
  const earlier = work.length - SHOWN_AT_FIRST;
  return (
    <div
      ref={scroll}
      className="scrollbar-while-scrolling flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-1 pb-6"
    >
      <WorkingScreens chats={[...own, ...runs, ...work].filter(sessionIsLive)} />
      {/* All at once, so none of it moves for what comes in after it. */}
      {scheduler.ready && memory && (
        <>
          <Automations teammate={teammate} />
          <Notes
            name={name}
            look={look}
            title="What I remember"
            notes={memory}
            limit={NOTE_LIMIT}
            onSave={(text, lineId) => editMemory(id, lineId, text)}
            onForget={(lineId) => void editMemory(id, lineId)}
          />
          {work.length > 0 && (
            <SettingsGroup title="Work">
              <ul>
                {(all ? work : work.slice(0, SHOWN_AT_FIRST)).map((chat) => (
                  <Work
                    key={chat.appSessionId}
                    chat={chat}
                    current={chat.appSessionId === workId}
                    onLeave={onLeave}
                  />
                ))}
              </ul>
              {earlier > 0 && (
                <div className="px-3 pt-1">
                  <ShowEarlier
                    count={earlier}
                    open={all}
                    onToggle={() => {
                      setAll(!all);
                    }}
                  />
                </div>
              )}
            </SettingsGroup>
          )}
        </>
      )}
    </div>
  );
}

/** Something it did in a chat of its own, or a chat it started for that. */
function Work({
  chat,
  current,
  onLeave,
}: {
  chat: SessionSummary;
  current: boolean;
  onLeave: () => void;
}) {
  const dispatch = useStoreDispatch();
  const id = chat.appSessionId;
  const title = useStoreSelector((state) => chatDisplayTitle(chat, state.chatMetadata[id]));
  const { status, says } = useStanding(chat);
  return (
    <li
      className={cn(
        'rounded-lg transition-colors duration-quick ease-out',
        current ? 'bg-active' : 'hover:bg-elevated',
      )}
    >
      <WorkRow
        mark={<StatusIcon status={status} />}
        title={title}
        runsOn={<ModelIcon provider={PROVIDER_MARKS[chat.provider]} size={14} />}
        at={chat.updatedAt}
        words={notificationSnippet(says)}
        tone={status === 'needs-you' ? 'asks' : 'plain'}
        current={current}
        oneLine
        onOpen={() => {
          dispatch({ type: 'SET_ACTIVE_SESSION', id });
          onLeave();
        }}
      />
    </li>
  );
}
