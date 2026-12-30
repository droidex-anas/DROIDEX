import { useState } from 'react';
import { ArrowLeft, Plus, Search } from '@droidex/icons';
import type { SessionSummary, Teammate } from '@droidex/protocol';
import { StateDot } from '../../components/ActivityStatusGlyph';
import { readTime } from '../../components/bots/chat/chatTime';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { Row, rowFill } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { WindowBar } from '../../components/ui/WindowBar';
import {
  shallowEqual,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { digestTranscriptMemo } from '../../lib/activityDigest';
import { notificationSnippet } from '../../lib/finishNotifications';
import { sessionAttention } from '../../lib/sessionAttention';
import { sessionIsLive, sessionIsUnread } from '../../lib/sessions';
import { useReply, useShownTeammate, useTeammates } from './client';
import { TeammateDialog } from './TeammateDialog';
import { TeammateFace } from './TeammateFace';
import { useTeammateChats } from './useTeammateChats';

const FACE_PX = 40;

/** The team, in the sidebar's place while Teammates is open: who they are, and the last thing each said. */
export function TeammatesList({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useStoreDispatch();
  const teammates = useTeammates((all) => all.teammates);
  const loaded = useTeammates((all) => all.loaded);
  const shown = useShownTeammate();
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const words = query.trim().toLowerCase();
  const found = teammates.filter(({ name, about }) =>
    `${name} ${about}`.toLowerCase().includes(words),
  );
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
            }}
          />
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
        </div>
      </div>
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
      <ul className="scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {found.map((teammate) => (
          <li key={teammate.id}>
            <TeammateRow
              teammate={teammate}
              active={teammate.id === shown?.id}
              onOpen={() => {
                dispatch({ type: 'OPEN_TEAMMATES', teammateId: teammate.id });
                onNavigate?.();
              }}
            />
          </li>
        ))}
        {found.length === 0 && (
          <li className="px-3 py-2 text-caption text-muted">{nothing(loaded, words)}</li>
        )}
      </ul>
      {adding && (
        <TeammateDialog
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </nav>
  );
}

function nothing(loaded: boolean, words: string): string {
  if (!loaded) return 'Loading teammates…';
  return words ? 'No teammate by that name.' : 'No teammates yet. Add one with +.';
}

function TeammateRow({
  teammate,
  active,
  onOpen,
}: {
  teammate: Teammate;
  active: boolean;
  onOpen: () => void;
}) {
  const chat = useTeammateChats(teammate.id).own.at(-1);
  const reply = useReply(chat?.appSessionId);
  const { doing, asking, unread } = useStoreSelector(
    (state) => standing(state, chat),
    shallowEqual,
  );
  const line = doing ?? (reply ? notificationSnippet(reply) : teammate.about);
  return (
    <button
      type="button"
      aria-current={active || undefined}
      onClick={onOpen}
      className={`flex w-full select-none items-center gap-3 rounded-md px-3 py-2.5 text-left ${rowFill(active)}`}
    >
      <TeammateFace
        look={teammate.look}
        size={FACE_PX}
        mood={chat && sessionIsLive(chat) ? 'working' : 'idle'}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
            {teammate.name}
          </span>
          {chat && (doing ?? reply) && (
            <span className="shrink-0 text-caption tabular-nums text-muted">
              {readTime(chat.updatedAt)}
            </span>
          )}
        </span>
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-caption text-muted">{line}</span>
          {(asking || unread) && (
            <StateDot asking={asking} label={asking ? 'Waits for you' : 'Unread'} />
          )}
        </span>
      </span>
    </button>
  );
}

/** What it waits for or works on now, and whether its answer is still to read. */
function standing(
  state: AppState,
  chat: SessionSummary | undefined,
): { doing: string | undefined; asking: boolean; unread: boolean } {
  if (!chat) return { doing: undefined, asking: false, unread: false };
  const id = chat.appSessionId;
  const live = sessionIsLive(chat);
  const attention = sessionAttention(
    id,
    state.pendingPermissions,
    state.pendingQuestions,
    state.pendingSecrets,
    live,
  );
  const events = Object.hasOwn(state.transcripts, id) ? state.transcripts[id] : [];
  let doing: string | undefined;
  if (attention) doing = attention === 'approval' ? 'Needs your approval' : 'Asks you something';
  else if (live) doing = digestTranscriptMemo(events)?.activity ?? 'Working…';
  return {
    doing,
    asking:
      attention !== null ||
      state.needsYou.some(({ parentAppSessionId }) => parentAppSessionId === id),
    unread:
      !state.projectFeeds.includes(id) && sessionIsUnread(chat, null, state.sessionLastSeen[id]),
  };
}
