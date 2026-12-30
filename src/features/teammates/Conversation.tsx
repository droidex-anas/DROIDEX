import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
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
import { isAppTool } from '../../lib/appTools';
import { compactionSettingsSnapshot } from '../../lib/compactionSettings';
import { sessionIsLive } from '../../lib/sessions';
import { newChatSettings } from '../../lib/sideChats';
import { useEditChatDraft } from '../composer-drafts/chatDraft';
import {
  composerDraftIsEmpty,
  EMPTY_COMPOSER_DRAFT,
  type ComposerDraft,
  type ComposerDraftKey,
  type ComposerDraftPatch,
} from '../composer-drafts/composerDrafts';
import { effectiveProvider } from '../providers/providerDraft';
import { LeadSwitch } from '../projects/LeadSwitch';
import { readToStart, shownTranscripts } from '../projects/projectFeed';
import { SessionFeed, type FeedNote, type FeedPart } from '../projects/SessionFeed';
import { ChatReply } from './ChatReply';
import { takeFirstMessage, useTeammates, writeFirstMessage } from './client';
import { TeammateFace } from './TeammateFace';
import { TeammateModelChip } from './TeammateModelChip';
import { useTeammateChats } from './useTeammateChats';

const NeedsYouList = lazy(() => import('../../components/NeedsYouList'));

// The app's reading frame, as in any chat.
export const COLUMN = 'mx-auto w-full max-w-4xl px-10';

/**
 * The lasting conversation with a teammate. It is one ordinary chat, and goes
 * on in a new one below a divider once the teammate moves to another harness.
 */
export function Conversation({ teammate }: { teammate: Teammate }) {
  const { getState } = useStoreApi();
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

  const currentId = current?.appSessionId;
  const editDraft = useEditChatDraft(currentId ?? null);
  // Its own field takes over from the first message's, with what was typed since.
  const opened = written && !sent;
  useEffect(() => {
    if (!currentId || !opened) return;
    const text = takeFirstMessage(teammate.id);
    dispatch({ type: 'SEED_COMPOSER', appSessionId: currentId, text, focus: true });
  }, [currentId, opened, dispatch, teammate.id]);

  // Only the chat on screen has a composer, so what waits in an earlier one's comes along.
  useEffect(() => {
    if (!currentId) return;
    for (const { appSessionId } of own.slice(0, -1).reverse()) {
      dispatch({ type: 'MOVE_QUEUE', fromAppSessionId: appSessionId, toAppSessionId: currentId });
      const from: ComposerDraftKey = `chat:${appSessionId}`;
      const left = getState().composerDrafts[from];
      if (!left || composerDraftIsEmpty(left)) continue;
      dispatch({ type: 'COMPOSER_EDIT', key: `chat:${currentId}`, update: withDraft(left) });
      dispatch({ type: 'COMPOSER_EDIT', key: from, update: () => EMPTY_COMPOSER_DRAFT });
    }
  }, [own, currentId, dispatch, getState]);

  // Another harness answers in a new chat, so the words not sent yet move to its first message.
  const bringDraft = () => {
    const draft = currentId && getState().composerDrafts[`chat:${currentId}`]?.text;
    if (!draft) return;
    editDraft(null, () => ({ text: '' }));
    writeFirstMessage(teammate.id, { draft });
  };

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
          tail={
            <>
              {starting}
              <Suspense fallback={null}>
                {own.map(({ appSessionId }) => (
                  <NeedsYouList key={appSessionId} parentAppSessionId={appSessionId} />
                ))}
              </Suspense>
            </>
          }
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
              <Job key={job.appSessionId} job={job} />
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
            modelControl={
              <TeammateModelChip teammate={teammate} chat={current} onHarness={bringDraft} />
            }
          />
        </div>
      ) : (
        // Its field stands where the chat's own will, so the first answer moves nothing.
        <div className="shrink-0 px-6 pb-5 pt-2 phone:px-3">
          <div className="mx-auto max-w-composer">
            <FirstMessage teammate={teammate} />
            <div className="flex justify-end pt-2.5 text-label font-normal">
              <TeammateModelChip teammate={teammate} />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** What was left unsent goes before the draft. A skill stays behind: it belongs to the harness left. */
const withDraft =
  (left: ComposerDraft) =>
  (draft: ComposerDraft): ComposerDraftPatch => ({
    text: [left.text, draft.text].filter(Boolean).join('\n'),
    pastedTexts: [...left.pastedTexts, ...draft.pastedTexts],
    attachedFiles: [...left.attachedFiles, ...draft.attachedFiles],
    images: [...left.images, ...draft.images],
    pastedFiles: [...left.pastedFiles, ...draft.pastedFiles],
    activeSkills: [...left.activeSkills.filter(isAppTool), ...draft.activeSkills],
    visualizeSelected: left.visualizeSelected || draft.visualizeSelected,
    nextSequence: Math.max(left.nextSequence, draft.nextSequence),
  });

/** Something it did for another chat. */
function Job({ job }: { job: SessionSummary }) {
  return (
    <div className="mx-auto flex w-full max-w-transcript pb-2">
      <ChatReply chat={job} />
    </div>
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
                node: <Job job={job} />,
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
  const loaded: Partial<AppState['historyLoaded']> = state.historyLoaded;
  const whole = parts.every(({ appSessionId, opened }) =>
    readToStart({
      loaded: loaded[appSessionId] ?? false,
      olderCursor: state.historyCursor[appSessionId],
      opened,
    }),
  );
  // Only what the feed shows: an earlier chat it still waits for has no row to stand after.
  const chats = Object.values(shownTranscripts(state, parts)).reverse();
  const places: Record<string, string | undefined> = {};
  for (const { appSessionId, createdAt } of jobs) {
    let after: string | undefined;
    for (const events of chats) {
      if (!events?.length || events[0].ts > createdAt) continue;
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
