import { randomUUID } from 'node:crypto';
import type { DroidTool } from '@factory/droid-sdk/node';
import {
  DROID_PROFILES,
  PROVIDER_KINDS,
  type DroidProfile,
  type ProjectTaskState,
  type ProviderKind,
} from '@droidex/protocol';
import { z } from 'zod';

import { enabledDroidProfiles } from '../droidProfiles.js';
import { renderBrief, type Plan } from './formats.js';
import type { ProjectService } from './ProjectService.js';
import type { LEAD_TOOL_NAMES } from './projectMcpPolicy.js';
import type { ProjectRecord, ProjectTask, ProjectWaiting, ProjectWake } from './types.js';

const LIMIT = 3;
const names: Record<ProviderKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  droid: 'Droid',
  opencode: 'OpenCode',
  devin: 'Devin',
};

type Pending = { requestId: string; summary: string } & (
  | { kind: 'permission'; gate: 'none' | 'unreadable' | { kind: string; detail: string } }
  | { kind: 'question'; options: string[] }
);

interface Worker {
  harness: ProviderKind;
  model: string;
  branch: string;
  worktree: string;
  ports?: string;
  queuePosition?: number;
  activity: 'busy' | 'idle' | 'stopped';
  pending: readonly Pending[];
  lastReport?: string;
  handoffUpdatedAt?: number;
  handoffStale: boolean;
}

type Assignment = { worktree: string; branch: string; ports: string | null } & (
  | { state: 'working'; appSessionId: string }
  | { state: 'queued'; queuePosition: number }
);

type Answer =
  | { decision: 'allow' }
  | { decision: 'deny'; text?: string }
  | { option: string }
  | { text: string };

interface PullRequest {
  number: number;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | '';
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  statusCheckRollup: (
    | { name: string; status: string; conclusion: string | null }
    | { context: string; state: string }
  )[];
}

/** Bound to the launching Project and lead generation, never to a model-supplied session. */
export interface LeadToolPort {
  isCurrent(): boolean;
  userMessages(): readonly { id: string; text: string }[];
  harness(
    provider: ProviderKind,
    profile?: DroidProfile,
  ): Promise<
    {
      resetAt?: number;
      overLimit: boolean;
    } & (
      | { available: false }
      | { available: true; models: readonly string[]; defaultModel: string }
    )
  >;
  worker(taskId: string, appSessionId?: string): Worker | undefined;
  /** Reserve only this task's workspace. Bind before the first turn or queue admission;
   * a rejected bind withdraws the reservation. The returned text is the first message. */
  startWorker(
    input: {
      taskId: string;
      harness: ProviderKind;
      profile?: DroidProfile;
      model: string;
      effort?: 'low' | 'medium' | 'high';
      restart: boolean;
      queue: boolean;
    },
    bind: (assignment: Assignment) => Promise<string>,
  ): Promise<Assignment>;
  messageWorker(appSessionId: string, message: string): Promise<'now' | 'next-turn'>;
  answeredRequest(
    appSessionId: string,
    requestId: string,
  ): { by: 'user' | 'lead'; at: number } | undefined;
  answerWorker(appSessionId: string, requestId: string, answer: Answer): Promise<void>;
  interruptWorker(appSessionId: string, mode: 'turn' | 'end', reason: string): Promise<void>;
  viewPullRequest(
    cwd: string,
    branch: string,
  ): Promise<PullRequest | 'no-gh' | 'signed-out' | 'no-pr'>;
  setWake(wake: ProjectWake): Promise<void>;
  showQuestion(item: ProjectWaiting, previousState?: ProjectTaskState): void;
  updatesThisWake(): number;
  postUpdate(kind: 'result' | 'blocker' | 'summary', text: string, taskId?: string): number;
}

const task = z
  .string()
  .max(3)
  .regex(/^T[1-9][0-9]?$/, 'Use a task id from T1 to T99.');
const text = (max: number) => z.string().min(1).max(max).regex(/\S/, 'Give non-blank text.');
const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^(?=.*\S)[^\r\n]+$/, 'Write one line.');
const harness = z.enum(PROVIDER_KINDS);
const startInput = z.object({
  task,
  model: z.string().max(80).optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
  profile: z.enum(['main', ...DROID_PROFILES]).optional(),
  task_text: text(600),
  context: z.string().max(800).optional(),
  already_decided: z.string().max(800).optional(),
  may_touch: z.array(line(200)).max(20).describe('Globs relative to the repository.'),
  your_words: z
    .string()
    .max(4_000)
    .optional()
    .describe('Exact excerpt of one user message on this goal. Omit for the goal.'),
});
const answerInput = z.object({
  task,
  request_id: z.string().max(64),
  decision: z.enum(['allow', 'deny']).optional(),
  option: z.string().max(200).optional(),
  text: z.string().max(2_000).optional(),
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
          title: line(80),
          owner: text(40),
          harness,
          order: z.number().int().min(1).max(6),
          reviews: task.optional(),
          done_when: text(300),
          assumptions: z.array(line(200)).max(10),
        })
        .strict(),
    )
    .min(2)
    .max(6),
});
const wakeInput = z.object({
  kind: z.enum(['time', 'pull-request', 'limit-reset']),
  at: z.string().max(64).optional().describe('ISO 8601 or local YYYY-MM-DD HH:MM.'),
  in_minutes: z.number().int().min(5).max(1_440).optional(),
  task: task.optional(),
  harness: harness.optional(),
  note: text(200),
});

const tooSoon = 'Pick a time at least 5 minutes from now.';
const tooLate = "Wakes can be at most 24 hours ahead. Set a later one when you're next woken.";

export function projectToolFailure(error: z.ZodError, input: unknown): string {
  const issue = error.issues[0];
  const field = issue.path.join('.') || 'input';
  if (issue.code === 'unrecognized_keys') return `${issue.keys[0]}: omit this field.`;
  if (issue.path[0] === 'in_minutes') {
    if (issue.code === 'too_small') return tooSoon;
    if (issue.code === 'too_big') return tooLate;
  }
  if (issue.code === 'too_big' && issue.type === 'string') {
    const max = Number(issue.maximum).toLocaleString('en-US');
    let value = input;
    for (const key of issue.path) {
      if (!value || typeof value !== 'object') break;
      value = Object.getOwnPropertyDescriptor(value, key)?.value;
    }
    if (typeof value === 'string')
      return `${field}: ${value.length.toLocaleString('en-US')} characters; the limit is ${max}.`;
  }
  return `${field}: ${issue.message}`;
}

type RecordSnapshot = Readonly<ProjectRecord>;
type LeadToolName = (typeof LEAD_TOOL_NAMES)[number];

export function leadTools(projectId: string, projects: ProjectService, port: LeadToolPort) {
  // Calls from one turn can arrive together. In particular, two starts must
  // not both take the third slot. Never hold the store lock over a launch.
  let pending = Promise.resolve();
  function current(expected?: RecordSnapshot) {
    const record = projects.leadRecord(projectId);
    if (!port.isCurrent()) throw new Error('This lead session is no longer active.');
    if (expected && record !== expected)
      throw new Error('This Project changed. Check list_agents and try again.');
    return record;
  }

  function define<S extends z.ZodRawShape>(
    name: LeadToolName,
    description: string,
    schema: z.ZodObject<S>,
    run: (input: z.infer<z.ZodObject<S>>, record: RecordSnapshot) => Promise<object>,
  ): DroidTool {
    // SDK tool() parses and strips fields before the handler can return a refusal.
    return {
      name,
      description,
      inputSchema: schema.shape,
      handler(raw) {
        const call = pending.then(async () => {
          try {
            const record = current();
            const input = schema.strict().parse(raw);
            const result = await run(input, record);
            return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
          } catch (error) {
            const message =
              error instanceof z.ZodError ? projectToolFailure(error, raw) : errorMessage(error);
            return { isError: true, content: [{ type: 'text' as const, text: message }] };
          }
        });
        pending = call.then(() => undefined);
        return call;
      },
    };
  }

  async function planFor(record: RecordSnapshot) {
    const plan = await projects.readPlan(projectId);
    current(record);
    return plan;
  }

  async function taskFor(record: RecordSnapshot, id: string) {
    const plan = await planFor(record);
    if (!plan) throw new Error('There is no PLAN.md yet. Write it with update_plan first.');
    const spec = plan.tasks.find((entry) => entry.id === id);
    if (!spec) throw new Error(`${id} is not in PLAN.md. Add it with update_plan first.`);
    const task = record.tasks.find((entry) => entry.id === id);
    if (!task) throw new Error(`${id} was added by hand. Save the plan with update_plan first.`);
    return { plan, spec, task, worker: port.worker(id, task.workerAppSessionId) };
  }

  function checkAdmission(record: RecordSnapshot, target: Awaited<ReturnType<typeof taskFor>>) {
    const { plan, task, worker, spec } = target;
    const { id, harness } = spec;
    if (task.state === 'done')
      throw new Error(`${id} is done. Add a new task with update_plan to do more.`);
    if (
      task.state === 'waiting on you' ||
      record.waiting.some((item) => item.taskId === id && item.kind === 'question')
    )
      throw new Error(`${id} is waiting on your question to the user. Start it after the answer.`);
    const queued = worker?.queuePosition !== undefined;
    if (task.state === 'working' || queued) {
      const state = queued ? 'queued' : 'working';
      throw new Error(
        `${id} already has a worker (${names[worker?.harness ?? harness]}, ${state}). Steer it with message_agent.`,
      );
    }
    const earlier = plan.tasks.find(
      (other) =>
        other.order < spec.order &&
        !record.tasks.some((t) => t.id === other.id && t.state === 'done'),
    );
    if (earlier)
      throw new Error(
        `${id} has order ${String(spec.order)}, and ${earlier.id} (order ${String(earlier.order)}) is not done yet.`,
      );
    if (worker && worker.harness !== harness)
      throw new Error(
        `${id} last ran on ${names[worker.harness]}. Moving it to ${names[harness]} needs the user's tap: use move_task.`,
      );
  }

  function checkReview(record: RecordSnapshot, plan: Plan, spec: Plan['tasks'][number]) {
    for (const other of plan.tasks) {
      if (other.id !== spec.reviews && other.reviews !== spec.id) continue;
      const previous = record.tasks.find((t) => t.id === other.id);
      if (port.worker(other.id, previous?.workerAppSessionId)?.harness === spec.harness)
        throw new Error(
          `${spec.id} and ${other.id} need different harnesses for review. Use update_plan.`,
        );
    }
  }

  async function start(input: z.infer<typeof startInput>, record: RecordSnapshot) {
    const { task: id, effort } = input;
    const target = await taskFor(record, id);
    const { plan, task, spec } = target;
    const provider = spec.harness;
    checkAdmission(record, target);
    if (task.state === 'paused' && !target.worker)
      throw new Error(
        `${id}'s previous workspace is unavailable. Check the worker before restarting it.`,
      );
    checkReview(record, plan, spec);
    const words = briefWords(input, record, port);
    if (input.profile && provider !== 'droid') throw new Error('profile: only Droid has profiles.');
    const profile = input.profile === 'main' ? undefined : input.profile;
    if (profile && !enabledDroidProfiles().includes(profile))
      throw new Error('profile: choose main or an enabled Droid profile.');
    const info = await port.harness(provider, profile);
    current(record);
    const model = workerModel(provider, info, input.model);
    const path = `tasks/${id}/BRIEF.md`;
    const baseVersion = await projects.briefVersion(projectId, id);
    current(record);
    const queue = runningCount(record, port) >= LIMIT;
    const restart = task.state === 'paused';
    const result = await port.startWorker(
      {
        taskId: id,
        harness: provider,
        model,
        profile,
        queue,
        restart,
        effort: provider === 'droid' || provider === 'opencode' ? undefined : effort,
      },
      async (assignment) => {
        current(record);
        if (queue && assignment.state !== 'queued')
          throw new Error('Three workers are already running.');
        checkWorkspace(record, port, task, assignment);
        const brief = renderBrief({
          taskId: id,
          title: spec.title,
          fields: {
            goal: record.goal,
            'your words': words,
            task: input.task_text,
            'done when': spec.doneWhen,
            context: input.context?.trim() ? input.context : 'none',
            'already decided': input.already_decided?.trim() ? input.already_decided : 'none',
            'may touch': input.may_touch.map((glob) => `- ${glob}`).join('\n') || 'none',
            ports: assignment.ports ?? undefined,
            'needs a yes': 'merge to main, deploy, delete, spend, send outside, change goal',
            'when done': 'Write HANDOFF.md and report to the lead.',
          },
        });
        const tasks =
          assignment.state === 'working'
            ? replaceTask(record, task, {
                state: 'working',
                workerAppSessionId: assignment.appSessionId,
              })
            : record.tasks;
        await projects.saveLeadState(
          record,
          { tasks },
          { path, content: brief, baseVersion, planVersion: plan.version },
        );
        return restart
          ? `You are continuing ${id}. Read HANDOFF.md, then run git status and the done-when check before you change anything.\n\n${brief}`
          : brief;
      },
    );
    return {
      task: id,
      state: result.state,
      harness: provider,
      model,
      worktree: result.worktree,
      branch: result.branch,
      ports: result.ports,
      brief_path: path,
      ...(result.state === 'working'
        ? { app_session_id: result.appSessionId }
        : { queue_position: result.queuePosition }),
    };
  }

  async function answer(input: z.infer<typeof answerInput>, record: RecordSnapshot) {
    const { task: id, request_id: requestId } = input;
    const { task, worker } = await taskFor(record, id);
    const session = task.workerAppSessionId;
    const request = worker?.pending.find((item) => item.requestId === requestId);
    if (!session || !request || !isRunning(task, worker)) {
      const prior = session && port.answeredRequest(session, requestId);
      if (prior) {
        const minutes = Math.floor((Date.now() - prior.at) / 60_000);
        const ago =
          minutes < 1 ? 'just now' : `${String(minutes)} minute${minutes === 1 ? '' : 's'} ago`;
        throw new Error(`That request was already answered by the ${prior.by} ${ago}.`);
      }
      throw new Error(`${id} has no request ${requestId}.`);
    }
    const reply = workerAnswer(input, request);
    if (record.waiting.some((item) => item.id === requestId))
      throw new Error(`${id} has no request ${requestId}.`);
    await port.answerWorker(session, requestId, reply);
    return { task: id, request_id: requestId, kind: request.kind, answered_by: 'lead' };
  }

  async function pullRequest(record: RecordSnapshot, id: string, worker: Worker | undefined) {
    if (!worker) throw new Error(`${id} has no branch yet. Start it with start_agent.`);
    const pr = await port.viewPullRequest(record.cwd, worker.branch);
    current(record);
    if (pr === 'no-gh')
      throw new Error(
        'GitHub CLI (gh) was not found on this computer. Ask the user to install it and sign in.',
      );
    if (pr === 'signed-out')
      throw new Error('gh is not signed in. Ask the user to run gh auth login.');
    if (pr === 'no-pr') throw new Error(`${id}'s branch ${worker.branch} has no pull request yet.`);
    return pr;
  }

  async function timedWake(
    input: z.infer<typeof wakeInput>,
    record: RecordSnapshot,
  ): Promise<ProjectWake> {
    const { kind, harness, at, in_minutes: minutes, note } = input;
    if (kind === 'limit-reset') {
      if (!harness || input.task || at !== undefined || minutes !== undefined)
        throw new Error('harness: give just the harness and note for a limit-reset wake.');
      const { resetAt } = await port.harness(harness);
      current(record);
      if (!resetAt)
        throw new Error(
          `${names[harness]} reports no usage, so there is no reset time. Set a time wake instead.`,
        );
      return timeWake(resetAt + 60_000, `${names[harness]} limit reset: ${note}`, Date.now());
    }
    if (input.task || harness || (at === undefined) === (minutes === undefined))
      throw new Error('at: give either at or in_minutes and a note for a time wake.');
    const now = Date.now();
    return timeWake(minutes === undefined ? wakeTime(at ?? '') : now + minutes * 60_000, note, now);
  }

  async function setWake(input: z.infer<typeof wakeInput>, record: RecordSnapshot) {
    const { kind, at, in_minutes: minutes, harness, task: id, note } = input;
    let wake: ProjectWake;
    if (kind === 'pull-request') {
      if (!id || at !== undefined || minutes !== undefined || harness)
        throw new Error('task: give just the task and note for a pull-request wake.');
      const { task, worker } = await taskFor(record, id);
      const url = task.pullRequestUrl ?? (await pullRequest(record, id, worker)).url;
      const prior = record.wakes.find(
        (entry) => entry.kind === 'pull-request' && entry.url === url,
      );
      wake = { kind, id: prior?.id ?? randomUUID(), url, note };
    } else wake = await timedWake(input, record);
    current(record);
    if (record.wakes.length >= 5 && !record.wakes.some((entry) => entry.id === wake.id))
      throw new Error('This Project already has 5 wakes set. They clear when they fire.');
    await port.setWake(wake);
    return {
      wake_id: wake.id,
      kind,
      at: wake.kind === 'time' ? new Date(wake.at).toISOString() : null,
      url: wake.kind === 'pull-request' ? wake.url : null,
    };
  }

  return [
    define(
      'start_agent',
      'Start one task on its PLAN.md harness, or queue it when three workers are running.',
      startInput,
      start,
    ),
    define(
      'message_agent',
      'Send direction as lead, or forward one whole user message unchanged.',
      z.object({ task, sender: z.enum(['lead', 'user']), text: text(4_000) }),
      async ({ task: id, sender, text }, record) => {
        const { task, worker } = await taskFor(record, id);
        if (worker?.queuePosition)
          throw new Error(
            `${id} is queued behind 3 running workers. Change its brief by starting it later.`,
          );
        if (!task.workerAppSessionId || !isRunning(task, worker))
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
          if (/^(?:Forwarded from project chat|From the lead:)/i.test(text.trimStart()))
            throw new Error(
              'Start with your own words; DROIDEX adds the forwarded caption itself.',
            );
          message = `From the lead:\n\n${text}`;
        }
        const delivered = await port.messageWorker(task.workerAppSessionId, message);
        return { task: id, sender, delivered };
      },
    ),
    define(
      'answer_agent',
      'Answer one pending worker question or allow once or deny a readable, ungated permission.',
      answerInput,
      answer,
    ),
    define(
      'interrupt_agent',
      'Stop the current turn, or end the worker and keep its worktree for a restart.',
      z.object({ task, mode: z.enum(['turn', 'end']), reason: text(300) }),
      async ({ task: id, mode, reason }, record) => {
        const { task, worker } = await taskFor(record, id);
        if (!task.workerAppSessionId || !isRunning(task, worker))
          throw new Error(`${id} has no running worker.`);
        if (mode === 'turn' && worker?.activity === 'idle')
          throw new Error(
            `${id} is idle; there is no turn to stop. Send it a message, or use mode "end".`,
          );
        await port.interruptWorker(task.workerAppSessionId, mode, reason);
        if (mode === 'end') {
          current(record);
          await projects.saveLeadState(record, {
            tasks: replaceTask(record, task, { state: 'paused' }),
          });
        }
        return { task: id, mode, state: mode === 'end' ? 'paused' : task.state };
      },
    ),
    define(
      'list_agents',
      'Read the plan version, worker states, pending requests and latest report lines.',
      z.object({}),
      async (_, record) => {
        const plan = await planFor(record);
        const workers =
          plan?.tasks.map(({ id, title, harness }) => {
            const task = record.tasks.find((t) => t.id === id);
            const worker = port.worker(id, task?.workerAppSessionId);
            return {
              task: id,
              title,
              harness,
              ...workerDetails(worker),
              state: worker?.queuePosition ? 'queued' : (task?.state ?? 'planned'),
              app_session_id: task?.workerAppSessionId ?? null,
              pull_request: task?.pullRequestUrl ?? null,
            };
          }) ?? [];
        return {
          plan_version: plan?.version ?? null,
          running: runningCount(record, port),
          limit: LIMIT,
          workers,
        };
      },
    ),
    define(
      'update_plan',
      'Replace PLAN.md with two to six tasks. After the first plan, use base_version from list_agents.',
      planInput,
      async (input) => {
        const result = await projects.updatePlan(
          projectId,
          input.base_version,
          (record, previous) => {
            current(record);
            return revisedTasks(input.tasks, record, previous, port);
          },
        );
        return {
          version: result.version,
          tasks: result.tasks.map(({ id, workerAppSessionId, state }) => ({
            id,
            state: port.worker(id, workerAppSessionId)?.queuePosition ? 'queued' : state,
          })),
        };
      },
    ),
    define(
      'remember',
      'Add or replace one TEAM.md line. Routing reads kind: harness, harness.',
      z.object({
        section: z.enum(['rules', 'decisions', 'routing']),
        text: text(300),
        replaces: z.string().max(300).optional(),
      }),
      async ({ section, text, replaces }) => {
        if (/[\r\n]/.test(text) || (replaces && /[\r\n]/.test(replaces)))
          throw new Error('Write one line; TEAM.md keeps one rule per line.');
        return projects.remember(projectId, section, text.trim(), replaces);
      },
    ),
    define(
      'pr_status',
      'Check the pull request on this task’s branch, its checks and review decision.',
      z.object({ task }),
      async ({ task: id }, record) => {
        const { task, worker } = await taskFor(record, id);
        const pr = await pullRequest(record, id, worker);
        if (task.pullRequestUrl !== pr.url)
          await projects.saveLeadState(record, {
            tasks: replaceTask(record, task, { pullRequestUrl: pr.url }),
          });
        return status(id, pr);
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
      'Ask a decision with two to four options. Never request secrets or approve a worker gate.',
      z.object({
        question: text(300),
        options: z.array(text(60)).min(2).max(4),
        task: task.optional(),
      }),
      async ({ question, options, task: id }, record) => {
        const task = id ? (await taskFor(record, id)).task : undefined;
        const open = record.waiting.filter((item) => item.kind === 'question');
        const same = open.find((item) => item.taskId === id && item.text === question);
        if (same) return { waiting_id: same.id };
        if (open.length >= 5)
          throw new Error(
            '5 questions already wait on the user. Wait for answers before asking more.',
          );
        if (
          [question, ...options].some((line) =>
            /\b(?:passwords?|passphrases?|secrets?|credentials?|api[ _-]?keys?|private keys?|(?:access |auth |bearer )?tokens?|recovery codes?)\b/i.test(
              line,
            ),
          )
        )
          throw new Error(
            'Do not ask for a secret in Project chat. Ask the user to configure it outside the chat.',
          );
        const item: ProjectWaiting = {
          id: randomUUID(),
          kind: 'question',
          taskId: id,
          text: question,
          options,
          createdAt: Date.now(),
        };
        const tasks = task ? replaceTask(record, task, { state: 'waiting on you' }) : record.tasks;
        await projects.saveLeadState(record, { tasks, waiting: [...record.waiting, item] });
        port.showQuestion(item, task?.state);
        return { waiting_id: item.id };
      },
    ),
    define(
      'notify_user',
      'Post a result, blocker or summary to Project chat. At most three per wake.',
      z.object({
        kind: z.enum(['result', 'blocker', 'summary']),
        text: text(1_200),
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

function checkWorkspace(
  record: RecordSnapshot,
  port: LeadToolPort,
  task: ProjectTask,
  assignment: Assignment,
) {
  if (
    assignment.state === 'working' &&
    (assignment.appSessionId === record.lead.appSessionId ||
      record.tasks.some(
        (other) => other.id !== task.id && other.workerAppSessionId === assignment.appSessionId,
      ))
  )
    throw new Error(`${task.id} needs a worker session of its own.`);
  for (const other of record.tasks) {
    const worker = port.worker(other.id, other.workerAppSessionId);
    if (!worker) continue;
    if (other.id !== task.id && worker.worktree === assignment.worktree)
      throw new Error(
        `${other.id} already uses this worktree. Start ${task.id} in its own worktree.`,
      );
    if (
      other.id === task.id &&
      task.state === 'paused' &&
      (worker.worktree !== assignment.worktree || worker.branch !== assignment.branch)
    )
      throw new Error(`${task.id} must restart in its own worktree on ${worker.branch}.`);
  }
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

function workerModel(
  provider: ProviderKind,
  info: Awaited<ReturnType<LeadToolPort['harness']>>,
  requested?: string,
) {
  const name = names[provider];
  if (!info.available)
    throw new Error(
      `${name} is not installed or not signed in here. Ask route for another harness.`,
    );
  if (info.overLimit) {
    const until = info.resetAt ? ` until ${localTime(info.resetAt)}` : '';
    throw new Error(
      `${name} is past its usage limit${until}. Ask route for another harness, or set_wake for the reset.`,
    );
  }
  const model = requested ?? info.defaultModel;
  if (!info.models.includes(model))
    throw new Error(`${model} is not a ${name} model here. Models: ${info.models.join(', ')}.`);
  return model;
}

function workerAnswer(input: z.infer<typeof answerInput>, request: Pending): Answer {
  const { task: id, decision, option, text } = input;
  if (request.kind === 'permission') {
    if (request.gate === 'unreadable')
      throw new Error(
        `DROIDEX can't read what ${id}'s harness is asking, so it waits for the user.`,
      );
    if (request.gate !== 'none')
      throw new Error(
        `This is a gated step (${request.gate.kind}: \`${request.gate.detail}\`). It waits for the user in Waiting on you.`,
      );
    if (!decision) throw new Error('This is a permission request; give decision allow or deny.');
    if (option !== undefined || (text !== undefined && decision === 'allow'))
      throw new Error(
        'Give only decision for a permission request, with an optional note in text for deny.',
      );
    return decision === 'allow' ? { decision } : { decision, text };
  }
  return questionAnswer(input, request.options);
}

function questionAnswer(
  { decision, option, text }: z.infer<typeof answerInput>,
  options: string[],
): Answer {
  if (decision !== undefined || (option !== undefined && text !== undefined))
    throw new Error('This is a question; give option or text, not both.');
  if (option !== undefined) {
    if (!options.includes(option))
      throw new Error(
        `"${option}" is not one of the options: ${options.join(', ')}. Use text for another answer.`,
      );
    return { option };
  }
  if (!text?.trim()) throw new Error('This is a question; give option or text.');
  return { text };
}

function workerDetails(worker: Worker | undefined) {
  return {
    model: worker?.model ?? null,
    queue_position: worker?.queuePosition ?? null,
    pending:
      worker?.pending.slice(0, 5).map((request) => ({
        request_id: request.requestId,
        kind: request.kind,
        summary: request.summary.slice(0, 200),
        gated: request.kind === 'permission' && request.gate !== 'none',
      })) ?? [],
    last_report: worker?.lastReport?.split(/\r?\n/, 1)[0] ?? null,
    handoff_updated_at: isoTime(worker?.handoffUpdatedAt),
    handoff_stale: worker?.handoffStale ?? true,
    ports: worker?.ports ?? null,
  };
}

function isoTime(time?: number) {
  return time === undefined ? null : new Date(time).toISOString();
}

function timeWake(at: number, note: string, now: number): ProjectWake {
  const delay = at - now;
  if (delay < 5 * 60_000) throw new Error(tooSoon);
  if (delay > 24 * 3_600_000) throw new Error(tooLate);
  return { id: randomUUID(), kind: 'time', at, note };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isRunning(task: ProjectTask, worker: Worker | undefined) {
  return (
    (task.state === 'working' || task.state === 'waiting on you') &&
    worker !== undefined &&
    worker.activity !== 'stopped'
  );
}

function runningCount(record: RecordSnapshot, port: LeadToolPort) {
  return record.tasks.filter(
    (task) =>
      task.state === 'working' || isRunning(task, port.worker(task.id, task.workerAppSessionId)),
  ).length;
}

function replaceTask(
  record: RecordSnapshot,
  task: ProjectTask,
  patch: Partial<Omit<ProjectTask, 'id'>>,
) {
  return record.tasks.map((entry) => (entry === task ? { ...entry, ...patch } : entry));
}

function hasRun(task: ProjectTask, worker: Worker | undefined) {
  return (
    worker !== undefined ||
    task.workerAppSessionId !== undefined ||
    ['working', 'paused', 'done'].includes(task.state)
  );
}

function revisedTasks(
  tasks: z.infer<typeof planInput>['tasks'],
  record: RecordSnapshot,
  previous: Plan | undefined,
  port: LeadToolPort,
): Plan['tasks'] {
  for (const task of record.tasks) {
    const worker = port.worker(task.id, task.workerAppSessionId);
    const started = hasRun(task, worker);
    const next = tasks.find((entry) => entry.id === task.id);
    if (!next) {
      if (task.state !== 'planned' || started)
        throw new Error(`${task.id} has a worker or is done, so it stays in the plan.`);
      continue;
    }
    const old = previous?.tasks.find((entry) => entry.id === task.id);
    const last = worker?.harness ?? old?.harness;
    if (started && last && next.harness !== last)
      throw new Error(
        `${task.id} has run on ${names[last]}. Changing its harness needs the user's tap: use move_task.`,
      );
    if (task.state === 'done' && next.done_when !== old?.doneWhen)
      throw new Error(`${task.id} is done; its done-when stays as it was.`);
  }
  return tasks.map(({ done_when: doneWhen, ...task }) => ({ ...task, doneWhen }));
}

function status(task: string, pr: PullRequest) {
  const checks = { passed: 0, failed: 0, pending: 0, failing: new Array<string>() };
  for (const check of pr.statusCheckRollup) {
    const outcome = 'state' in check ? check.state : check.conclusion;
    if (!outcome || outcome === 'PENDING' || outcome === 'EXPECTED') checks.pending++;
    else if (['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(outcome)) checks.passed++;
    else {
      checks.failed++;
      if (checks.failing.length < 10)
        checks.failing.push('name' in check ? check.name : check.context);
    }
  }
  return {
    task,
    number: pr.number,
    url: pr.url,
    state: pr.state.toLowerCase(),
    draft: pr.isDraft,
    checks,
    review: pr.reviewDecision.toLowerCase().replace('_', ' ') || 'none',
    mergeable: { MERGEABLE: 'yes', CONFLICTING: 'no', UNKNOWN: 'unknown' }[pr.mergeable],
  };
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

function localTime(at: number) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString('en-US', {
    ...(!today && { month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}
