import { PROVIDER_KINDS, type ProjectView } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { findTask } from './projectNames';
import {
  CHECKED,
  READ,
  cutTitle,
  phrase,
  prWatchLabel,
  pullNumber,
  toolResult,
  type ProjectToolLabel,
  type ToolCallLabel,
  type ToolCallOutcome,
  type Verbs,
} from '../../lib/tools';

// The Project's own files go by what they hold, never by their file names.
const TEAM_FILES = new Map([
  ['team', 'the team notes'],
  ['plan', 'the plan'],
  ['brief', 'the brief'],
  ['handoff', 'the handoff'],
  ['notes', 'the notes'],
]);

const GATE_KINDS = new Map([
  ['merge-to-main', 'a merge to main'],
  ['deploy', 'a deploy'],
  ['delete', 'a deletion'],
  ['spend', 'spending'],
  ['send-outside', 'sending outside'],
  ['change-goal', 'a goal change'],
]);

const STARTED: Verbs = ['Started', 'Starting', 'start'];
const ASKED: Verbs = ['Asked', 'Asking', 'ask'];
const UPDATED: Verbs = ['Updated', 'Updating', 'update'];
const POSTED: Verbs = ['Posted', 'Posting', 'post'];
const TOLD_VERBS: Verbs = ['Told', 'Telling', 'tell'];

/* A Project tool's row says what it did, past tense and quiet; the task it
   acted on is the object, by its name. A finished call's result names what the
   request could not know, such as a queued start or a pull request's number. */
export function projectToolLabel(project: ProjectView | undefined): ProjectToolLabel {
  // A task the Project no longer has, or one named in an older chat, reads as "a task".
  const named = (id: unknown): string =>
    (typeof id === 'string' && project ? findTask(project, id)?.title : undefined) ?? 'a task';
  return (tool, args, outcome) => labelTool(tool, args, outcome, named);
}

function labelTool(
  tool: string,
  args: Record<string, unknown>,
  { output, failed }: ToolCallOutcome,
  named: (id: unknown) => string,
): ToolCallLabel {
  const task = named(args.task);
  const owned = (thing: string) => `the ${thing} for ${task}`;
  const result = toolResult(output);
  switch (tool) {
    case 'library_search':
      return phrase(
        failed,
        ['Searched', 'Searching', 'search'],
        'the Library for',
        `"${cutTitle(args.query)}"`,
      );
    case 'library_add':
      return phrase(
        failed,
        ['Saved', 'Saving', 'save'],
        '',
        `"${typeof args.title === 'string' ? args.title.trim() : ''}" to the Library`,
      );
    case 'start_agent': {
      const started = phrase(failed, STARTED, '', task);
      return result.state === 'queued' && !failed ? { ...started, verb: 'Queued' } : started;
    }
    case 'route':
      return phrase(failed, ['Ranked', 'Ranking', 'rank'], 'harnesses for', task);
    case 'check_limits':
      return phrase(failed, CHECKED, 'usage limits');
    case 'message_agent':
      return args.sender === 'user'
        ? phrase(failed, ['Forwarded', 'Forwarding', 'forward'], 'your message to', task)
        : phrase(failed, ['Messaged', 'Messaging', 'message'], '', task);
    case 'answer_agent': {
      const asked = args.decision === undefined ? 'question' : 'permission request';
      return phrase(failed, ['Answered', 'Answering', 'answer'], '', owned(asked));
    }
    case 'interrupt_agent':
      return args.mode === 'end'
        ? phrase(failed, ['Ended', 'Ending', 'end'], '', task)
        : phrase(failed, ['Interrupted', 'Interrupting', 'interrupt'], '', task);
    case 'list_agents':
      return phrase(failed, CHECKED, 'on the workers');
    case 'read_handoff':
      return phrase(failed, READ, '', owned('handoff'));
    case 'resolve_task': {
      const resolved = phrase(failed, ['Marked', 'Marking', 'mark'], '', task);
      return { ...resolved, object: `${task} done` };
    }
    case 'update_plan':
      return phrase(failed, UPDATED, 'the plan');
    case 'remember':
      return phrase(failed, UPDATED, 'project memory');
    case 'pr_status': {
      const pr = typeof result.number === 'number' ? `PR #${String(result.number)}` : owned('PR');
      return phrase(failed, CHECKED, '', pr);
    }
    case 'set_wake':
      if (args.kind === 'pull-request')
        return phrase(
          failed,
          ['Watching', 'Watching', 'watch'],
          '',
          `${watchedPullRequest(args, result, task)} for checks and reviews`,
        );
      return phrase(failed, ['Set', 'Setting', 'set'], 'a wake', wakeObject(args, result));
    case 'ask_user':
      return args.task
        ? phrase(failed, ASKED, 'you about', task)
        : phrase(failed, ASKED, 'you a question');
    case 'close_question':
      return phrase(failed, ['Closed', 'Closing', 'close'], 'a question you answered');
    case 'notify_user':
      if (args.kind === 'blocker')
        return phrase(failed, ['Flagged', 'Flagging', 'flag'], 'a blocker on', task);
      return phrase(failed, POSTED, args.kind === 'summary' ? 'the summary' : 'a result');
    case 'rescue':
      return phrase(failed, STARTED, 'a rescue for', task);
    case 'move_task':
      return phrase(failed, ['Offered', 'Offering', 'offer'], 'to move', task);
    case 'read_transcript': {
      const of =
        result.task === undefined ? 'the transcript' : `the transcript of ${named(result.task)}`;
      return phrase(failed, READ, '', of);
    }
    case 'report':
      return result.rescued === true
        ? phrase(failed, ['Wrote', 'Writing', 'write'], 'a fresh handoff for', named(result.task))
        : reportLabel(args, failed);
    case 'ask':
      return phrase(failed, ASKED, 'the lead a question');
    case 'read_team':
      return phrase(
        failed,
        READ,
        '',
        (typeof args.file === 'string' ? TEAM_FILES.get(args.file) : undefined) ?? 'the team files',
      );
    case 'request_gate':
      return phrase(
        failed,
        ASKED,
        'you to approve',
        (typeof args.kind === 'string' ? GATE_KINDS.get(args.kind) : undefined) ?? 'a step',
      );
    case 'pr_watch_set':
    case 'pr_watch_status':
      return prWatchLabel(tool, args, result, failed);
    default:
      return phrase(failed, ['Added', 'Adding', 'add'], 'a note:', cutTitle(args.title));
  }
}
function watchedPullRequest(
  args: Record<string, unknown>,
  result: Record<string, unknown>,
  task: string,
): string {
  const pr = pullNumber(result.url);
  if (pr) return `PR #${pr}`;
  return args.task ? `the PR for ${task}` : 'a PR';
}

function wakeObject(args: Record<string, unknown>, result: Record<string, unknown>): string {
  if (args.kind === 'limit-reset') {
    const harness = PROVIDER_KINDS.find((kind) => kind === args.harness);
    return harness ? `at ${PROVIDER_LABELS[harness]}'s reset` : 'at a reset';
  }
  if (typeof result.at === 'string') {
    const at = new Date(result.at);
    if (!Number.isNaN(at.getTime()))
      return `for ${at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  }
  if (typeof args.in_minutes === 'number') return `in ${String(args.in_minutes)} minutes`;
  return typeof args.at === 'string' ? `for ${args.at}` : '';
}

// What a worker's report tells the lead, by its status (formats.ts HANDOFF_STATUSES).
const TOLD = new Map<string, [Verbs, string]>([
  ['done', [TOLD_VERBS, 'the lead it is finished']],
  ['blocked', [TOLD_VERBS, 'the lead it is blocked']],
  ['needs input', [ASKED, 'the lead for a decision']],
  ['stopped', [TOLD_VERBS, 'the lead it stopped']],
  ['working', [['Sent', 'Sending', 'send'], 'the lead an update']],
]);

/* A worker's report in its own chat says what it told the lead; one that only
   rewrites the handoff, with no message and no final status, says that. */
function reportLabel(args: Record<string, unknown>, failed: boolean | undefined): ToolCallLabel {
  const status = typeof args.status === 'string' ? args.status : '';
  const told = TOLD.get(status);
  // Done and stopped report to the lead even without a message.
  if (typeof args.message !== 'string' && status !== 'done' && status !== 'stopped')
    return phrase(failed, UPDATED, 'the handoff');
  return told ? phrase(failed, told[0], told[1]) : phrase(failed, TOLD_VERBS, 'the lead');
}
