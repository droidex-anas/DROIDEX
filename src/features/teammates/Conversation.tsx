import { lazy, Suspense, useLayoutEffect, useMemo, useState } from 'react';
import {
  continuesIn,
  type ProviderKind,
  type SessionSummary,
  type Teammate,
} from '@droidex/protocol';
import PromptInput, { type ChatStart } from '../../components/PromptInput';
import { WorkingIndicator } from '../../components/transcript/primitives';
import { UserBubble } from '../../components/transcript/UserBubble';
import {
  shallowEqual,
  useStoreApi,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { isAppTool } from '../../lib/appTools';
import { sessionIsLive } from '../../lib/sessions';
import {
  composerDraftIsEmpty,
  EMPTY_COMPOSER_DRAFT,
  type ComposerDraft,
  type ComposerDraftKey,
  type ComposerDraftPatch,
} from '../composer-drafts/composerDrafts';
import { stagedLibraryArtifacts, stageLibraryArtifacts } from '../library/stagedLibraryArtifacts';
import { LeadSwitch } from '../projects/LeadSwitch';
import { readToStart, shownTranscripts } from '../projects/projectFeed';
import { SessionFeed, type FeedNote, type FeedPart } from '../projects/SessionFeed';
import { ChatReply } from './ChatReply';
import { changeTeammate, startConversation, useChoice, useTeammates } from './client';
import { NamedFace } from './NamedFace';
import { TeammateBubble } from './TeammateBubble';
import { runsOn, TeammateModelChip } from './TeammateModelChip';
import { useTeammateChats } from './useTeammateChats';

const NeedsYouList = lazy(() => import('../../components/NeedsYouList'));

// The app's reading frame, with room at its side for the teammate's face.
export const COLUMN = 'mx-auto w-full max-w-4xl px-12';

/**
 * The lasting conversation with a teammate. It is one ordinary chat, opened by
 * the first message, and goes on in a new one below a divider once the teammate
 * moves to another harness.
 */
export function Conversation({
  teammate,
  onSettings,
}: {
  teammate: Teammate;
  onSettings: () => void;
}) {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  const { own, jobs } = useTeammateChats(teammate.id);
  const chat = own.at(-1);
  const current = chat && continuesIn(teammate, chat) ? chat : undefined;
  const live = chat !== undefined && sessionIsLive(chat);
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
  const choice = useChoice(teammate, current !== undefined);
  const provider = useStoreSelector((state) => runsOn(state, teammate.ai, choice).provider);
  const { start, sent } = useStart(teammate, provider);
  const quiet = useStoreSelector(
    (state) =>
      !sent &&
      jobs.length === 0 &&
      isWhole(state, parts) &&
      own.every(({ appSessionId }) => !eventsOf(state, appSessionId)?.length),
  );

  // Only the chat its next message goes to has a composer, so what waits in
  // another one's comes along.
  const currentId = current?.appSessionId;
  useLayoutEffect(() => {
    const fresh: ComposerDraftKey = `teammate:${teammate.id}`;
    const to: ComposerDraftKey = currentId ? `chat:${currentId}` : fresh;
    const move = (from: ComposerDraftKey, isLeftHarness: boolean) => {
      const left = getState().composerDrafts[from];
      if (!left || composerDraftIsEmpty(left)) return;
      // A skill belongs to its harness.
      const activeSkills = isLeftHarness ? left.activeSkills.filter(isAppTool) : left.activeSkills;
      dispatch({ type: 'COMPOSER_EDIT', key: to, update: withDraft({ ...left, activeSkills }) });
      dispatch({ type: 'COMPOSER_EDIT', key: from, update: () => EMPTY_COMPOSER_DRAFT });
    };
    if (currentId) move(fresh, false);
    for (const { appSessionId } of own.toReversed()) {
      if (appSessionId === currentId) continue;
      move(`chat:${appSessionId}`, true);
      if (currentId)
        dispatch({ type: 'MOVE_QUEUE', fromAppSessionId: appSessionId, toAppSessionId: currentId });
    }
  }, [own, teammate.id, currentId, dispatch, getState]);

  return (
    <section
      aria-label={`Conversation with ${teammate.name}`}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {/* The chat runs up under its face and fades out before the window's edge. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-32 bg-gradient-to-b from-bg from-50% to-transparent"
      />
      <NamedFace teammate={teammate} mood={live ? 'working' : 'idle'} onClick={onSettings} />
      <SessionFeed
        parts={parts}
        live={live}
        cwd={chat?.cwd}
        className={`${COLUMN} min-w-0 pb-6 pt-32`}
        empty=""
        bubble={TeammateBubble}
        notes={cards}
        tail={
          <>
            {sent && (
              <div className="mx-auto flex w-full max-w-transcript flex-col gap-6 pt-2">
                <div className="prompt-enter">
                  <UserBubble event={sent} />
                </div>
                <WorkingIndicator />
              </div>
            )}
            <Suspense fallback={null}>
              {own.map(({ appSessionId }) => (
                <NeedsYouList key={appSessionId} parentAppSessionId={appSessionId} />
              ))}
            </Suspense>
          </>
        }
      />
      {quiet && (
        <div className="cue-enter pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-10 text-center">
          <h2 className="text-heading text-primary">What should {teammate.name} start with?</h2>
          <p className="max-w-sm text-balance text-prose text-muted">{teammate.about}</p>
        </div>
      )}
      <div className="shrink-0 pb-2">
        <PromptInput
          appSessionId={currentId ?? null}
          start={start}
          placeholder={`Message ${teammate.name}`}
          messaging
          modelControl={<TeammateModelChip teammate={teammate} chat={current} choice={choice} />}
        />
      </div>
    </section>
  );
}

/** What its message box needs to open the conversation, and the message that is doing so. */
function useStart(teammate: Teammate, provider: ProviderKind) {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  const clientRef = useTeammates(({ starts }) => starts[teammate.id]);
  const sent = useStoreSelector((state) =>
    clientRef ? state.pendingCompose[clientRef] : undefined,
  );
  const draftKey: ComposerDraftKey = `teammate:${teammate.id}`;
  const start: ChatStart = {
    draftKey,
    provider,
    autonomy: teammate.autonomy,
    onAutonomy: (autonomy) => {
      void changeTeammate({ ...teammate, autonomy });
    },
    starting: sent !== undefined,
    send: () => {
      const draft = getState().composerDrafts[draftKey];
      const libraryFiles = stagedLibraryArtifacts(draftKey);
      return (command) => {
        startConversation(teammate, command, (message) => {
          dispatch({ type: 'SESSION_CREATE_FAILED', clientRef: command.clientRef, message });
          stageLibraryArtifacts(draftKey, libraryFiles);
          if (draft) dispatch({ type: 'COMPOSER_EDIT', key: draftKey, update: withDraft(draft) });
        });
      };
    },
  };
  return { start, sent };
}

/** What was left unsent goes before the draft. */
const withDraft =
  (left: ComposerDraft) =>
  (draft: ComposerDraft): ComposerDraftPatch => ({
    text: [left.text, draft.text].filter(Boolean).join('\n'),
    pastedTexts: [...left.pastedTexts, ...draft.pastedTexts],
    attachedFiles: [...left.attachedFiles, ...draft.attachedFiles],
    images: [...left.images, ...draft.images],
    pastedFiles: [...left.pastedFiles, ...draft.pastedFiles],
    activeSkills: [...left.activeSkills, ...draft.activeSkills],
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
  const whole = isWhole(state, parts);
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

/** Every chat of the conversation is loaded back to its first message. */
function isWhole(state: AppState, parts: readonly FeedPart[]): boolean {
  const loaded: Partial<AppState['historyLoaded']> = state.historyLoaded;
  return parts.every(({ appSessionId, opened }) =>
    readToStart({
      loaded: loaded[appSessionId] ?? false,
      olderCursor: state.historyCursor[appSessionId],
      opened,
    }),
  );
}

const eventsOf = ({ transcripts }: AppState, id: string) =>
  Object.hasOwn(transcripts, id) ? transcripts[id] : undefined;
