import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { Project } from '@droidex/icons';
import type {
  ArtifactRecord,
  ProjectLead,
  ProjectView,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import {
  shallowEqual,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { sessionIsLive } from '../../lib/sessions';
import { CompactComposer } from '../../components/composer/CompactComposer';
import { ModelIcon, shortModelName } from '../../components/ModelIcon';
import PromptInput from '../../components/PromptInput';
import { EmptyState } from '../../components/ui/EmptyState';
import { Menu } from '../../components/ui/Menu';
import { ChatDraftContext, useEditChatDraft } from '../composer-drafts/chatDraft';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { messageProject, setProjectLead, type ProjectLeadChoice } from './projectCommands';
import { answeredWords, answerRecorded, recordedAnswer } from './givenAnswers';
import { AnsweredPrompt, InlinePrompts, type GivenAnswer } from './InlinePrompts';
import { LeadPicker, useLeadModel } from './LeadPicker';
import { shownTranscripts } from './projectFeed';
import { outputsByReply } from './projectOutputs';
import { ProjectUpdateOutputs } from './projectUpdateOutputs';
import { ProjectUserWords } from './projectUserWords';
import { SessionFeed, type FeedNote, type FeedPart } from './SessionFeed';
import { leadConversation, LeadThread, type LeadThreadValue } from './leadConversation';

// The app's reading frame: the conversation keeps its own column inside it, as in any chat.
const COLUMN = 'mx-auto w-full max-w-4xl px-10';
// An answer kept in the chat is part of its flow: a row's step of space, not a turn's.
const NOTE = 'mx-auto mb-4 min-w-0 max-w-transcript';

/* The Project's main pane: one conversation across every lead the Project has
   had, each new lead's chat below a divider, everything that waits on the
   user, answered in place, and the composer. The user writes in the lead's
   chat as in any other; before the lead has a chat, a message wakes it. */
export function LeadChat({
  project,
  artifacts,
  waitingRef,
  onOpenWorker,
  onOpenArtifact,
}: {
  project: ProjectView;
  /** What the Project saved to the Library, shown under the replies that announce it. */
  artifacts: readonly ArtifactRecord[];
  /** Where what waits on the user is asked. */
  waitingRef: RefObject<HTMLElement | null>;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const leadId = project.lead.appSessionId;
  const lead = useStoreSelector((state): SessionSummary | undefined => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return leadId ? sessions[leadId] : undefined;
  });
  const archived = project.archivedAt !== undefined;
  // Words typed before the lead's chat opens move into its composer once it has.
  const [wakeDraft, setWakeDraft] = useState('');
  const dispatch = useStoreDispatch();
  const leadChat = lead?.appSessionId;
  const editDraft = useEditChatDraft(leadChat ?? null);
  useEffect(() => {
    if (!leadChat || !wakeDraft) return;
    dispatch({ type: 'SEED_COMPOSER', appSessionId: leadChat, text: wakeDraft, focus: true });
    setWakeDraft('');
  }, [leadChat, wakeDraft, dispatch]);
  // So do messages queued for a lead it replaced: only the composer on screen sends its queue.
  // Each goes ahead of what waits already, so the latest lead's move first.
  const { earlierLeads } = project;
  useEffect(() => {
    if (!leadChat) return;
    for (const { appSessionId } of earlierLeads?.toReversed() ?? [])
      dispatch({ type: 'MOVE_QUEUE', fromAppSessionId: appSessionId, toAppSessionId: leadChat });
  }, [leadChat, earlierLeads, dispatch]);
  const leads = useMemo(
    () => [...(earlierLeads ?? []), project.lead],
    [earlierLeads, project.lead],
  );
  // The lead chats there were when the Project was shown; any later one opened in view.
  const [shownLeads] = useState(() => new Set(leads.map((entry) => entry.appSessionId)));
  const parts = useMemo(
    () =>
      leads.flatMap((entry, index): FeedPart[] =>
        entry.appSessionId
          ? [
              {
                appSessionId: entry.appSessionId,
                opened: !shownLeads.has(entry.appSessionId),
                divider: index > 0 && <LeadSwitch lead={entry} previous={leads[index - 1]} />,
              },
            ]
          : [],
      ),
    [leads, shownLeads],
  );
  // Only what the feed shows, so an earlier lead's hidden update claims no output.
  const transcripts = useStoreSelector((state) => shownTranscripts(state, parts), shallowEqual);
  const live = lead !== undefined && sessionIsLive(lead);
  const outputs = useMemo(
    () => ({
      byReply: outputsByReply(Object.values(transcripts), project, artifacts, live),
      open: onOpenArtifact,
    }),
    [transcripts, project, artifacts, live, onOpenArtifact],
  );
  // The user's own words to the lead, each shown answered where it was given,
  // until the wake that passes it on shows it from the lead's chat.
  const [given, setGiven] = useState<(GivenAnswer & { after: string | undefined })[]>([]);
  const events = useMemo(
    () => parts.flatMap((part) => transcripts[part.appSessionId] ?? []),
    [parts, transcripts],
  );
  const latest = events.findLast((event) => !recordedAnswer(event))?.id;
  const conversation = useMemo(() => leadConversation(events), [events]);
  const thread = useMemo<LeadThreadValue>(
    () => ({
      conversation,
      live,
      openWorker: onOpenWorker,
      showWaiting: () => {
        waitingRef.current?.focus({ preventScroll: true });
        waitingRef.current?.scrollIntoView({ block: 'start' });
      },
    }),
    [conversation, live, onOpenWorker, waitingRef],
  );
  const answered = useCallback(
    (answer: GivenAnswer) => {
      setGiven((list) => [...list, { ...answer, after: latest }]);
    },
    [latest],
  );
  const notes = useMemo(
    () =>
      given
        .filter(
          ({ after, recordedAs }) =>
            !answerRecorded(
              events.slice(events.findIndex(({ id }) => id === after) + 1),
              recordedAs,
            ),
        )
        .map(
          (answer): FeedNote => ({
            key: answer.key,
            after: answer.after,
            node: (
              <div className={NOTE}>
                <AnsweredPrompt prompt={answer.prompt} answer={answer.answer} />
              </div>
            ),
          }),
        ),
    [given, events],
  );
  // Every other answer is kept in the lead's chat as a row of its own.
  const answeredNote = useCallback((event: TranscriptEvent) => {
    const answer = recordedAnswer(event);
    return (
      answer && (
        <div className={NOTE}>
          <AnsweredPrompt prompt={answer.prompt} answer={answer.answer} />
        </div>
      )
    );
  }, []);
  // A question or failure the user answered reaches the lead in a wake, which
  // the chat shows as the answered prompt rather than as the user's bubble.
  const answerCard = useCallback((words: string) => {
    const answer = answeredWords(words);
    return answer && <AnsweredPrompt prompt={answer.prompt} answer={answer.answer} />;
  }, []);
  const prompts = (
    <InlinePrompts
      ref={waitingRef}
      project={project}
      onOpenWorker={onOpenWorker}
      onAnswered={answered}
    />
  );

  return (
    <section aria-label="Project chat" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {parts.length > 0 ? (
        <ProjectUpdateOutputs.Provider value={outputs}>
          <ProjectUserWords.Provider value={answerCard}>
            <LeadThread.Provider value={thread}>
              <ChatDraftContext.Provider value={leadChat && !archived ? editDraft : null}>
                <SessionFeed
                  parts={parts}
                  live={live}
                  cwd={lead?.cwd ?? project.cwd}
                  className={`${COLUMN} min-w-0 py-6`}
                  empty="The lead hasn't said anything yet."
                  notes={notes}
                  noteOf={answeredNote}
                  leaves={conversation.answersShown}
                  tail={
                    <>
                      {newLeadSilent(project, shownLeads, transcripts) && (
                        <LeadSwitch lead={project.lead} previous={earlierLeads?.at(-1)} />
                      )}
                      {prompts}
                    </>
                  }
                />
              </ChatDraftContext.Provider>
            </LeadThread.Provider>
          </ProjectUserWords.Provider>
        </ProjectUpdateOutputs.Provider>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className={`${COLUMN} flex flex-1 flex-col justify-center gap-2 py-6`}>
            <EmptyState
              icon={Project}
              title={archived ? 'This project is archived' : 'The lead is getting ready'}
              description={
                archived
                  ? 'Unarchive it from its menu to wake the lead again.'
                  : 'It reads the goal and writes a plan first. Anything you send reaches it then.'
              }
            />
            {notes.map((note) => (
              <Fragment key={note.key}>{note.node}</Fragment>
            ))}
            {prompts}
          </div>
        </div>
      )}
      {archived ? (
        parts.length > 0 && (
          <p className={`${COLUMN} shrink-0 pb-5 text-center text-caption text-muted`}>
            Unarchive the project to message the lead.
          </p>
        )
      ) : lead ? (
        // The ordinary chat's composer, which lines its text up with the conversation's.
        <div className="shrink-0 pb-2">
          <PromptInput
            appSessionId={lead.appSessionId}
            placeholder="Message the lead"
            modelControl={<LeadModelChip project={project} leadBusy={lead.streaming} />}
          />
        </div>
      ) : (
        <div className={`${COLUMN} shrink-0 pb-5`}>
          <WakeComposer project={project} text={wakeDraft} onText={setWakeDraft} />
        </div>
      )}
    </section>
  );
}

// A lead that took over and has not spoken yet, before its chat or in one
// that opened in view: its divider waits below the conversation.
function newLeadSilent(
  project: ProjectView,
  shownLeads: ReadonlySet<string | undefined>,
  transcripts: Record<string, readonly TranscriptEvent[] | undefined>,
): boolean {
  const chat = project.lead.appSessionId;
  const silent =
    chat === undefined ||
    (!shownLeads.has(chat) && !transcripts[chat]?.some((event) => event.kind === 'text'));
  return Boolean(project.earlierLeads?.length) && project.archivedAt === undefined && silent;
}

/* Where the conversation moves on to another lead's chat, like the day
   divider: centred, quiet, with the new harness's mark. */
function LeadSwitch({ lead, previous }: { lead: ProjectLead; previous: ProjectLead | undefined }) {
  const label = useLeadLabel(lead);
  const same = previous?.provider === lead.provider && previous.modelId === lead.modelId;
  const text = same ? `Restarted ${label}` : `Switched to ${label}`;
  return (
    <div
      role="separator"
      aria-label={text}
      data-testid="project-lead-switch"
      className="mx-auto flex min-w-0 max-w-transcript select-none items-center justify-center gap-2 py-3 text-caption text-muted"
    >
      <ModelIcon provider={PROVIDER_MARKS[lead.provider]} size={12} />
      <span className="truncate">{text}</span>
    </div>
  );
}

function useLeadLabel(lead: ProjectLead): string {
  const model = useLeadModel(lead);
  const harness = PROVIDER_LABELS[lead.provider];
  return model ? `${harness} · ${shortModelName(model.displayName)}` : harness;
}

/* The composer's harness and model chip, for the lead: another model carries
   on in this chat, and another harness takes over below it at once. */
function LeadModelChip({
  project,
  leadBusy = false,
}: {
  project: ProjectView;
  /** The lead's chat is running a turn. */
  leadBusy?: boolean;
}) {
  const [choice, setChoice] = useState<ProjectLeadChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestChoice = useRef<ProjectLeadChoice | null>(null);
  // A model on the same harness may wait for the lead's turn to end.
  const waiting = choice?.provider === project.lead.provider && leadBusy;

  const choose = async (next: ProjectLeadChoice) => {
    latestChoice.current = next;
    setChoice(next);
    setError(null);
    let problem: string | null = null;
    try {
      await setProjectLead(project.id, next);
    } catch (failure) {
      problem = failure instanceof Error ? failure.message : String(failure);
    }
    // A later pick shows its own outcome.
    if (latestChoice.current !== next) return;
    setError(problem);
    setChoice(null);
  };

  return (
    <LeadPicker
      lead={choice ?? project.lead}
      onChange={(next) => void choose(next)}
      placement="top-end"
      note={
        <>
          {project.lead.appSessionId && (
            <Menu.Note>
              Another model carries on in this chat. Another harness takes over below it at once,
              from the Project&apos;s notes and plan.
            </Menu.Note>
          )}
          {waiting && <Menu.Note role="status">Applies after this turn.</Menu.Note>}
          {error && <Menu.Note role="alert">{error}</Menu.Note>}
        </>
      }
    />
  );
}

/* Before the lead has a chat, the user's message goes to its inbox and wakes it. */
function WakeComposer({
  project,
  text,
  onText: setText,
}: {
  project: ProjectView;
  text: string;
  onText: Dispatch<SetStateAction<string>>;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    const sent = text;
    const message = sent.trim();
    if (!message || sending) return;
    setSending(true);
    setError(null);
    try {
      await messageProject(project.id, message);
      // Words typed while the message was on its way have not been sent.
      setText((current) => (current === sent ? '' : current));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <CompactComposer
        value={text}
        onChange={setText}
        onSend={() => void send()}
        canSend={!sending && text.trim() !== ''}
        placeholder="Message the lead"
        label="Message the lead"
        sendLabel="Send to the lead"
        leading={<LeadModelChip project={project} />}
        maxHeight={240}
      />
      {error && (
        <p role="alert" className="px-3.5 pt-1.5 text-caption text-danger">
          {error}
        </p>
      )}
    </>
  );
}
