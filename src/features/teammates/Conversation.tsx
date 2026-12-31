import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import {
  continuesIn,
  type ProviderKind,
  type SessionSummary,
  type Teammate,
  type TranscriptEvent,
} from '@droidex/protocol';
import PromptInput, { type ChatStart } from '../../components/PromptInput';
import { isToolsStatus } from '../../components/transcript/chatNoticeText';
import { Collapse } from '../../components/ui/Collapse';
import {
  useStoreApi,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { isAppTool } from '../../lib/appTools';
import { bridge } from '../../lib/bridge';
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
import { useAutomationSnapshot } from '../automations/client';
import { AutomationMessage, type Run } from './AutomationMessage';
import { changeTeammate, startConversation, useChoice, useTeammates } from './client';
import { helloOf } from './hello';
import { NamedFace } from './NamedFace';
import { Starters } from './Starters';
import { TeammateBubble } from './TeammateBubble';
import { runsOn, TeammateModelChip } from './TeammateModelChip';
import { failedStarts } from './teammateNews';
import { useRead } from './useRead';
import { useStanding } from './useStanding';
import { useTeammateChats } from './useTeammateChats';

const NeedsYouList = lazy(() => import('../../components/NeedsYouList'));

// The app's reading frame, with room at its side for the teammate's face.
export const COLUMN = 'mx-auto w-full max-w-4xl px-12';

const STOPPED = (
  <p className="flex h-4 select-none items-center pl-3.5 text-caption text-muted">Stopped</p>
);

/** A message nothing was heard of for this long is not on its way. */
const GIVES_UP_MS = 60_000;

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
  const { own, runs } = useTeammateChats(teammate.id);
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
  const choice = useChoice(teammate, current !== undefined);
  const provider = useStoreSelector((state) => runsOn(state, teammate.ai, choice).provider);
  const waits = useWaits(chat?.appSessionId, live);
  const { start, sent } = useStart(teammate, provider, waits);
  const working = live || start.starting;
  const { status } = useStanding(chat);
  const notes = useNotes(teammate, runs, parts, !working && status === 'stopped');

  // Only the chat its next message goes to has a composer, so what waits in
  // another one's comes along.
  const currentId = current?.appSessionId;
  const fresh: ComposerDraftKey = `teammate:${teammate.id}`;
  // Its box turns to that chat together with the draft, so what is being typed keeps its caret.
  const isDraftThere = useStoreSelector(({ composerDrafts }) =>
    composerDraftIsEmpty(composerDrafts[fresh] ?? EMPTY_COMPOSER_DRAFT),
  );
  useLayoutEffect(() => {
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
  }, [own, fresh, currentId, isDraftThere, dispatch, getState]);

  return (
    <section
      aria-label={`Conversation with ${teammate.name}`}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {/* The chat runs up under its face and fades out before the window's edge. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-32 bg-gradient-to-b from-bg from-75% to-transparent"
      />
      <NamedFace teammate={teammate} mood={working ? 'working' : 'idle'} onClick={onSettings} />
      <SessionFeed
        parts={parts}
        live={working}
        opening={sent}
        cwd={chat?.cwd}
        className={`${COLUMN} min-w-0 pb-6 pt-32`}
        empty=""
        bubble={TeammateBubble}
        notes={notes}
        hides={isToolsNote}
        tail={
          <Suspense fallback={null}>
            {own.map(({ appSessionId }) => (
              <NeedsYouList key={appSessionId} parentAppSessionId={appSessionId} />
            ))}
          </Suspense>
        }
      />
      <Collapse open={own.length === 0 && !sent && isDraftThere}>
        <div className="px-6">
          <Starters
            starters={teammate.starters ?? []}
            onPick={(text) => {
              dispatch({ type: 'SEED_COMPOSER', draftKey: fresh, text, send: true });
            }}
            className="mx-auto max-w-composer justify-end pb-2.5"
          />
        </div>
      </Collapse>
      <div className="shrink-0 pb-2">
        <PromptInput
          appSessionId={currentId && isDraftThere ? currentId : null}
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
function useStart(teammate: Teammate, provider: ProviderKind, waits: boolean) {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  const clientRef = useTeammates(({ starts }) => starts[teammate.id]);
  const pending = useStoreSelector((state) =>
    clientRef ? state.pendingCompose[clientRef] : undefined,
  );
  const sent = useMemo(
    (): TranscriptEvent | undefined =>
      pending && {
        id: 'sent',
        appSessionId: '',
        sourceSessionId: 'user',
        role: 'primary',
        ts: Date.now(),
        kind: 'text',
        author: 'user',
        text: pending.text,
        skills: pending.skills,
        files: pending.files,
      },
    [pending],
  );
  const draftKey: ComposerDraftKey = `teammate:${teammate.id}`;
  const start: ChatStart = {
    draftKey,
    teammate: teammate.name,
    provider,
    autonomy: teammate.autonomy,
    onAutonomy: (autonomy) => {
      void changeTeammate({ ...teammate, autonomy });
    },
    starting: waits || sent !== undefined,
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

/**
 * From a message to a chat until its turn runs, which is a moment later. Without it
 * the chat would settle in between, and its last lines would drop and come back.
 */
function useWaits(id: string | undefined, live: boolean): boolean {
  const [openedAt] = useState(Date.now);
  const [taken, setTaken] = useState<string>();
  const asked = useStoreSelector((state) => {
    const last = id ? eventsOf(state, id)?.at(-1) : undefined;
    return last?.kind === 'text' && last.author === 'user' && last.ts > openedAt
      ? last.id
      : undefined;
  });
  if (live && asked !== taken) setTaken(asked);
  const waits = asked !== undefined && asked !== taken;
  useEffect(() => {
    if (!waits) return;
    const settle = () => {
      setTaken(asked);
    };
    const timer = window.setTimeout(settle, GIVES_UP_MS);
    const stops = [
      bridge.subscribe((event) => {
        if (event.type === 'error' && event.appSessionId === id) settle();
      }),
      bridge.subscribeRuntimeReplaced(settle),
    ];
    return () => {
      window.clearTimeout(timer);
      stops.forEach((stop) => {
        stop();
      });
    };
  }, [waits, asked, id]);
  return waits;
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

/**
 * Its hello, where the conversation begins. Then what its automations came to, each where the
 * conversation was when it started. Of one that ran again with nothing said in between only the
 * newest answer shows. Before them, that you stopped its last turn.
 */
function useNotes(
  teammate: Teammate,
  chats: readonly SessionSummary[],
  parts: readonly FeedPart[],
  stopped: boolean,
): FeedNote[] {
  const { runs } = useAutomationSnapshot();
  useRead(chats.map(({ appSessionId }) => appSessionId));
  const said = useStoreSelector((state) => promptsOf(state, parts), sameEvents);
  const from = useStoreSelector((state) => readFrom(state, parts));
  const teammateId = teammate.id;
  const hello = from === 0 ? helloOf(teammate) : undefined;
  return useMemo(() => {
    const started: Run[] = [
      ...chats.map((chat) => ({
        title: chat.title,
        at: chat.createdAt,
        chat,
        error: runs.find(({ appSessionId }) => appSessionId === chat.appSessionId)?.error,
      })),
      ...failedStarts(runs, teammateId).map(({ automation, requestedAt, error }) => ({
        title: automation.title,
        at: requestedAt,
        error,
      })),
    ];
    const messages = new Map<
      string,
      { after: string | undefined; run: Run; before: SessionSummary | undefined }
    >();
    for (const run of started.sort((one, other) => one.at - other.at)) {
      if (run.at < from) continue;
      const after = said.findLast(({ ts }) => ts <= run.at)?.id;
      const key = `${after ?? ''} ${run.title}`;
      const before = messages.get(key)?.run.chat;
      messages.delete(key);
      messages.set(key, { after, run, before });
    }
    const last = said.at(-1)?.id;
    return [
      ...(hello ? [{ key: 'hello', after: undefined, node: <Hello text={hello} /> }] : []),
      ...(stopped && last ? [{ key: 'stopped', after: last, node: STOPPED }] : []),
      ...[...messages].map(([key, { after, run, before }]) => ({
        key,
        after,
        node: <AutomationMessage run={run} before={before} />,
      })),
    ];
  }, [teammateId, chats, runs, said, from, stopped, hello]);
}

function Hello({ text }: { text: string }) {
  return (
    <div className="mx-auto w-full max-w-transcript">
      <div className="max-w-bubble">
        <TeammateBubble from="bot">{text}</TeammateBubble>
      </div>
    </div>
  );
}

/** What the user said in the chats the feed shows, oldest first. */
function promptsOf(state: AppState, parts: readonly FeedPart[]): TranscriptEvent[] {
  return Object.values(shownTranscripts(state, parts)).flatMap(
    (events) => events?.filter(({ kind, author }) => kind === 'text' && author === 'user') ?? [],
  );
}

function sameEvents(left: readonly TranscriptEvent[], right: readonly TranscriptEvent[]) {
  return left.length === right.length && left.every((event, index) => event === right[index]);
}

/** Since when the feed shows all there was: its first message once that is loaded, or nothing yet. */
function readFrom(state: AppState, parts: readonly FeedPart[]): number {
  if (isWhole(state, parts)) return 0;
  const events = Object.values(shownTranscripts(state, parts)).find((shown) => shown?.length);
  return events?.[0].ts ?? Infinity;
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

/** Which of the user's tools did not start says nothing about what they talk of here. */
const isToolsNote = ({ kind, text = '' }: TranscriptEvent) =>
  kind === 'status' && isToolsStatus(text);

const eventsOf = ({ transcripts }: AppState, id: string) =>
  Object.hasOwn(transcripts, id) ? transcripts[id] : undefined;
