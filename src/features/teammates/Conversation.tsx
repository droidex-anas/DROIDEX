import { useEffect, useMemo, useState } from 'react';
import { continuesIn, type SessionSummary, type Teammate } from '@droidex/protocol';
import { CompactComposer } from '../../components/composer/CompactComposer';
import PromptInput from '../../components/PromptInput';
import { WorkingIndicator } from '../../components/transcript/primitives';
import { UserBubble } from '../../components/transcript/UserBubble';
import {
  shallowEqual,
  useStoreApi,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { createSession, newClientRef } from '../../lib/commands';
import { compactionSettingsSnapshot } from '../../lib/compactionSettings';
import { sessionIsLive } from '../../lib/sessions';
import { newChatSettings } from '../../lib/sideChats';
import { effectiveProvider } from '../providers/providerDraft';
import { LeadSwitch } from '../projects/LeadSwitch';
import { readToStart } from '../projects/projectFeed';
import { SessionFeed, type FeedNote, type FeedPart } from '../projects/SessionFeed';
import { takeFirstMessage, useTeammates, writeFirstMessage } from './client';
import { JobCard } from './JobCard';
import { TeammateFace } from './TeammateFace';
import { useTeammateChats } from './useTeammateChats';

// The app's reading frame, as in any chat.
const COLUMN = 'mx-auto w-full max-w-4xl px-10';

/**
 * The lasting conversation with a teammate. It is one ordinary chat, and goes
 * on in a new one below a divider once the teammate moves to another harness.
 */
export function Conversation({ teammate }: { teammate: Teammate }) {
  const dispatch = useStoreDispatch();
  const { own, jobs } = useTeammateChats(teammate.id);
  const sent = useTeammates(({ firstMessages }) => firstMessages[teammate.id]?.sent);
  const written = useTeammates(({ firstMessages }) => firstMessages[teammate.id] !== undefined);
  const chat = own.at(-1);
  const current = chat && continuesIn(teammate, chat) ? chat : undefined;
  const [seenAtFirst] = useState(() => new Set(own.map(({ appSessionId }) => appSessionId)));
  const parts = useMemo(
    () =>
      own.map(
        (part, index): FeedPart => ({
          appSessionId: part.appSessionId,
          opened: !seenAtFirst.has(part.appSessionId),
          // Its model can change within the chat, so only the harness is named.
          divider: index > 0 && (
            <LeadSwitch
              lead={{ provider: part.provider }}
              previous={{ provider: own[index - 1].provider }}
            />
          ),
        }),
      ),
    [own, seenAtFirst],
  );
  const cards = useJobCards(jobs, parts);

  // Its own field takes over from the first message's, with what was typed since.
  const currentId = current?.appSessionId;
  const opened = written && !sent;
  useEffect(() => {
    if (!currentId || !opened) return;
    const text = takeFirstMessage(teammate.id);
    dispatch({ type: 'SEED_COMPOSER', appSessionId: currentId, text, focus: true });
  }, [currentId, opened, dispatch, teammate.id]);

  const starting = sent && (
    <div className="mx-auto flex w-full max-w-transcript flex-col gap-6 pt-2">
      <UserBubble event={{ text: sent.text }} />
      <WorkingIndicator />
    </div>
  );

  return (
    <section
      aria-label={`Conversation with ${teammate.name}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {chat ? (
        <SessionFeed
          parts={parts}
          live={sessionIsLive(chat)}
          cwd={chat.cwd}
          className={`${COLUMN} min-w-0 py-6`}
          empty=""
          texting
          notes={cards}
          tail={starting}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className={`${COLUMN} flex flex-1 flex-col justify-end py-6`}>
            {!starting && (
              <div className="my-auto flex flex-col items-center gap-1 text-center">
                <TeammateFace look={teammate.look} size={96} />
                <h2 className="mt-2 text-heading text-primary">{teammate.name}</h2>
                <p className="text-balance text-body text-muted">{teammate.about}</p>
              </div>
            )}
            {jobs.map((job) => (
              <JobCard key={job.appSessionId} job={job} />
            ))}
            {starting}
          </div>
        </div>
      )}
      {current ? (
        <div className="shrink-0 pb-2">
          <PromptInput
            appSessionId={current.appSessionId}
            placeholder={`Message ${teammate.name}`}
            modelControl={<></>}
          />
        </div>
      ) : (
        // Its field stands where the chat's own will, so the first answer moves nothing.
        <div className="shrink-0 px-6 pb-14 pt-2 phone:px-3">
          <div className="mx-auto max-w-composer">
            <FirstMessage teammate={teammate} />
          </div>
        </div>
      )}
    </section>
  );
}

/** Its latest jobs, each where the conversation was when it began. */
function useJobCards(jobs: readonly SessionSummary[], parts: readonly FeedPart[]): FeedNote[] {
  const places = useStoreSelector((state) => placesOf(state, jobs, parts), shallowEqual);
  return useMemo(
    () =>
      jobs.flatMap((job): FeedNote[] =>
        job.appSessionId in places
          ? [
              {
                key: job.appSessionId,
                after: places[job.appSessionId],
                node: <JobCard job={job} />,
              },
            ]
          : [],
      ),
    [jobs, places],
  );
}

/** The event each job began after. One from before the loaded history has no place yet. */
function placesOf(
  state: AppState,
  jobs: readonly SessionSummary[],
  parts: readonly FeedPart[],
): Record<string, string | undefined> {
  const transcripts: Partial<AppState['transcripts']> = state.transcripts;
  const loaded: Partial<AppState['historyLoaded']> = state.historyLoaded;
  const whole = parts.every(({ appSessionId, opened }) =>
    readToStart({
      loaded: loaded[appSessionId] ?? false,
      olderCursor: state.historyCursor[appSessionId],
      opened,
    }),
  );
  const chats = parts.map(({ appSessionId }) => transcripts[appSessionId] ?? []).reverse();
  const places: Record<string, string | undefined> = {};
  for (const { appSessionId, createdAt } of jobs) {
    let after: string | undefined;
    for (const events of chats) {
      if (!events.length || events[0].ts > createdAt) continue;
      after = events.findLast(({ ts }) => ts <= createdAt)?.id;
      if (after) break;
    }
    if (after || whole) places[appSessionId] = after;
  }
  return places;
}

/** Before there is a chat with it, or once it moved to another harness: these words open one. */
function FirstMessage({ teammate }: { teammate: Teammate }) {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  const {
    draft = '',
    sent,
    error,
  } = useTeammates(({ firstMessages }) => firstMessages[teammate.id]) ?? {};
  const text = draft.trim();

  const send = () => {
    const state = getState();
    const provider = effectiveProvider(state.draftProvider, state.providerStatuses);
    const clientRef = newClientRef();
    try {
      createSession({
        clientRef,
        teammateId: teammate.id,
        title: teammate.name,
        goal: text,
        typed: true,
        sessionPurpose: 'chat',
        interactionMode: 'auto',
        autonomy: teammate.autonomy,
        ...newChatSettings(provider, state),
        ...compactionSettingsSnapshot(state),
      });
    } catch (failure) {
      writeFirstMessage(teammate.id, {
        draft,
        error: failure instanceof Error ? failure.message : String(failure),
      });
      return;
    }
    dispatch({
      type: 'SET_PENDING_COMPOSE',
      clientRef,
      text,
      skills: [],
      files: [],
      originHoldId: null,
    });
    writeFirstMessage(teammate.id, { draft: '', sent: { clientRef, text } });
  };

  return (
    <>
      <CompactComposer
        value={draft}
        onChange={(next) => {
          writeFirstMessage(teammate.id, { draft: next, sent });
        }}
        onSend={send}
        canSend={!sent && text !== ''}
        placeholder={`Message ${teammate.name}`}
        label={`Message ${teammate.name}`}
        sendLabel="Send"
        maxHeight={240}
        autoFocus
      />
      {error && (
        <p role="alert" className="px-3.5 pt-1.5 text-caption text-danger">
          {error}
        </p>
      )}
    </>
  );
}
