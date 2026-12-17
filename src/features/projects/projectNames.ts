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

/** How an avatar draws an agent: a worker by its seed, the lead as the Projects flag. */
export type AgentFace = { kind: 'lead' } | { kind: 'worker'; seed: string; working: boolean };

/** One agent as the user meets it: its name, its face and its harness. */
export interface ProjectAgent {
  key: string;
  name: string;
  harness: ProviderKind;
  face: AgentFace;
}

export function leadAgent(project: ProjectView): ProjectAgent {
  return { key: 'lead', name: LEAD_NAME, harness: project.lead.provider, face: { kind: 'lead' } };
}

/** A worker seeded by its Project too, so the same worker looks the same everywhere. */
export function workerAgent(
  project: ProjectView,
  worker: ProjectWorkerView,
  harness: ProviderKind = worker.harness,
): ProjectAgent {
  return {
    key: worker.id,
    name: worker.title,
    harness,
    face: { kind: 'worker', seed: project.id + worker.id, working: worker.state === 'working' },
  };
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

// Where the sidecar opens a line with the agent it is about, the agent is the
// sentence's subject: "T1/W2 wants to deploy: …", a report's "T2 done: …".
const SUBJECT =
  /^T[1-9][0-9]?(?:\/W[1-9][0-9]*)? (?=(?:done|blocked|stopped|working|needs input)\b|wants to |needs your approval)/;
const IDS = /\b(T[1-9][0-9]?)(?:\/(W[1-9][0-9]*))?\b|\b(W[1-9][0-9]*)\b/g;

/**
 * A sidecar-written line in plain words: an id that opens it as its subject
 * goes ("Wants to deploy: …"), and any other id the Project knows becomes
 * the name of its task or worker ("Add auth tests asked the lead").
 */
export function plainWords(project: ProjectView, text: string): string {
  const subject = SUBJECT.exec(text);
  const rest = subject ? capitalise(text.slice(subject[0].length)) : text;
  return rest.replace(IDS, (id, taskId?: string, slashWorker?: string, workerId?: string) => {
    const worker = slashWorker ?? workerId;
    if (worker) return findWorker(project, worker)?.worker.title ?? id;
    return taskId ? (findTask(project, taskId)?.title ?? id) : id;
  });
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
