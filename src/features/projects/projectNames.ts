import type {
  ProjectTaskView,
  ProjectView,
  ProjectWorkerView,
  ProviderKind,
} from '@droidex/protocol';

/* What the user calls each agent and task of a Project. Ids such as T2 and W3
   stay with the agents, who read them; every surface the user reads names
   things here. */

const LEAD_NAME = 'Lead';

/** One agent as the user meets it: its name, its harness, and whether it leads. */
export interface ProjectAgent {
  key: string;
  name: string;
  harness: ProviderKind;
  lead: boolean;
}

export function leadAgent(project: ProjectView): ProjectAgent {
  return { key: 'lead', name: LEAD_NAME, harness: project.lead.provider, lead: true };
}

export function workerAgent(
  worker: ProjectWorkerView,
  harness: ProviderKind = worker.harness,
): ProjectAgent {
  return { key: worker.id, name: worker.title, harness, lead: false };
}

export function findTask(project: ProjectView, taskId: string): ProjectTaskView | undefined {
  return project.tasks.find((task) => task.id === taskId);
}

export function findWorker(
  project: ProjectView,
  workerId: string,
): { task: ProjectTaskView; worker: ProjectWorkerView } | undefined {
  for (const task of project.tasks)
    for (const worker of task.workers) if (worker.id === workerId) return { task, worker };
  return undefined;
}

/** A task's name; one the snapshot no longer has is "a task". */
export function taskName(project: ProjectView, taskId: string): string {
  return findTask(project, taskId)?.title ?? 'a task';
}

// How the sidecar names a task or worker: by id ("T1", "T1/W2", "W2") in
// Projects saved before titles went on the wire, by title with the ids beside
// it ("Add auth tests (T1/W2)") since.
const IDS = /^(?:(T[1-9][0-9]*)(?:\/(W[1-9][0-9]*))?|(W[1-9][0-9]*))$/;
const TITLED = /^(.+) \(([^()]+)\)$/;
// A sidecar line that opens with the agent it is about: "T1/W2 wants to …",
// "Add auth tests (T1) stopped on Codex: …".
const SUBJECT =
  /^(T[1-9][0-9]*(?:\/W[1-9][0-9]*)?|[^\n]+? \(T[1-9][0-9]*(?:\/W[1-9][0-9]*)?\)) (?=[a-z])/;

/**
 * Whom a name the sidecar wrote means, as the user calls it; undefined for
 * words that are not such a name. One the snapshot no longer has is "a task".
 */
export function sidecarName(project: ProjectView, written: string): string | undefined {
  const titled = TITLED.exec(written);
  const ids = IDS.exec(titled ? titled[2] : written);
  if (!ids) return undefined;
  const [, taskId, slashWorker, loneWorker] = ids;
  // A group that did not take part is undefined, whatever its type says.
  const workerId = slashWorker || loneWorker;
  const known = workerId
    ? findWorker(project, workerId)?.worker.title
    : findTask(project, taskId)?.title;
  if (known) return known;
  if (titled) return titled[1];
  return workerId ? 'a worker' : 'a task';
}

// A Markdown link's target, a URL, or an id standing alone. The first two are
// matched whole and left as written, so an id inside a link keeps the link working.
const LINKS_OR_IDS =
  /\]\((?:[^()\\]|\\.|\([^()]*\))*\)|\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s<>()]+|(?<!\/)\b(T[1-9][0-9]*(?:\/W[1-9][0-9]*)?|W[1-9][0-9]*)\b(?!\/)/g;

/** Words an agent wrote for itself, such as a wake's note, with each id it names as the user calls it. */
export function namesIn(project: ProjectView, text: string): string {
  return text.replace(LINKS_OR_IDS, (match, id?: string) =>
    id ? (sidecarName(project, id) ?? id) : match,
  );
}

/** A sidecar line split at the agent that opens it, when it opens with one. */
export function splitSubject(text: string): { subject: string; rest: string } | undefined {
  const subject = SUBJECT.exec(text);
  return subject ? { subject: subject[1], rest: text.slice(subject[0].length) } : undefined;
}

/** A gate's or failure's text without the agent that opens it, which its card already shows. */
export function withoutSubject(text: string): string {
  const rest = splitSubject(text)?.rest;
  return rest ? capitalise(rest) : text;
}

export function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
