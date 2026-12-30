import {
  DROID_PROFILES,
  PROJECT_HARNESSES,
  catalogModel,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ReasoningEffort,
} from '@droidex/protocol';
import { reasoningEffortSchema } from '@droidex/protocol/wire';
import { z } from 'zod';

import { droidProfileLabel, enabledDroidProfiles } from '../droidProfiles.js';
import { WORKER_REPORT_GUIDE } from '../sessionGuidance.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import type { LibraryService } from '../library/LibraryService.js';
import { prWatchTools, type PrWatchPort } from '../pullRequests/prWatchTools.js';
import { workerFolder } from './projectFolder.js';
import { parsePlan, parseTeamRouting, PROJECT_PROSE_GUIDE, type Brief } from './formats.js';
import type { ApprovalGate } from './gateApproval.js';
import type { PullRequestPort } from './pullRequests.js';
import { failureOffer, moveChoices } from './failureOffers.js';
import { routeTask } from './routing.js';
import { effortFor } from './sessions.js';
import {
  checkTaskOrder,
  checkReview,
  nextWorkerId,
  MAX_WAKE_MINUTES,
  unsettledStartText,
  type ProjectService,
} from './ProjectService.js';
import type { LEAD_TOOL_NAMES } from './projectMcpPolicy.js';
import {
  bounded,
  artifactKind,
  defaultWorkerLabel,
  text,
  WORKER_LABEL_LIMIT,
  workerId,
} from './projectInputs.js';
import { cut, errorMessage, localTime, minutesAgo, projectTool, tooSoon } from './projectTools.js';
import type {
  ProjectRecord,
  ProjectTask,
  ProjectWorker,
  QueuedWorkerLaunch,
  WakeRequest,
} from './types.js';
import { harnessNames as names } from '../providers/harnessNames.js';

type Pending = { requestId: string; summary: string } & (
  | { kind: 'permission'; gate: Exclude<ApprovalGate, 'none'> }
  | { kind: 'question'; options: string[] }
);

interface Worker {
  harness: ProviderKind;
  model: string;
  branch: string;
  worktree: string;
  ports?: string;
  activity: 'busy' | 'idle' | 'stopped';
  pending: readonly Pending[];
}

interface WorktreeChanges {
  lastCommitAt?: number;
  lastUncommittedChangeAt?: number;
}

interface Assignment {
  worktree: string;
  branch: string;
  baseCommit?: string;
  ports: string | null;
  appSessionId?: string;
  removeUnstartedWorktree?: () => Promise<void>;
}

type Answer = { option: string } | { text: string };

interface HarnessLimit {
  resetAt?: number;
  overLimit: boolean;
}

/** Bound to the launching Project and lead generation, never to a model-supplied session. */
export interface LeadToolPort {
  prWatch?: PrWatchPort;
  library?: Pick<LibraryService, 'searchArtifacts'> & {
    memory: Pick<LibraryService['memory'], 'search'>;
  };
  isCurrent(): boolean;
  userMessages(): readonly { id: string; text: string }[];
  limits: HarnessLimits['read'];
  availability(): Promise<Parameters<typeof routeTask>[0]['availability']>;
  limit(provider: ProviderKind, profile?: DroidProfile): Promise<HarnessLimit>;
  harness(
    provider: ProviderKind,
    profile?: DroidProfile,
  ): Promise<
    HarnessLimit &
      (
        | { available: false; reason?: string }
        | { available: true; models: readonly ModelInfo[]; defaultModel: string }
      )
  >;
  worker(workerId: string, appSessionId?: string): Worker | undefined;
  workerChanges(worktree: string): Promise<WorktreeChanges | undefined>;
  /** Bind before the first turn, without a session id for a queued workspace.
   * Reuse the task's workspace on restart. A refusal or throw must not leave
   * a worker able to start or run; 'unknown' means one may be running. */
  startWorker: (
    input: QueuedWorkerLaunch & {
      taskId: string;
      workerId: string;
      label: string;
      reviewBase?: string;
      queue: boolean;
    },
    bind: (assignment: Assignment) => Promise<string>,
  ) => Promise<Assignment | null | undefined | 'unknown'>;
  messageWorker(appSessionId: string, message: string): Promise<'now' | 'next-turn' | 'unknown'>;
  answeredRequest(
    appSessionId: string,
    requestId: string,
  ): { by: 'user' | 'lead'; at: number } | undefined;
  answerWorker(appSessionId: string, requestId: string, answer: Answer): void;
  interruptWorker(appSessionId: string, mode: 'turn' | 'end', reason: string): Promise<void>;
  hasTranscript(appSessionId: string): Promise<boolean>;
  /** Starts a read-only rescue agent on the worker's transcript and worktree. */
  rescue(
    taskId: string,
    worker: ProjectWorker,
  ): Promise<{ harness: ProviderKind; model: string; appSessionId: string }>;
  updatesThisWake(): number;
  postUpdate(kind: 'result' | 'blocker' | 'summary', text: string, taskId?: string): number;
}

const task = z.string().regex(/^T[1-9][0-9]*$/, 'Use a task id such as T1.');
const line = (max: number) =>
  bounded(max)
    .min(1)
    .refine((value) => /^(?=.*\S)[^\r\n\u2028\u2029]+$/.test(value), 'Write one line.');
const harness = z.enum(PROJECT_HARNESSES);
const profileInput = z.enum(['main', ...DROID_PROFILES]).optional();
const worker = workerId.optional();
const startInput = z.object({
  task,
  worker: worker.describe('Restart a paused or done worker in place. Omit for a new worker.'),
  title: line(80)
    .optional()
    .describe(
      'Give this worker a two- to four-word title that makes sense on a button, like "Add auth tests", with no IDs or role names such as "T2 tests" or "tester".',
    ),
  role: line(WORKER_LABEL_LIMIT).optional(),
  harness: harness.optional(),
  review_of: worker.describe(
    'Review a worker on this task in a fresh checkout from its branch head.',
  ),
  model: bounded(80).optional(),
  effort: reasoningEffortSchema
    .optional()
    .describe(
      'The reasoning level. When the user named one for this model or this kind of work, pass exactly that, for small steps such as opening or merging a pull request too. Leave it out for high. check_limits with a harness lists each model’s levels.',
    ),
  ultracode: z
    .boolean()
    .optional()
    .describe(
      'Ultracode on top of the effort, which uses limits faster. Pass true only when the user asked for it. check_limits with a harness lists the models that run it.',
    ),
  profile: profileInput,
  // A model can't count characters, so each field takes more than it advises.
  task_text: text(1_000).describe('Keep it under 600 characters.'),
  context: bounded(1_200).optional().describe('Keep it under 800 characters.'),
  already_decided: bounded(1_200).optional().describe('Keep it under 800 characters.'),
  may_touch: z.array(line(200)).max(20).describe('Globs relative to the repository.'),
  your_words: bounded(4_000)
    .optional()
    .describe('Exact excerpt of one user message on this goal. Omit for the goal.'),
});
const answerInput = z.object({
  task,
  worker,
  request_id: bounded(64),
  option: bounded(200).optional(),
  text: bounded(2_000).optional().describe(PROJECT_PROSE_GUIDE),
});
const planInput = z.object({
  base_version: z
    .string()
    .length(16)
    .regex(/^[0-9a-f]{16}$/i, 'Use the version from list_agents.')
    .optional(),
  reason: text(200),
  tasks: z
    .array(
      z
        .object({
          id: task,
          title: line(80).describe(
            'Give this task a plain title that makes sense on a button, like "Add auth tests", with no IDs or role names such as "T2 tests" or "tester".',
          ),
          owner: text(WORKER_LABEL_LIMIT),
          harness,
          order: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
          reviews: task.optional(),
          done_when: text(300),
          assumptions: z.array(line(200)).max(10),
        })
        .strict(),
    )
    .min(1),
});
const wakeInput = z.object({
  kind: z.enum(['time', 'pull-request', 'limit-reset']),
  at: bounded(64)
    .optional()
    .describe('Time wakes only: ISO 8601 or local YYYY-MM-DD HH:MM. Give this or in_minutes.'),
  in_minutes: z.number().int().min(5).max(MAX_WAKE_MINUTES).optional().describe('Time wakes only.'),
  task: task.optional().describe('The task to look at.'),
  worker: worker.describe('Pull-request wakes only.'),
  harness: harness.optional().describe('Limit-reset wakes only.'),
  profile: profileInput,
  note: text(200).describe(PROJECT_PROSE_GUIDE),
});

function launchProfile(provider: ProviderKind, profile: z.infer<typeof profileInput>) {
  if (profile && provider !== 'droid') throw new Error('profile: only Droid has profiles.');
  if (profile === 'main') return undefined;
  if (profile && !enabledDroidProfiles().includes(profile))
    throw new Error('profile: choose main or an enabled Droid profile.');
  return profile;
}

type RecordSnapshot = Readonly<ProjectRecord>;
type LeadToolName = (typeof LEAD_TOOL_NAMES)[number];

/**
 * Whether what a lead tool read is still true. A wake queued meanwhile only
 * changes the inbox, so it must not refuse the tool. Every save rebuilds the
 * task and waiting lists but keeps each unchanged entry, so entries compare by identity.
 */
function sameLeadState(a: RecordSnapshot, b: RecordSnapshot): boolean {
  const sameItems = <T>(x: readonly T[], y: readonly T[]) =>
    x === y || (x.length === y.length && x.every((item, i) => item === y[i]));
  return (
    a === b ||
    (a.goal === b.goal &&
      a.cwd === b.cwd &&
      a.lead === b.lead &&
      sameItems(a.tasks, b.tasks) &&
      sameItems(a.waiting, b.waiting))
  );
}

export function leadTools(
  projectId: string,
  projects: ProjectService,
  port: LeadToolPort,
  pullRequests: PullRequestPort,
) {
  const define = projectTool<LeadToolName, RecordSnapshot>(current);
  function current(expected?: RecordSnapshot) {
    const record = projects.leadRecord(projectId);
    if (!port.isCurrent()) throw new Error('This lead session is no longer active.');
    if (expected && !sameLeadState(record, expected))
      throw new Error('This Project changed. Check list_agents and try again.');
    return record;
  }

  async function planFor(record: RecordSnapshot) {
    const file = await projects.readPlan(projectId);
    current(record);
    if (!file) return undefined;
    return { version: file.version, parsed: parsePlan(file.content) };
  }

  async function taskFor(record: RecordSnapshot, id: string) {
    const file = await planFor(record);
    if (!file) throw new Error('There is no PLAN.md yet. Write it with update_plan first.');
    if (!file.parsed.ok) throw new Error(file.parsed.problems.join('\n'));
    const plan = { ...file.parsed.value, version: file.version };
    const spec = plan.tasks.find((entry) => entry.id === id);
    if (!spec) throw new Error(`${id} is not in PLAN.md. Add it with update_plan first.`);
    const task: ProjectTask = record.tasks.find((entry) => entry.id === id) ?? {
      id,
      state: 'planned',
      workers: [],
    };
    return { plan, spec, task };
  }

  async function handoffStaleness(
    record: RecordSnapshot,
    worker: ProjectWorker,
    updatedAt: number | undefined,
  ) {
    if (updatedAt === undefined) return staleReason(updatedAt, undefined);
    const changes = worker.worktree ? await port.workerChanges(worker.worktree) : undefined;
    current(record);
    return staleReason(updatedAt, changes);
  }

  /** The worker whose transcript and HANDOFF.md speak for a stopped task: its latest. */
  function lastWorker(task: ProjectTask) {
    return task.workers.findLast((w) => w.appSessionId !== undefined);
  }

  function workerCandidates(task: ProjectTask, id: string | undefined) {
    const candidates = task.workers.filter((worker) => !id || worker.id === id);
    if (id && !candidates.length)
      throw new Error(`${id} is not on ${task.id}. Check list_agents for its worker ids.`);
    return candidates;
  }

  function oneWorker<T extends { worker: ProjectWorker }>(task: ProjectTask, eligible: T[]) {
    if (eligible.length > 1) {
      const choices = eligible
        .map(({ worker }) => `${worker.id} (${names[worker.harness]})`)
        .join(', ');
      throw new Error(`${task.id} has multiple matching workers: ${choices}. Specify worker.`);
    }
    return eligible.at(0);
  }

  function select(
    task: ProjectTask,
    id: string | undefined,
    matches: (worker: ProjectWorker, live: Worker | undefined) => boolean = () => true,
  ) {
    const candidates = workerCandidates(task, id)
      .map((worker) => ({ worker, live: port.worker(worker.id, worker.appSessionId) }))
      .filter(({ worker, live }) => matches(worker, live));
    return oneWorker(task, candidates);
  }

  async function start(input: z.infer<typeof startInput>, initial: RecordSnapshot) {
    const { task: id } = input;
    const known = initial.tasks.find((t) => t.id === id);
    for (const worker of known?.workers ?? []) {
      if (
        worker.pendingStart &&
        (input.worker === worker.id || (!input.worker && !projects.isInterruptedStart(worker)))
      )
        await projects.retryWorkerStartSettlement(projectId, id, worker.id, current);
    }
    const record = current();
    const { plan, task, spec } = await taskFor(record, id);
    if (task.state === 'done')
      throw new Error(`${id} is done. Add a new task with update_plan to do more.`);
    if (task.pendingQuestion)
      throw new Error(`${id} is waiting on your question to the user. Start it after the answer.`);
    if (!task.workers.some((w) => w.started)) checkTaskOrder(record.tasks, plan, spec);
    const previous = input.worker ? select(task, input.worker)?.worker : undefined;
    const provider = input.harness ?? previous?.harness ?? spec.harness;
    const label =
      input.role?.trim() ??
      previous?.label ??
      (input.review_of ? 'reviewer' : defaultWorkerLabel(spec.owner));
    if (previous) {
      if (previous.state !== 'paused' && previous.state !== 'done')
        throw new Error(
          `${previous.id} is ${previous.state}. Only a paused or done worker can restart.`,
        );
      if (provider !== previous.harness || label !== previous.label || input.review_of)
        throw new Error(
          `Restart ${previous.id} in its own worktree as ${previous.label} on ${names[previous.harness]}. Omit role, harness and review_of.`,
        );
      // A restart opens a new chat, and the PR watch the user turned on lives in the old one.
      if (previous.appSessionId && port.prWatch?.autoFixes(previous.appSessionId))
        throw new Error(
          `Auto-fix is on for ${previous.id}'s pull request and fixes it in ${previous.id}'s chat. Leave the fixes to it, or ask the user to turn Auto-fix off before restarting ${previous.id}.`,
        );
    }
    const workerId = previous?.id ?? nextWorkerId(record.tasks);
    let reviewBase: string | undefined;
    let reviewNote: string | undefined;
    if (input.review_of) {
      if (label.toLowerCase() !== 'reviewer')
        throw new Error('review_of starts a reviewer. Omit role or set it to reviewer.');
      const source = task.workers.find((w) => w.id === input.review_of);
      if (!source?.branch || source.pendingStart)
        throw new Error(
          `${input.review_of} has no available branch on ${id}. Choose another worker.`,
        );
      reviewBase = `refs/heads/${source.branch}`;
      // The reviewer's branch starts at the builder's head, so its own diff is empty.
      const diff = source.baseCommit ? `; git diff ${source.baseCommit} shows them` : '';
      reviewNote = `Review ${source.id}'s committed changes read-only${diff}. Report your findings. Do not commit or push.`;
    }
    checkReview(record.tasks, plan, spec, { label, harness: provider });
    const pullRequestNote =
      record.integrationBranch &&
      `Open pull requests against ${record.integrationBranch}, the Project's integration branch.`;
    const words = briefWords(input, record, port);
    const profile = launchProfile(provider, input.profile);
    const info = await port.harness(provider, profile);
    current();
    const model = workerModel(provider, info, input.model);
    // A Codex lead started by 1.7.18 or earlier keeps that version's tool fields,
    // where Claude's Ultracode was the level `ultra`. Remove this when upgrades
    // from those versions are no longer supported.
    const { effort: level, ultracode } =
      provider === 'claude' && input.effort === 'ultra'
        ? { effort: 'xhigh' as const, ultracode: true }
        : input;
    const effort = workerEffort(info, model, level);
    if (ultracode && !(info.available && catalogModel(info.models, model)?.supportsUltracode))
      throw new Error(`${model} cannot run Ultracode here. Leave ultracode out.`);
    const path = `${workerFolder(id, workerId)}/BRIEF.md`;
    const baseVersion = await projects.briefVersion(projectId, id, workerId);
    const queue =
      projects.workerSlots(projectId, current().tasks).admission(workerId).state === 'queued';
    const started = await launchWorker(projects, projectId, port.startWorker, {
      settings: {
        taskId: id,
        workerId,
        label,
        harness: provider,
        model,
        profile,
        queue,
        restart: !!previous,
        effort,
        ultracode,
      },
      reviewBase,
      title: input.title?.trim(),
      previous,
      planVersion: plan.version,
      baseVersion,
      checkCurrent: current,
      brief: {
        taskId: id,
        title: spec.title,
        fields: {
          goal: record.goal,
          'your words': words,
          task: input.task_text,
          'done when': spec.doneWhen,
          context:
            [reviewNote, pullRequestNote, input.context?.trim()].filter(Boolean).join('\n') ||
            'none',
          'already decided': input.already_decided?.trim() ? input.already_decided : 'none',
          'may touch': input.may_touch.map((glob) => `- ${glob}`).join('\n') || 'none',
          'needs a yes': 'merge to main, deploy, delete, spend, send outside, change goal',
          'when done': WORKER_REPORT_GUIDE,
        },
      },
    });
    if (!started) throw new Error(`${id} was not admitted. Try starting it again.`);
    const { result, queuePosition } = started;
    return {
      task: id,
      worker: workerId,
      state: queuePosition === undefined ? 'working' : 'queued',
      harness: provider,
      model,
      effort,
      ...(ultracode ? { ultracode: true } : {}),
      worktree: result.worktree,
      branch: result.branch,
      ports: result.ports,
      brief_path: path,
      ...(queuePosition === undefined
        ? { app_session_id: result.appSessionId }
        : { queue_position: queuePosition }),
    };
  }

  async function modelLevels(provider: ProviderKind, profile: DroidProfile | 'main' | null) {
    const info = await port.harness(provider, launchProfile(provider, profile ?? undefined));
    if (!info.available) return [];
    return info.models.map((model) => ({
      id: model.id,
      levels: model.supportedReasoningEfforts,
      default: model.defaultReasoningEffort,
      ...(model.supportsUltracode ? { ultracode: true } : {}),
    }));
  }

  async function answer(input: z.infer<typeof answerInput>, record: RecordSnapshot) {
    const { task: id, request_id: requestId } = input;
    const { task } = await taskFor(record, id);
    const target = select(
      task,
      input.worker,
      (w, live) =>
        (canMessage(w) || w.state === 'done') &&
        pendingRequests(w, live).some((p) => p.requestId === requestId),
    );
    const session = target?.worker.appSessionId;
    const request =
      target && pendingRequests(target.worker, target.live).find((p) => p.requestId === requestId);
    if (!target || !session || !request) {
      const prior = task.workers
        .filter((w) => !input.worker || w.id === input.worker)
        .map((w) => (w.appSessionId ? port.answeredRequest(w.appSessionId, requestId) : undefined))
        .find(Boolean);
      if (prior) {
        const ago = minutesAgo(prior.at);
        throw new Error(`That request was already answered by the ${prior.by} ${ago}.`);
      }
      throw new Error(`${id} has no request ${requestId}.`);
    }
    const reply = workerAnswer(input, request);
    const result = { task: id, request_id: requestId, kind: request.kind, answered_by: 'lead' };
    if (record.waiting.some((item) => item.id === requestId))
      throw new Error(`${id} has no request ${requestId}.`);
    if (canMessage(target.worker) && target.worker.pendingQuestion?.requestId === requestId) {
      const answer = 'option' in reply ? reply.option : reply.text;
      if ('text' in reply && !answer.trim())
        throw new Error('This is a question; give option or text.');
      await projects.answerWorkerQuestion(projectId, target.worker, () => {
        current();
        return port.messageWorker(session, `From the lead:\n\n${answer}`);
      });
      return result;
    }
    port.answerWorker(session, requestId, reply);
    return result;
  }

  async function pullRequest(
    record: RecordSnapshot,
    id: string,
    worker: ProjectWorker | undefined,
    details = false,
  ) {
    if (!worker?.branch) throw new Error(`${id} has no branch yet. Start it with start_agent.`);
    const pr = await pullRequests.view(worker.branch, record.cwd, details);
    current();
    if (pr.status === 'ok') {
      if (!('number' in pr)) throw new Error('gh did not return the pull request details.');
      return pr;
    }
    if (pr.status === 'no-gh')
      throw new Error(
        'GitHub CLI (gh) was not found on this computer. Ask the user to install it and sign in.',
      );
    if (pr.status === 'signed-out')
      throw new Error('gh is not signed in. Ask the user to run gh auth login.');
    throw new Error(`${id}'s branch ${worker.branch} has no pull request yet.`);
  }

  async function timedWake(input: z.infer<typeof wakeInput>): Promise<WakeRequest> {
    const { kind, harness, at, in_minutes: minutes, note } = input;
    if (kind === 'limit-reset') {
      if (!harness || input.task || input.worker || at !== undefined || minutes !== undefined)
        throw new Error(
          'harness: give a harness, note and optional Droid profile for a limit-reset wake.',
        );
      const profile = launchProfile(harness, input.profile);
      const name = profile ? `Droid ${droidProfileLabel(profile)}` : names[harness];
      const { resetAt } = await port.limit(harness, profile);
      current();
      if (resetAt === undefined)
        throw new Error(`${name} reports no reset time. Set a time wake instead.`);
      return timeWake(resetAt + 60_000, `${name} limit reset: ${note}`, 'limit-reset');
    }
    if (input.worker || harness)
      throw new Error('worker: leave worker and harness out of a time wake.');
    if ((at === undefined) === (minutes === undefined))
      throw new Error('at: give either at or in_minutes for a time wake.');
    const now = Date.now();
    return timeWake(
      minutes === undefined ? wakeTime(at ?? '') : now + minutes * 60_000,
      input.task && !note.includes(input.task) ? `${input.task}: ${note}` : note,
      'time',
      now,
    );
  }

  async function setWake(input: z.infer<typeof wakeInput>, record: RecordSnapshot) {
    const { kind, at, in_minutes: minutes, harness, task: id, worker: workerId, note } = input;
    if (input.profile && kind !== 'limit-reset')
      throw new Error('profile: only a Droid limit-reset wake takes a profile.');
    let request: WakeRequest;
    if (kind === 'pull-request') {
      if (!id || at !== undefined || minutes !== undefined || harness)
        throw new Error('task: give a task, note and optional worker for a pull-request wake.');
      const { task } = await taskFor(record, id);
      const branches = new Set<string>();
      const worker = select(task, workerId, (w) => {
        if (!w.branch || branches.has(w.branch)) return false;
        branches.add(w.branch);
        return true;
      })?.worker;
      const { url } = await pullRequest(record, id, worker);
      request = { kind, url, note };
    } else request = await timedWake(input);
    const wake = await projects.setWake(projectId, request, current, kind === 'limit-reset');
    return {
      wake_id: wake.id,
      kind,
      at: wake.kind === 'time' ? new Date(wake.at).toISOString() : null,
      url: wake.kind === 'pull-request' ? wake.url : null,
    };
  }

  return [
    ...prWatchTools(
      () => {
        const id = current().lead.appSessionId;
        if (!id) throw new Error('This lead session is no longer active.');
        return id;
      },
      undefined,
      port.prWatch,
    ),
    define(
      'library_search',
      'Search this Project’s Library artifacts and non-personal memory. Kind filters artifacts only.',
      z.object({
        query: z.string().trim().min(1).max(200),
        scope: z.enum(['artifacts', 'memory', 'both']).default('both'),
        kind: artifactKind.optional(),
        limit: z.number().int().min(1).max(8).default(5),
      }),
      ({ query, scope, kind, limit }, record) => {
        const { library } = port;
        if (!library) throw new Error('The Library is unavailable.');
        const search = { query, projectId: record.id, limit };
        const artifacts =
          scope === 'memory'
            ? []
            : library
                .searchArtifacts({
                  ...search,
                  ...(kind ? { kind } : {}),
                  includeArchived: false,
                })
                .map(({ id, title, kind, createdAt, provider, threadTitle, previewText }) => ({
                  id,
                  title,
                  kind,
                  created_at: createdAt,
                  source: [provider && names[provider], threadTitle].filter(Boolean).join(' · '),
                  snippet: previewText.slice(0, 300),
                }));
        const memory =
          scope === 'artifacts'
            ? []
            : library.memory
                .search(
                  {
                    ...search,
                    personal: false,
                    workspaceKey: record.cwd,
                    appSessionId: record.lead.appSessionId,
                    sessionTitle: record.name,
                    provider: record.lead.provider,
                  },
                  { recordReads: false },
                )
                .map(({ id, scope, kind, text }) => ({ id, scope, kind, text }));
        return Promise.resolve({ artifacts, memory });
      },
    ),
    define(
      'start_agent',
      `Start a worker in a fresh checkout, review another worker’s branch, or restart a paused or done worker. Queues after three running workers. ${PROJECT_PROSE_GUIDE}`,
      startInput,
      start,
    ),
    define(
      'resolve_task',
      'Finish a task after verifying its done-when check and ending all active workers.',
      z.object({
        task,
        summary: line(600).describe(`Keep it under 400 characters. ${PROJECT_PROSE_GUIDE}`),
      }),
      async ({ task: id, summary }, record) => {
        const { plan } = await taskFor(record, id);
        return projects.resolveTask(projectId, id, summary.trim(), plan.version, current);
      },
    ),
    define(
      'route',
      'Rank harnesses for a PLAN.md task using TEAM.md preferences, usage and model cost.',
      z.object({ task }),
      async ({ task: taskId }, record) => {
        const { plan } = await taskFor(record, taskId);
        current(record);
        const [files, { harnesses }, availability] = await Promise.all([
          projects.readTeam(projectId, taskId, 'team'),
          port.limits(),
          port.availability(),
        ]);
        current(record);
        const team = { routing: parseTeamRouting(files.at(0)?.content ?? '') };
        return routeTask({ taskId, plan, team, limits: harnesses, availability });
      },
    ),
    define(
      'check_limits',
      'Check sign-in, usage windows and reset times for one or all harnesses, including each enabled Droid login. With a harness, also list its models and their reasoning levels.',
      z.object({ harness: harness.optional() }),
      async ({ harness }) => {
        const result = await port.limits(harness);
        current();
        if (!harness) return result;
        const harnesses = await Promise.all(
          result.harnesses.map(async (row) => ({
            ...row,
            models: await modelLevels(harness, row.profile),
          })),
        );
        current();
        return { harnesses };
      },
    ),
    define(
      'message_agent',
      'Send direction as lead, or forward one whole user message unchanged.',
      z.object({
        task,
        worker,
        sender: z.enum(['lead', 'user']),
        text: text(4_000).describe(`For your own words: ${PROJECT_PROSE_GUIDE}`),
      }),
      async ({ task: id, worker: workerId, sender, text }, record) => {
        const { task } = await taskFor(record, id);
        const target = select(task, workerId, canMessage);
        if (
          !target &&
          task.workers.some((w) => (!workerId || workerId === w.id) && w.state === 'queued')
        )
          throw new Error(
            `${id} is queued behind 3 running workers. Change its brief by starting it later.`,
          );
        if (!target?.worker.appSessionId)
          throw new Error(`${id} has no running worker. Start it with start_agent.`);
        let message: string;
        if (sender === 'user') {
          const user = port.userMessages().find((entry) => entry.text.trim() === text.trim());
          if (!user)
            throw new Error(
              `With sender "user", text must be one of the user's messages in this chat, copied whole. To pass on part of it, use sender "lead" and quote it.`,
            );
          message = `Forwarded from project chat (user message ${user.id}):\n\n${user.text}`;
        } else {
          if (
            /^(?:Forwarded from project chat \(user message [^)\r\n]+\):|From the lead:)/i.test(
              text.trimStart(),
            )
          )
            throw new Error(
              'Start with your own words; DROIDEX adds the forwarded caption itself.',
            );
          message = `From the lead:\n\n${text}`;
        }
        const delivered = await port.messageWorker(target.worker.appSessionId, message);
        return { task: id, sender, delivered };
      },
    ),
    define(
      'answer_agent',
      'Answer a pending worker question (for a numbered form, give one non-empty line per question in text, in order). DROIDEX allows a worker step no gate holds; gated steps wait for the user.',
      answerInput,
      answer,
    ),
    define(
      'interrupt_agent',
      'Stop the current turn, end a running worker, or cancel a queued worker with mode end.',
      z.object({ task, worker, mode: z.enum(['turn', 'end']), reason: text(300) }),
      async ({ task: id, worker: workerId, mode, reason }, record) => {
        const { task } = await taskFor(record, id);
        current(record);
        const target = select(task, workerId, (w, live) =>
          mode === 'end' ? w.state === 'queued' || canMessage(w) : isRunning(w, live),
        );
        if (mode === 'end' && target?.worker.state === 'queued') {
          if (target.worker.appSessionId) {
            projects.assertWorkerMayEnd(target.worker);
            await port.interruptWorker(target.worker.appSessionId, mode, reason);
          }
          await projects.releaseWorker(
            projectId,
            target.worker.id,
            'stopped',
            target.worker,
            () => {
              current();
            },
          );
          return { task: id, worker: target.worker.id, mode, state: 'stopped' };
        }
        if (!target?.worker.appSessionId) throw new Error(`${id} has no running worker.`);
        const worker = target.live;
        const stopped = !worker || worker.activity === 'stopped';
        if (mode === 'end') projects.assertWorkerMayEnd(target.worker);
        if (mode === 'turn' && worker?.activity === 'idle')
          throw new Error(
            `${id} is idle; there is no turn to stop. Send it a message, or use mode "end".`,
          );
        if (mode === 'end' || !stopped) {
          await port.interruptWorker(target.worker.appSessionId, mode, reason);
          current();
        }
        if (mode === 'end')
          await projects.releaseWorker(projectId, target.worker.id, 'paused', target.worker, () => {
            current();
          });
        return {
          task: id,
          mode,
          state: mode === 'end' ? 'paused' : target.worker.state,
          ...(stopped && { message: `${id}'s worker was already stopped.` }),
        };
      },
    ),
    define(
      'rescue',
      "Start a read-only rescue agent that rewrites a stopped worker's stale HANDOFF.md from its transcript.",
      z.object({ task }),
      async ({ task: id }, record) => {
        const { task } = await taskFor(record, id);
        if (task.workers.some(canMessage))
          throw new Error(
            `${id}'s worker is still running. End it with interrupt_agent mode "end" first.`,
          );
        const worker = lastWorker(task);
        if (worker) {
          const updatedAt = await projects.handoffTime(projectId, id, worker.id);
          if (
            updatedAt !== undefined &&
            (await handoffStaleness(record, worker, updatedAt)) === null
          )
            throw new Error(
              `${id}'s HANDOFF.md is current (updated ${minutesAgo(updatedAt)}, after the last commit). Read it with read_handoff.`,
            );
        }
        if (task.rescue) throw new Error(`A rescue for ${id} is already running.`);
        if (!worker?.appSessionId || !(await port.hasTranscript(worker.appSessionId)))
          throw new Error(`${id} has no transcript, so there is nothing to rescue.`);
        current(record);
        const { harness, model, appSessionId } = await port.rescue(id, worker);
        return { task: id, harness, model, app_session_id: appSessionId };
      },
    ),
    define(
      'move_task',
      'Offer the user a one-tap move of a paused task to another harness. Nothing moves until they tap.',
      z.object({ task, note: text(300).describe(PROJECT_PROSE_GUIDE) }),
      async ({ task: id, note }, record) => {
        const { task, plan, spec } = await taskFor(record, id);
        const running = task.workers.find((w) => canMessage(w) || w.state === 'queued');
        if (running)
          throw new Error(
            `${id} is still working on ${names[running.harness]}. A move needs it paused: interrupt_agent with mode "end" first.`,
          );
        const worker = task.workers.findLast((w) => w.state === 'paused');
        if (!worker) throw new Error(`${id} has no paused worker to move.`);
        const updatedAt = await projects.handoffTime(projectId, id, worker.id);
        if (task.rescue || (await handoffStaleness(record, worker, updatedAt)) !== null)
          throw new Error(
            `${id}'s HANDOFF.md is stale. Run rescue first; offer the move once it is fresh.`,
          );
        const [files, { harnesses }, availability] = await Promise.all([
          projects.readTeam(projectId, id, 'team'),
          port.limits(),
          port.availability(),
        ]);
        current(record);
        const team = { routing: parseTeamRouting(files.at(0)?.content ?? '') };
        const routed = routeTask({ taskId: id, plan, team, limits: harnesses, availability });
        const offer = failureOffer(
          moveChoices(routed.options, worker.harness, {
            tasks: record.tasks,
            plan,
            spec,
            label: worker.label,
          }),
        );
        const waitingId = await projects.offerFailure(
          projectId,
          {
            taskId: id,
            workerId: worker.id,
            workerAppSessionId: worker.appSessionId,
            text: `${spec.title} (${id}): ${note.trim()}`,
            ...offer,
          },
          current,
        );
        return { task: id, waiting_id: waitingId, options: offer.options };
      },
    ),
    define(
      'list_agents',
      'Read the plan version, worker states, pending requests and latest report lines. A working worker is only at work while its activity is busy; continue an idle or stopped one with message_agent.',
      z.object({}),
      async (_, record) => {
        const plan = await planFor(record);
        const { running, limit, queued } = projects.workerSlots(projectId, record.tasks);
        const tasks = await Promise.all(
          (plan?.parsed.ok ? plan.parsed.value.tasks : []).map(async ({ id, title }) => {
            const task = record.tasks.find((t) => t.id === id);
            const workers = await Promise.all(
              (task?.workers ?? []).map(async (worker) => {
                const updatedAt = await projects.handoffTime(projectId, id, worker.id);
                current(record);
                // A done task's checkouts no longer matter: no git reads, and no staleness to report.
                const stale =
                  task?.state === 'done'
                    ? undefined
                    : (await handoffStaleness(record, worker, updatedAt)) !== null;
                current(record);
                const live = port.worker(worker.id, worker.appSessionId);
                return {
                  worker: worker.id,
                  title: worker.title ?? title,
                  role: worker.label,
                  harness: worker.harness,
                  model: worker.modelId ?? null,
                  state: worker.state,
                  activity: live?.activity ?? null,
                  app_session_id: worker.appSessionId ?? null,
                  queue_position: queued.indexOf(worker.id) + 1 || null,
                  worktree: worker.worktree ?? null,
                  pending: pendingRequests(worker, live)
                    .slice(0, 5)
                    .map((request) => ({
                      request_id: request.requestId,
                      kind: request.kind,
                      summary:
                        request.kind === 'question'
                          ? request.summary
                          : Array.from(request.summary).slice(0, 200).join(''),
                      gated: request.kind === 'permission',
                    })),
                  last_report: worker.lastReport ?? null,
                  handoff_updated_at: isoTime(updatedAt),
                  handoff_stale: stale,
                  pull_request: worker.pullRequestUrl ?? null,
                  ports: live?.ports ?? worker.ports ?? null,
                };
              }),
            );
            return { task: id, title, state: task?.state ?? 'planned', workers };
          }),
        );
        return { plan_version: plan?.version ?? null, running, limit, tasks };
      },
    ),
    define(
      'read_handoff',
      'Read a task’s HANDOFF.md and check for newer work in its worktree.',
      z.object({ task, worker }),
      async ({ task: id, worker: workerId }, record) => {
        const { task } = await taskFor(record, id);
        const handoffs = await Promise.all(
          workerCandidates(task, workerId).map(async (worker) => {
            const file = await projects.readHandoff(projectId, id, worker.id);
            return file && { worker, file };
          }),
        );
        current(record);
        const selected = oneWorker(
          task,
          handoffs.filter((handoff) => handoff !== undefined),
        );
        if (!selected)
          throw new Error(`${id} has no HANDOFF.md yet. Its worker writes it with report.`);
        const { worker, file } = selected;
        const reason = await handoffStaleness(record, worker, file.updatedAt);
        current(record);
        return {
          task: id,
          path: file.path,
          updated_at: isoTime(file.updatedAt),
          stale: reason !== null,
          stale_reason: reason,
          content: cut(file.content, 16_000),
        };
      },
    ),
    define(
      'update_plan',
      'Replace PLAN.md with the full task list. Keep every task that is done or has a worker; add tasks for new work at any time. After the first plan, use base_version from list_agents. If the saved plan cannot be read, the change is checked against the Project record only.',
      planInput,
      async (input) => {
        const result = await projects.updatePlan(
          projectId,
          input.base_version,
          current,
          input.tasks.map(({ done_when: doneWhen, ...task }) => ({ ...task, doneWhen })),
        );
        return {
          version: result.version,
          tasks: result.tasks.map(({ id, state }) => ({ id, state })),
        };
      },
    ),
    define(
      'remember',
      'Add or replace one TEAM.md line. Never store secrets. Routing reads kind: harness, harness.',
      z.object({
        section: z.enum(['rules', 'decisions', 'routing']),
        text: text(300).describe(`For a rule or a decision: ${PROJECT_PROSE_GUIDE}`),
        replaces: bounded(300).optional(),
      }),
      async ({ section, text, replaces }) => {
        if (/[\r\n]/.test(text) || (replaces && /[\r\n]/.test(replaces)))
          throw new Error('Write one line; TEAM.md keeps one rule per line.');
        return projects.remember(projectId, section, text.trim(), replaces, current);
      },
    ),
    define(
      'pr_status',
      'Check the pull request on this task’s branch, its checks and review decision.',
      z.object({ task, worker }),
      async ({ task: id, worker: workerId }, record) => {
        const { task, plan } = await taskFor(record, id);
        const worker = select(task, workerId, (w) => !!w.branch)?.worker;
        const pr = await pullRequest(record, id, worker, true);
        if (worker && worker.pullRequestUrl !== pr.url)
          await projects.recordPullRequest(projectId, worker, plan.version, pr.url, current);
        return {
          task: id,
          number: pr.number,
          url: pr.url,
          state: pr.state.toLowerCase(),
          draft: pr.isDraft,
          headRefOid: pr.headRefOid,
          author: pr.author,
          checks: pr.counts,
          ...('failures' in pr && {
            failures: pr.failures,
            comments: pr.comments,
            reviews: pr.reviews,
            threads: pr.threads,
          }),
          review: pr.review.toLowerCase().replace('_', ' ') || 'none',
          mergeable: { MERGEABLE: 'yes', CONFLICTING: 'no', UNKNOWN: 'unknown' }[pr.mergeable],
        };
      },
    ),
    define(
      'set_wake',
      'Set a wake for a time, pull request change or harness limit reset. Use only the fields for that kind.',
      wakeInput,
      setWake,
    ),
    define(
      'ask_user',
      `Ask a decision only the user can make, with two to four options. Never ask whether to fix a confirmed bug, request secrets, or approve a worker gate. ${PROJECT_PROSE_GUIDE}`,
      z.object({
        question: text(300),
        options: z.array(text(60)).min(2).max(4),
        task: task.optional(),
      }),
      async ({ question, options, task: id }) => {
        const secretReminder =
          /\b(?:passwords?|passphrases?|secrets?|credentials?|api[ _-]?keys?|private keys?|(?:access |auth |bearer )tokens?|recovery codes?)\b/i;
        if ([question, ...options].some((line) => secretReminder.test(line)))
          throw new Error(
            'Do not ask for a secret in Project chat. Ask the user to configure it outside the chat.',
          );
        const { waitingId } = await projects.askQuestion(projectId, question, options, id, current);
        return { waiting_id: waitingId };
      },
    ),
    define(
      'close_question',
      'Close a question you asked once the user has answered it in chat, so its card leaves their screen.',
      z.object({ waiting_id: bounded(64) }),
      async ({ waiting_id: id }, record) => {
        if (!record.waiting.some((item) => item.id === id && item.kind === 'question'))
          throw new Error('No question of yours is open with that waiting_id. LEAD.md lists them.');
        await projects.settleWaiting(projectId, id);
        return { closed: id };
      },
    ),
    define(
      'notify_user',
      'Post a result, blocker or summary to Project chat. At most three per wake.',
      z.object({
        kind: z.enum(['result', 'blocker', 'summary']),
        text: text(1_200).describe(PROJECT_PROSE_GUIDE),
        task: task.optional(),
      }),
      async ({ kind, text, task: id }, record) => {
        if (id) await taskFor(record, id);
        if (port.updatesThisWake() >= 3)
          throw new Error("You've posted 3 updates in this wake; put the rest in your summary.");
        return { posted_at: new Date(port.postUpdate(kind, text, id)).toISOString() };
      },
    ),
  ];
}

export async function launchWorker(
  projects: ProjectService,
  projectId: string,
  start: LeadToolPort['startWorker'],
  {
    settings,
    reviewBase,
    title,
    previous,
    skipped,
    planVersion,
    baseVersion,
    checkCurrent,
    brief,
  }: {
    settings: Omit<Parameters<LeadToolPort['startWorker']>[0], 'reviewBase'>;
    /** Where a reviewer's new checkout starts; a queued one keeps the checkout it already has. */
    reviewBase?: string;
    title?: string;
    previous?: ProjectWorker;
    skipped?: ReadonlySet<string>;
    planVersion: string;
    baseVersion?: string;
    checkCurrent: () => void;
    brief: Brief;
  },
) {
  const { taskId, queue, workerId, label, ...queuedLaunch } = settings;
  const handoff = settings.moved && (await projects.readHandoff(projectId, taskId, workerId));
  let queuePosition: number | undefined;
  let settle: ((outcome: 'accepted' | 'refused' | 'unknown') => Promise<void>) | undefined;
  let result: Awaited<ReturnType<LeadToolPort['startWorker']>>;
  let startFailure: { error: unknown } | undefined;
  try {
    result = await start({ ...settings, reviewBase }, async (assignment) => {
      checkCurrent();
      const admission = await projects.admitWorker(projectId, taskId, {
        appSessionId: assignment.appSessionId,
        skipped,
        ports: assignment.ports ?? undefined,
        queuedLaunch: queue ? queuedLaunch : undefined,
        brief,
        baseVersion,
        planVersion,
        expectedWorker: previous,
        workerId,
        title,
        label,
        worktree: assignment.worktree,
        branch: assignment.branch,
        baseCommit: assignment.baseCommit,
        removeUnstartedWorktree: assignment.removeUnstartedWorktree,
        harness: settings.harness,
        model: settings.model,
        moved: settings.moved,
        checkCurrent,
      });
      settle = admission.settle;
      if (admission.state === 'queued') queuePosition = admission.position;
      checkCurrent();
      if (settings.moved)
        return [
          `You are continuing ${taskId} from another agent. Read HANDOFF.md, then run git status and the done-when check before you change anything.`,
          admission.brief,
          handoff && `HANDOFF.md:\n\n${handoff.content}`,
        ]
          .filter(Boolean)
          .join('\n\n');
      return settings.restart
        ? `You are continuing ${taskId}/${workerId}. Use read_team with file "handoff" to read any prior handoff, then run git status and the done-when check before you change anything.\n\n${admission.brief}`
        : admission.brief;
    });
  } catch (error) {
    startFailure = { error };
  }
  let outcome: 'accepted' | 'refused' | 'unknown' = 'refused';
  if (result === 'unknown') outcome = 'unknown';
  else if (result) outcome = 'accepted';
  try {
    await settle?.(outcome);
  } catch (error) {
    const problem = {
      accepted: `The start of ${taskId} was accepted, but its confirmation could not be saved.`,
      refused: `The start of ${taskId} was refused, but its reservation could not be withdrawn.`,
      unknown: `The worker for ${taskId} could not be stopped, and that could not be saved.`,
    }[outcome];
    throw new Error(`${problem} ${errorMessage(error)} Retry after storage recovers.`, {
      cause: error,
    });
  }
  if (startFailure) throw startFailure.error;
  if (result === 'unknown')
    throw new Error(unsettledStartText(taskId, workerId, title ?? previous?.title ?? brief.title));
  return result && settle ? { result, queuePosition } : undefined;
}

function briefWords(input: z.infer<typeof startInput>, record: RecordSnapshot, port: LeadToolPort) {
  if (
    input.may_touch.some((glob) =>
      /^(?:[\\/]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(glob.trim()),
    )
  )
    throw new Error('may_touch: use globs relative to the repository.');
  const words = input.your_words?.trim();
  if (
    words !== undefined &&
    (!words || !port.userMessages().some(({ text }) => text.includes(words)))
  )
    throw new Error(
      "your_words must be the user's own words from this chat, copied exactly. Leave it out to use the goal.",
    );
  return words ?? record.goal;
}

export function workerModel(
  provider: ProviderKind,
  info: Awaited<ReturnType<LeadToolPort['harness']>>,
  requested?: string,
) {
  const name = names[provider];
  if (!info.available)
    throw new Error(
      `${name} is ${info.reason ? `unavailable: ${info.reason}` : 'not installed or not signed in here.'} Ask route for another harness.`,
    );
  if (info.overLimit) {
    const until = info.resetAt === undefined ? '' : ` until ${localTime(info.resetAt)}`;
    throw new Error(
      `${name} is past its usage limit${until}. Ask route for another harness, or set_wake for the reset.`,
    );
  }
  if (requested === undefined || requested === info.defaultModel) return info.defaultModel;
  const model = catalogModel(info.models, requested);
  if (!model) {
    const offered = info.models.map(({ id }) => id).join(', ') || info.defaultModel;
    throw new Error(`${requested} is not a ${name} model here. Models: ${offered}.`);
  }
  return model.id;
}

/** The level a worker runs at. One its model does not list is refused, never swapped. */
function workerEffort(
  info: Awaited<ReturnType<LeadToolPort['harness']>>,
  model: string,
  asked: ReasoningEffort | undefined,
) {
  const row = info.available ? catalogModel(info.models, model) : undefined;
  const levels = row?.supportedReasoningEfforts;
  if (asked && levels && !levels.includes(asked))
    throw new Error(
      `${model} has no reasoning level ${asked}. ${
        levels.length ? `Its levels: ${levels.join(', ')}.` : 'It takes none, so leave effort out.'
      } If the user asked for ${asked}, tell them what you use instead.`,
    );
  return effortFor(row, asked);
}

function workerAnswer(input: z.infer<typeof answerInput>, request: Pending): Answer {
  if (request.kind === 'question') return questionAnswer(input, request.options);
  const { gate } = request;
  if (gate === 'unreadable')
    throw new Error(
      `DROIDEX can't read what ${input.task}'s harness is asking, so it waits for the user.`,
    );
  throw new Error(
    `This is a gated step (${gate.kind}: \`${gate.detail}\`). It waits for the user in Waiting on you.`,
  );
}

function questionAnswer({ option, text }: z.infer<typeof answerInput>, options: string[]): Answer {
  if (option !== undefined && text !== undefined)
    throw new Error('This is a question; give option or text, not both.');
  if (option !== undefined) {
    if (!options.includes(option))
      throw new Error(
        `"${option}" is not one of the options: ${options.join(', ')}. Use text for another answer.`,
      );
    return { option };
  }
  if (text === undefined) throw new Error('This is a question; give option or text.');
  return { text };
}

function pendingRequests(
  task: ProjectWorker | undefined,
  worker: Worker | undefined,
): readonly Pending[] {
  const pending = worker?.pending ?? [];
  return task?.pendingQuestion && task.state !== 'done'
    ? [{ kind: 'question', ...task.pendingQuestion }, ...pending]
    : pending;
}

/** Why HANDOFF.md is behind the worktree, or null when it is current. */
export function staleReason(
  updatedAt: number | undefined,
  changes: WorktreeChanges | undefined,
): string | null {
  if (updatedAt === undefined) return 'HANDOFF.md is missing.';
  if (!changes) return 'Worktree could not be checked against HANDOFF.md.';
  if (changes.lastCommitAt !== undefined && changes.lastCommitAt > updatedAt)
    return 'The last commit is newer than HANDOFF.md.';
  if (changes.lastUncommittedChangeAt !== undefined && changes.lastUncommittedChangeAt > updatedAt)
    return 'An uncommitted change is newer than HANDOFF.md.';
  return null;
}

function isoTime(time?: number) {
  return time === undefined ? null : new Date(time).toISOString();
}

function timeWake(
  at: number,
  note: string,
  kind: 'time' | 'limit-reset',
  now = Date.now(),
): WakeRequest {
  const delay = at - now;
  if (kind === 'time' && delay < 5 * 60_000) throw new Error(tooSoon);
  if (delay <= 0) throw new Error('The wake must be in the future.');
  return { kind: 'time', at, note };
}

function isRunning(task: ProjectWorker, worker: Worker | undefined) {
  return (
    (task.resumeState ?? task.state) === 'working' &&
    worker !== undefined &&
    worker.activity !== 'stopped'
  );
}

function canMessage(worker: ProjectWorker) {
  return worker.appSessionId !== undefined && (worker.resumeState ?? worker.state) === 'working';
}

function wakeTime(value: string) {
  const local = /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(value);
  const iso = local ? value.replace(' ', 'T') : value;
  const time = Date.parse(iso);
  if (
    !z.string().datetime({ offset: true, local: true }).safeParse(iso).success ||
    !Number.isFinite(time)
  )
    throw new Error('at: use ISO 8601 or local YYYY-MM-DD HH:MM.');
  return time;
}
