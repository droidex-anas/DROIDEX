import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SessionSummary, Teammate } from '@droidex/protocol';
import { ScreenPlace } from '../../components/agent-screen/screenPlace';
import { BrowserPage } from '../../components/bots/chat/BrowserPage';
import { ShowEarlier } from '../../components/bots/chat/JobStory';
import { SidePanel } from '../../components/bots/chat/SidePanel';
import { useBotEscape } from '../../components/bots/chat/useBotEscape';
import { WorkRow } from '../../components/bots/chat/WorkRow';
import { StatusIcon } from '../../components/bots/kit/status';
import { BackButton } from '../../components/ui/BackButton';
import { cn } from '../../components/ui/cn';
import { useScrolling } from '../../components/ui/useScrolling';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';
import { notificationSnippet } from '../../lib/finishNotifications';
import { sessionIsLive } from '../../lib/sessions';
import { PanelSection, PanelText } from '../projects/PanelSection';
import { useStanding } from './useStanding';
import { useTeammateChats } from './useTeammateChats';
import { WorkingScreens } from './WorkingScreens';

const SHOWN_AT_FIRST = 8;

/** Beside a teammate's chat: the screens it works on now and what it works on, or one page it has open. */
export function TeammateColumn({
  teammate,
  width,
  overlay,
  jobId,
  pageOf,
  openPage,
  covered,
  onBack,
  onClose,
  children,
}: {
  teammate: Teammate;
  width: number;
  overlay: boolean;
  /** The job the chat beside it shows. */
  jobId: string | undefined;
  /** The chat whose page is open here. */
  pageOf: string | null;
  openPage: ScreenPlace['openPage'];
  /** Something else is open over it. */
  covered: boolean;
  onBack: () => void;
  onClose: () => void;
  /** Stands between its screens and its work. */
  children: ReactNode;
}) {
  const { name } = teammate;
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (pageOf) back.current?.focus({ preventScroll: true });
  }, [pageOf]);
  // Docked, it is part of the page and stays.
  useBotEscape(pageOf ? onBack : onClose, (overlay || pageOf !== null) && !covered);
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
        <ScreenPlace value={{ picture: 'large', openPage }}>
          <About
            teammate={teammate}
            jobId={jobId}
            onLeave={() => {
              if (overlay) onClose();
            }}
          >
            {children}
          </About>
        </ScreenPlace>
      )}
    </SidePanel>
  );
}

function About({
  teammate: { id, name },
  jobId,
  onLeave,
  children,
}: {
  teammate: Teammate;
  jobId: string | undefined;
  /** Another chat takes the place of the one beside it. */
  onLeave: () => void;
  children: ReactNode;
}) {
  const { own, work } = useTeammateChats(id);
  const [all, setAll] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  useScrolling(scroll);
  const earlier = work.length - SHOWN_AT_FIRST;
  return (
    <div
      ref={scroll}
      className="scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-6"
    >
      <WorkingScreens chats={[...own, ...work].filter(sessionIsLive)} />
      {children}
      <PanelSection title="Work">
        {work.length === 0 && (
          <PanelText muted>{`What ${name} does for your other chats shows up here.`}</PanelText>
        )}
        <ul>
          {(all ? work : work.slice(0, SHOWN_AT_FIRST)).map((chat) => (
            <Work
              key={chat.appSessionId}
              chat={chat}
              current={chat.appSessionId === jobId}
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
      </PanelSection>
    </div>
  );
}

/** A job of its, or a chat it started for one. */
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
        at={chat.updatedAt}
        words={notificationSnippet(says)}
        asks={status === 'needs-you'}
        current={current}
        onOpen={() => {
          dispatch({ type: 'SET_ACTIVE_SESSION', id });
          onLeave();
        }}
      />
    </li>
  );
}
