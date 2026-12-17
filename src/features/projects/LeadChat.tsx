import { Fragment, useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import { Project } from '@droidex/icons';
import type {
  ArtifactRecord,
  ProjectLead,
  ProjectView,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { sessionIsLive } from '../../lib/sessions';
import { CompactComposer } from '../../components/composer/CompactComposer';
import { ModelIcon } from '../../components/ModelIcon';
import PromptInput from '../../components/PromptInput';
import { Chip } from '../../components/ui/Chip';
import { EmptyState } from '../../components/ui/EmptyState';
import { BAND } from '../../components/ui/Menu';
import { Popover } from '../../components/ui/Popover';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerDefaultModel,
  providerModelCatalog,
} from '../providers/providerIdentity';
import { sessionModelDisplay } from '../providers/sessionModelDisplay';
import { messageProject, setProjectLead, type ProjectLeadChoice } from './projectCommands';
import { answeredWords, answerRecorded, recordedAnswer } from './givenAnswers';
import { AnsweredCard, InlinePrompts, type GivenAnswer } from './InlinePrompts';
import { LeadPicker } from './LeadPicker';
import { shownTranscripts } from './projectFeed';
import { outputsByReply } from './projectOutputs';
import { ProjectUpdateOutputs } from './projectUpdateOutputs';
import { ProjectUserWords } from './projectUserWords';
import { SessionFeed, type FeedNote, type FeedPart } from './SessionFeed';
import { shortModel, useModelName } from './TaskBadges';

const COLUMN = 'mx-auto w-full max-w-4xl px-10';

/* The Project's main pane: one conversation across every lead the Project has
   had, everything that waits on the user, answered in place, and the
   composer. The user writes in the lead's chat as in any other; before the
   lead has a chat, a message wakes it. */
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
  const leads = useMemo(
    () => [...(project.earlierLeads ?? []), project.lead],
    [project.earlierLeads, project.lead],
  );
  const parts = useMemo(
    () =>
      leads.flatMap((entry, index): FeedPart[] =>
        entry.appSessionId
          ? [
              {
                appSessionId: entry.appSessionId,
                takesOver: index > 0,
                divider: index > 0 && <LeadSwitch lead={entry} previous={leads[index - 1]} />,
              },
            ]
          : [],
      ),
    [leads],
  );
  const previous = project.earlierLeads?.at(-1);
  const leadIds = parts.map((part) => part.appSessionId).join(' ');
  // Only what the feed shows, so an earlier lead's hidden update claims no output.
  const transcripts = useStoreSelector(
    (state) => shownTranscripts(state, leadIds.split(' ')),
    shallowEqual,
  );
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
              <div className="mx-auto mb-6 min-w-0 max-w-transcript">
                <AnsweredCard prompt={answer.prompt} answer={answer.answer} />
              </div>
            ),
          }),
        ),
    [given, events],
  );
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
            <SessionFeed
              parts={parts}
              live={live}
              cwd={lead?.cwd ?? project.cwd}
              className={`${COLUMN} min-w-0 py-6`}
              empty="The lead hasn't said anything yet."
              notes={notes}
              noteOf={answeredNote}
              tail={
                <>
                  {!leadId && previous && !archived && (
                    <LeadSwitch lead={project.lead} previous={previous} pending />
                  )}
                  {prompts}
                </>
              }
            />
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
                  ? 'Unarchive it in settings to wake the lead again.'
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
        // The composer pads its own 12px, so the column keeps the rest of the feed's inset.
        <div className="mx-auto w-full max-w-4xl shrink-0 px-7 pb-2">
          <PromptInput
            appSessionId={lead.appSessionId}
            compact
            placeholder="Message the lead"
            modelControl={<LeadModelChip project={project} session={lead} />}
          />
        </div>
      ) : (
        <div className={`${COLUMN} shrink-0 pb-5`}>
          <WakeComposer project={project} />
        </div>
      )}
    </section>
  );
}

// Every other answer is kept in the lead's chat as a row of its own.
function answeredNote(event: TranscriptEvent) {
  const answer = recordedAnswer(event);
  return (
    answer && (
      <div className="mx-auto mb-6 min-w-0 max-w-transcript">
        <AnsweredCard prompt={answer.prompt} answer={answer.answer} />
      </div>
    )
  );
}

// A question or failure the user answered reaches the lead in a wake, which
// the chat shows as the answered prompt rather than as the user's bubble.
function answerCard(words: string) {
  const answer = answeredWords(words);
  return answer && <AnsweredCard prompt={answer.prompt} answer={answer.answer} />;
}

/* Where the conversation moves on to another lead's chat, like the day
   divider: centred, quiet, with the new harness's mark. */
function LeadSwitch({
  lead,
  previous,
  pending = false,
}: {
  lead: ProjectLead;
  previous: ProjectLead | undefined;
  /** The new lead takes over on its next turn. */
  pending?: boolean;
}) {
  const label = useLeadLabel(lead);
  const same = previous?.provider === lead.provider && previous.modelId === lead.modelId;
  let text = same ? `Restarted ${label}` : `Switched to ${label}`;
  if (pending) text = `${label} takes over on its next turn`;
  return (
    <div
      role="separator"
      aria-label={text}
      data-testid="project-lead-switch"
      className="mx-auto flex min-w-0 max-w-transcript select-none items-center justify-center gap-1.5 py-3 text-caption text-muted"
    >
      <ModelIcon provider={PROVIDER_MARKS[lead.provider]} size={12} />
      <span className="truncate">{text}</span>
    </div>
  );
}

function useLeadLabel(lead: ProjectLead): string {
  const model = useModelName(lead.provider, lead.modelId);
  const harness = PROVIDER_LABELS[lead.provider];
  return model ? `${harness} · ${shortModel(model)}` : harness;
}

/* The composer's harness and model chip, for the lead: picking another makes
   it the Project's lead, which takes over from a new chat. */
function LeadModelChip({
  project,
  session,
}: {
  project: ProjectView;
  /** The lead's chat, once it has one. */
  session?: SessionSummary;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<ProjectLeadChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { lead } = project;
  const model = useLeadModel(lead, session);
  const current = lead.modelId
    ? { provider: lead.provider, modelId: lead.modelId }
    : { provider: lead.provider };

  const choose = async (next: ProjectLeadChoice) => {
    setChoice(next);
    setError(null);
    try {
      await setProjectLead(project.id, next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setChoice(null);
    }
  };

  return (
    <>
      <Chip
        ref={anchor}
        aria-haspopup="dialog"
        aria-expanded={open}
        icon={<ModelIcon provider={PROVIDER_MARKS[lead.provider]} size={14} />}
        className="max-w-52"
        title={`Lead: ${PROVIDER_LABELS[lead.provider]}${model ? ` · ${model}` : ''}`}
        onClick={() => {
          setOpen((shown) => !shown);
        }}
      >
        <span className="truncate text-primary">
          {model ? shortModel(model) : PROVIDER_LABELS[lead.provider]}
        </span>
      </Chip>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label="Lead"
        placement="top-end"
        width={300}
      >
        <div className="p-3" aria-busy={choice !== null}>
          <LeadPicker value={choice ?? current} onChange={(next) => void choose(next)} />
        </div>
        <div className={`${BAND} flex flex-col gap-1 px-3 py-2 text-caption`}>
          <p className="text-muted">
            The new lead picks up from the plan on its next turn. Your chat stays.
          </p>
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
        </div>
      </Popover>
    </>
  );
}

/* The lead's model by name: its own pick, else what its chat runs on, else
   its harness's default. The chip only falls back to the harness's name when
   none of these is known yet. */
function useLeadModel(lead: ProjectLead, session: SessionSummary | undefined): string | undefined {
  const catalogs = useStoreSelector(
    (state) => ({ models: state.models, providerStatuses: state.providerStatuses }),
    shallowEqual,
  );
  const picked = useModelName(lead.provider, lead.modelId);
  if (picked) return picked;
  // A chat left on its harness's default names that model too.
  if (session?.provider === lead.provider) {
    const { modelInfo } = sessionModelDisplay(session, catalogs);
    if (modelInfo) return modelInfo.displayName;
    if (session.modelId) return session.modelId;
  }
  const catalog = providerModelCatalog(lead.provider, catalogs.models, catalogs.providerStatuses);
  return providerDefaultModel(lead.provider, catalog, catalogs.providerStatuses)?.displayName;
}

/* Before the lead has a chat, the user's message goes to its inbox and wakes it. */
function WakeComposer({ project }: { project: ProjectView }) {
  const [text, setText] = useState('');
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
