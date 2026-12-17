import type { ProjectView } from '@droidex/protocol';
import {
  findWorker,
  leadAgent,
  splitSubject,
  workerAgent,
  type ProjectAgent,
} from './projectNames';
import type { WaitingEntry } from './waitingEntries';

/** Who a prompt is from and what it wants, in words that finish "(avatar) name …". */
export interface PromptFrom {
  agent: ProjectAgent;
  /** The worker the avatar and name open; none for the lead. */
  workerId?: string;
  phrase: string;
}

export function promptFrom(project: ProjectView, entry: WaitingEntry): PromptFrom {
  const workerId =
    entry.kind === 'permission'
      ? entry.workerId
      : (entry.item.workerId ?? entry.permission?.workerId);
  const worker = workerId ? findWorker(project, workerId)?.worker : undefined;
  const phrase = promptPhrase(entry);
  if (!worker) return { agent: leadAgent(project), phrase };
  return { agent: workerAgent(worker), workerId: worker.id, phrase };
}

function promptPhrase(entry: WaitingEntry): string {
  if (entry.kind === 'permission') return 'needs a permission';
  switch (entry.item.kind) {
    case 'gate':
      return 'wants your approval';
    case 'question':
      return 'asked you a question';
    case 'failure':
      return 'needs a decision';
    case 'wake-cap':
      return 'paused and waits for you';
  }
}

/** A gate's text as the card shows it: what it wants, the command apart, and why. */
export interface GateWords {
  sentence: string;
  command?: string;
  why?: string;
}

// The sidecar writes a gate as "<who> wants to <action>: <what>", then
// "Command: …" and "Why: …" lines (ProjectService.requestGate); the two must stay in step.
const WANTS = /^wants to (.+?): ([\s\S]+)$/;
const WHY = 'Why: ';
const COMMAND = 'Command: ';

/**
 * "T3/W4 wants to deploy: the auth flag to production" reads "Deploy the auth flag to
 * production"; an action of several words keeps its colon: "Merge to main: PR #14".
 */
export function gateWords(text: string): GateWords {
  const lines = text.split('\n');
  const whyLine = lines.find((line) => line.startsWith(WHY));
  const commandLine = lines.find((line) => line.startsWith(COMMAND));
  const said = lines.filter((line) => line !== whyLine && line !== commandLine).join('\n');
  const split = splitSubject(said);
  const wants = split && WANTS.exec(split.rest);
  // Words that do not open with the agent are shown as written.
  let sentence = split ? capitalise(split.rest) : said;
  if (wants)
    sentence = capitalise(
      wants[1].includes(' ') ? `${wants[1]}: ${wants[2]}` : `${wants[1]} ${wants[2]}`,
    );
  return {
    sentence,
    ...(commandLine && { command: commandLine.slice(COMMAND.length) }),
    ...(whyLine && { why: capitalise(whyLine.slice(WHY.length)) }),
  };
}

/** What the answered line says the user did. */
export function answeredWord(answer: string): string {
  if (answer === 'Approve' || answer === 'Allow once') return 'Approved';
  if (answer === 'Deny') return 'Denied';
  return answer;
}

/**
 * Who asked a prompt the lead's chat keeps answered: the worker its words open
 * with; none for a worker's own request, which names no worker; else the lead,
 * whose questions and pauses they are.
 */
export function askedBy(
  project: ProjectView,
  prompt: string,
  answer: string,
): ProjectAgent | undefined {
  const workerId = /\bW[1-9][0-9]*\b/.exec(splitSubject(prompt)?.subject ?? '')?.[0];
  const worker = workerId ? findWorker(project, workerId)?.worker : undefined;
  if (worker) return workerAgent(worker);
  if (APPROVALS.has(answer)) return undefined;
  return leadAgent(project);
}

const APPROVALS = new Set(['Approve', 'Allow once', 'Deny']);

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
