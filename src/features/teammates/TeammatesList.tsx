import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, Plus, Search } from '@droidex/icons';
import type { AutomationRun, Teammate } from '@droidex/protocol';
import { StateDot } from '../../components/ActivityStatusGlyph';
import { openBotChat } from '../../components/bots/botChatOpen';
import { readTime } from '../../components/bots/chat/chatTime';
import { SidebarMovingRow } from '../../components/SidebarSessionList';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { Row, rowFill } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { WindowBar } from '../../components/ui/WindowBar';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { useSessionHistory } from '../../hooks/useSessionHistory';
import { notificationSnippet } from '../../lib/finishNotifications';
import { useAutomationSnapshot } from '../automations/client';
import { isFromBot, useShownTeammate, useTeammates } from './client';
import { helloOf } from './hello';
import { AddTeammate } from './TeammateChoice';
import { TeammateFace } from './TeammateFace';
import { failedStarts, isAutomationRun, newsOf } from './teammateNews';
import { useStanding } from './useStanding';
import { useTeammateChats } from './useTeammateChats';
import { useWriteTo } from './useWriteTo';

/** Fewer than this are seen at a glance. */
const SEARCHED_FROM = 9;

/** The team, in the sidebar's place while Teammates is open: who they are, and the last thing each did. */
export function TeammatesList({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useStoreDispatch();
  const teammates = useTeammates((all) => all.teammates);
  const loaded = useTeammates((all) => all.loaded);
  const { runs, scheduler } = useAutomationSnapshot();
  const shown = useShownTeammate();
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const writeTo = useWriteTo();
  const [fromBot] = useState(isFromBot);
  const failed = useMemo(
    () => new Map(teammates.map(({ id }) => [id, failedStarts(runs, id).at(-1)])),
    [teammates, runs],
  );
  const order = useStoreSelector((state) => {
    const moved = teammates.map(({ id }) => ({
      id,
      at: Math.max(newsOf(state, id).latest?.updatedAt ?? 0, failed.get(id)?.requestedAt ?? 0),
    }));
    return moved
      .sort((one, other) => other.at - one.at)
      .map(({ id }) => id)
      .join(' ');
  });
  // Under the pointer it stays as it is, so the row you reach for does not move away.
  const [held, setHeld] = useState<string>();
  const shownOrder = held ?? order;
  const places = shownOrder.split(' ');
  // Until one is opened, or once the open one is gone, the page shows the one on top.
  const top = places[0];
  const isAnyOpen = useStoreSelector(
    ({ activeTeammateId: id, activeTeammateWorkId: work }) =>
      work !== null || teammates.some((teammate) => teammate.id === id),
  );
  useLayoutEffect(() => {
    if (!isAnyOpen && top) dispatch({ type: 'OPEN_TEAMMATES', teammateId: top });
  }, [isAnyOpen, top, dispatch]);
  const searchable = teammates.length >= SEARCHED_FROM;
  const words = searchable ? query.trim().toLowerCase() : '';
  // In its order from the first look, which takes both lists.
  const found = (scheduler.ready ? teammates : [])
    .filter(({ name, about }) => `${name} ${about}`.toLowerCase().includes(words))
    .sort((one, other) => places.indexOf(one.id) - places.indexOf(other.id));
  return (
    <nav aria-label="Teammates" className="flex h-full flex-col">
      <WindowBar />
      <div className="px-2 pb-3 pt-2">
        <div className="relative">
          <Row
            icon={<ArrowLeft className="size-icon-md" />}
            label="Back to app"
            onClick={() => {
              dispatch({ type: 'CLOSE_TEAMMATES' });
              if (fromBot) openBotChat();
              onNavigate?.();
            }}
          />
          {/* With nobody yet, the page beside it is the choice itself. */}
          {teammates.length > 0 && (
            <Tooltip label="New teammate" className="absolute right-1.5 top-1/2 -translate-y-1/2">
              <Button
                variant="ghost"
                size="sm"
                icon={Plus}
                aria-label="New teammate"
                onClick={() => {
                  setAdding(true);
                }}
                className="touch-target"
              />
            </Tooltip>
          )}
        </div>
      </div>
      {searchable && (
        <div className="px-3 pb-2">
          <Input
            type="search"
            variant="compact"
            value={query}
            aria-label="Search teammates"
            placeholder="Search"
            leading={<Search className="mr-2 size-icon-sm" aria-hidden="true" />}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </div>
      )}
      <motion.ul
        layoutScroll
        onPointerEnter={() => {
          setHeld(order);
        }}
        onPointerLeave={() => {
          setHeld(undefined);
        }}
        className="scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto px-2 pb-4"
      >
        {found.map((teammate) => (
          <li key={teammate.id}>
            <SidebarMovingRow
              layoutId={`teammate ${teammate.id}`}
              order={shownOrder}
              arriving={false}
            >
              <TeammateRow
                teammate={teammate}
                failed={failed.get(teammate.id)}
                active={teammate.id === shown?.id}
                onOpen={({ detail }) => {
                  // The keyboard goes on from the row, as in any list.
                  if (detail > 0) writeTo(teammate.id);
                  else dispatch({ type: 'OPEN_TEAMMATES', teammateId: teammate.id });
                  onNavigate?.();
                }}
              />
            </SidebarMovingRow>
          </li>
        ))}
        {words && found.length === 0 && (
          <li className="px-3 py-2 text-caption text-muted">No teammate by that name.</li>
        )}
        {!loaded && (
          // Most are here before it would be read.
          <li
            className="cue-enter px-3 py-2 text-caption text-muted"
            style={{ animationDelay: '0.5s' }}
          >
            Loading teammates…
          </li>
        )}
      </motion.ul>
      {adding && (
        <AddTeammate
          onAdded={onNavigate}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </nav>
  );
}

function TeammateRow({
  teammate,
  failed,
  active,
  onOpen,
}: {
  teammate: Teammate;
  /** The last of its automations that never got to a chat. */
  failed: AutomationRun | undefined;
  active: boolean;
  onOpen: (event: MouseEvent) => void;
}) {
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  // Its conversation is there by the time it is opened.
  const [near, setNear] = useState(false);
  const turnTo = (isNear: boolean) => () => {
    setNear(isNear);
  };
  const conversation = useTeammateChats(teammate.id).own.at(-1);
  useSessionHistory(near && conversation ? conversation.appSessionId : null);
  const { latest, working, asking, unread } = useStoreSelector(
    (state) => newsOf(state, teammate.id),
    shallowEqual,
  );
  // What rested last can be a job that stopped while it works on.
  const tells = working ?? latest;
  const { status, says } = useStanding(tells);
  const neverBegan = failed && failed.requestedAt > (latest?.updatedAt ?? 0) ? failed : undefined;
  const at = neverBegan?.requestedAt ?? latest?.updatedAt;
  let line = tells ? notificationSnippet(says) : helloOf(teammate);
  if (asking) line = asking === 'approval' ? 'Needs your approval' : 'Asks you something';
  else if (neverBegan) line = `Didn’t finish: ${neverBegan.automation.title}`;
  else if (tells && status === 'failed' && isAutomationRun(tells))
    line = `Didn’t finish: ${tells.title}`;
  return (
    <button
      ref={row}
      type="button"
      aria-current={active || undefined}
      onClick={onOpen}
      onPointerEnter={turnTo(true)}
      onPointerLeave={turnTo(false)}
      onFocus={turnTo(true)}
      onBlur={turnTo(false)}
      className={`flex w-full select-none items-center gap-3 rounded-md px-3 py-2.5 text-left ${rowFill(active)}`}
    >
      <TeammateFace look={teammate.look} size={40} mood={working ? 'working' : 'idle'} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
            {teammate.name}
          </span>
          {at !== undefined && (
            <span className="shrink-0 text-caption tabular-nums text-muted">{readTime(at)}</span>
          )}
        </span>
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-caption text-muted">
            {line === '' ? '\u00a0' : line}
          </span>
          {(asking !== null || unread) && (
            <StateDot asking={asking !== null} label={asking ? 'Waits for you' : 'Unread'} />
          )}
        </span>
      </span>
    </button>
  );
}
