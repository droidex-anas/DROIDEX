import type { DroidTool } from '@factory/droid-sdk/node';
import {
  DROID_PROFILES,
  PROVIDER_KINDS,
  type DroidProfile,
  type ProviderKind,
} from '@droidex/protocol';
import { z } from 'zod';

import { enabledDroidProfiles } from '../droidProfiles.js';
import { parsePlan, renderBrief, type Plan } from './formats.js';
import type { PullRequestPort } from './pullRequests.js';
import {
  MAX_WAKE_MINUTES,
  WAKE_TOO_LATE,
  workerSlots,
  type ProjectService,
} from './ProjectService.js';
import type { LEAD_TOOL_NAMES } from './projectMcpPolicy.js';
import type { ProjectRecord, ProjectTask, ProjectWaiting, WakeRequest } from './types.js';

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
  activity: 'busy' | 'idle' | 'stopped';
  pending: readonly Pending[];
  lastReport?: string;
  handoffUpdatedAt?: number;
  handoffStale: boolean;
}

interface Assignment {
  worktree: string;
  branch: string;
  ports: string | null;
  appSessionId?: string;
}

type Answer =
  | { decision: 'allow' }
  | { decision: 'deny'; text?: string }
  | { option: string }
  | { text: string };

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
  /** Bind before the first turn, without a session id for a queued workspace.
   * A rejected bind withdraws the reservation. Restarts reuse the task's workspace. */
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
  ): Promise<Assignment | null | undefined>;
  messageWorker(appSessionId: string, message: string): Promise<'now' | 'next-turn'>;
  answeredRequest(
    appSessionId: string,
    requestId: string,
  ): { by: 'user' | 'lead'; at: number } | undefined;
  answerWorker(appSessionId: string, requestId: string, answer: Answer): Promise<void>;
  interruptWorker(appSessionId: string, mode: 'turn' | 'end', reason: string): Promise<void>;
  showQuestion(item: ProjectWaiting): void;
  updatesThisWake(): number;
  postUpdate(kind: 'result' | 'blocker' | 'summary', text: string, taskId?: string): number;
}

const task = z
  .string()
  .max(3)
  .regex(/^T[1-9][0-9]?$/, 'Use a task id from T1 to T99.');
// Unlike Zod's max (UTF-16 units), a Unicode pattern counts JSON Schema characters.
const bounded = (max: number) =>
  z
    .string()
    .regex(
      new RegExp(`^[\\s\\S]{0,${String(max)}}$`, 'u'),
      `the limit is ${max.toLocaleString('en-US')}.`,
    );
const text = (max: number) =>
  bounded(max)
    .min(1)
    .refine((value) => /\S/.test(value), 'Give non-blank text.');
const line = (max: number) =>
  bounded(max)
    .min(1)
    .refine((value) => /^(?=.*\S)[^\r\n]+$/.test(value), 'Write one line.');
const harness = z.enum(PROVIDER_KINDS);
const startInput = z.object({
  task,
  model: bounded(80).optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
  profile: z.enum(['main', ...DROID_PROFILES]).optional(),
  task_text: text(600),
  context: bounded(800).optional(),
  already_decided: bounded(800).optional(),
  may_touch: z.array(line(200)).max(20).describe('Globs relative to the repository.'),
  your_words: bounded(4_000)
    .optional()
    .describe('Exact excerpt of one user message on this goal. Omit for the goal.'),
});
const answerInput = z.object({
  task,
  request_id: bounded(64),
  decision: z.enum(['allow', 'deny']).optional(),
  option: bounded(200).optional(),
  text: bounded(2_000).optional(),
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
  at: bounded(64).optional().describe('ISO 8601 or local YYYY-MM-DD HH:MM.'),
  in_minutes: z.number().int().min(5).max(MAX_WAKE_MINUTES).optional(),
  task: task.optional(),
  harness: harness.optional(),
  note: text(200),
});

const tooSoon = 'Pick a time at least 5 minutes from now.';

function projectToolFailure(error: z.ZodError, input: unknown): string {
  const issue = error.issues[0];
  const field = issue.path.join('.') || 'input';
  if (issue.code === 'unrecognized_keys') return `${issue.keys[0]}: omit this field.`;
  if (issue.path[0] === 'in_minutes') {
    if (issue.code === 'too_small') return tooSoon;
    if (issue.code === 'too_big') return WAKE_TOO_LATE;
  }
  if (
    issue.code === 'invalid_string' &&
    issue.validation === 'regex' &&
    issue.message.startsWith('the limit is ')
  ) {
    let value = input;
    for (const key of issue.path) {
      if (!value || typeof value !== 'object') break;
      value = Object.getOwnPropertyDescriptor(value, key)?.value;
    }
    if (typeof value === 'string')
      return `${field}: ${Array.from(value).length.toLocaleString('en-US')} characters; ${issue.message}`;
  }
  return `${field}: ${issue.message}`;
}

type RecordSnapshot = Readonly<ProjectRecord>;
type LeadToolName = (typeof LEAD_TOOL_NAMES)[number];

export function leadTools(
  projectId: string,
  projects: ProjectService,
  port: LeadToolPort,
  pullRequests: PullRequestPort,
) {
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
    };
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
    if (task.state === 'working' || task.state === 'queued') {
      throw new Error(
        `${id} already has a worker (${names[worker?.harness ?? harness]}, ${task.state}). Steer it with message_agent.`,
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
    checkReview(record, plan, spec);
    const words = briefWords(input, record, port);
    if (input.profile && provider !== 'droid') throw new Error('profile: only Droid has profiles.');
    const profile = input.profile === 'main' ? undefined : input.profile;
    if (profile && !enabledDroidProfiles().includes(profile))
      throw new Error('profile: choose main or an enabled Droid profile.');
    const info = await port.harness(provider, profile);
    current();
    const model = workerModel(provider, info, input.model);
    const path = `tasks/${id}/BRIEF.md`;
    const baseVersion = await projects.briefVersion(projectId, id);
    const queue = workerSlots(current().tasks).admission(id).state === 'queued';
    let queuePosition: number | undefined;
    const restart = task.state === 'paused';
    let settle: ((admitted: boolean) => Promise<void>) | undefined;
    let result: Assignment | null | undefined;
    try {
      result = await port.startWorker(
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
          const latest = current();
          checkWorkspace(latest, port, task, assignment);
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
          const admission = await projects.admitWorker(projectId, id, {
            appSessionId: assignment.appSessionId,
            content: brief,
            baseVersion,
            planVersion: plan.version,
            checkCurrent: current,
          });
          if (!('settle' in admission)) throw new Error(`${id} was not admitted.`);
          settle = admission.settle;
          if (admission.state === 'queued') queuePosition = admission.position;
          current();
          return restart
            ? `You are continuing ${id}. Read HANDOFF.md, then run git status and the done-when check before you change anything.\n\n${brief}`
            : brief;
        },
      );
      if (!result || !settle) throw new Error(`${id} was not admitted. Try starting it again.`);
    } finally {
      await settle?.(Boolean(result));
    }
    return {
      task: id,
      state: queuePosition === undefined ? 'working' : 'queued',
      harness: provider,
      model,
      worktree: result.worktree,
      branch: result.branch,
      ports: result.ports,
      brief_path: path,
      ...(queuePosition === undefined
        ? { app_session_id: result.appSessionId }
        : { queue_position: queuePosition }),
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
    const pr = await pullRequests.view(worker.branch, record.cwd);
    current();
    if (pr.status === 'ok') return pr;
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
      if (!harness || input.task || at !== undefined || minutes !== undefined)
        throw new Error('harness: give just the harness and note for a limit-reset wake.');
      const { resetAt } = await port.harness(harness);
      current();
      if (!resetAt)
        throw new Error(
          `${names[harness]} reports no usage, so there is no reset time. Set a time wake instead.`,
        );
      return timeWake(resetAt + 60_000, `${names[harness]} limit reset: ${note}`, 'limit-reset');
    }
    if (input.task || harness || (at === undefined) === (minutes === undefined))
      throw new Error('at: give either at or in_minutes and a note for a time wake.');
    const now = Date.now();
    return timeWake(
      minutes === undefined ? wakeTime(at ?? '') : now + minutes * 60_000,
      note,
      'time',
      now,
    );
  }

  async function setWake(input: z.infer<typeof wakeInput>, record: RecordSnapshot) {
    const { kind, at, in_minutes: minutes, harness, task: id, note } = input;
    let request: WakeRequest;
    if (kind === 'pull-request') {
      if (!id || at !== undefined || minutes !== undefined || harness)
        throw new Error('task: give just the task and note for a pull-request wake.');
      const { worker } = await taskFor(record, id);
      const { url } = await pullRequest(record, id, worker);
      request = { kind, url, note };
    } else request = await timedWake(input);
    const wake = await projects.setWake(projectId, request, current);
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
        if (task.state === 'queued')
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
        const stopped = !worker || worker.activity === 'stopped';
        if (
          !task.workerAppSessionId ||
          (task.resumeState ?? task.state) !== 'working' ||
          (stopped && mode === 'turn')
        )
          throw new Error(`${id} has no running worker.`);
        if (mode === 'turn' && worker?.activity === 'idle')
          throw new Error(
            `${id} is idle; there is no turn to stop. Send it a message, or use mode "end".`,
          );
        if (!stopped) await port.interruptWorker(task.workerAppSessionId, mode, reason);
        if (mode === 'end') await projects.releaseWorker(projectId, id, 'paused', task);
        return {
          task: id,
          mode,
          state: mode === 'end' ? 'paused' : task.state,
          ...(stopped && { message: `${id}'s worker was already stopped.` }),
        };
      },
    ),
    define(
      'list_agents',
      'Read the plan version, worker states, pending requests and latest report lines.',
      z.object({}),
      async (_, record) => {
        const plan = await planFor(record);
        const tasks = plan?.parsed.ok ? plan.parsed.value.tasks : [];
        const { running, limit, queued } = workerSlots(record.tasks);
        const workers = tasks.map(({ id, title, harness }) => {
          const task = record.tasks.find((t) => t.id === id);
          const worker = port.worker(id, task?.workerAppSessionId);
          return {
            task: id,
            title,
            harness,
            ...workerDetails(worker),
            state: task?.state ?? 'planned',
            queue_position: queued.indexOf(id) + 1 || null,
            app_session_id: task?.workerAppSessionId ?? null,
            pull_request: task?.pullRequestUrl ?? null,
          };
        });
        return {
          plan_version: plan?.version ?? null,
          running,
          limit,
          workers,
        };
      },
    ),
    define(
      'update_plan',
      'Replace PLAN.md with two to six tasks. After the first plan, use base_version from list_agents. If the saved plan cannot be read, the change is checked against the Project record only.',
      planInput,
      async (input) => {
        const result = await projects.updatePlan(
          projectId,
          input.base_version,
          current,
          (record, previous) => {
            current(record);
            return revisedTasks(input.tasks, record, previous, port);
          },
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
        text: text(300),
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
      z.object({ task }),
      async ({ task: id }, record) => {
        const { task, worker, plan } = await taskFor(record, id);
        const pr = await pullRequest(record, id, worker);
        if (task.pullRequestUrl !== pr.url)
          await projects.recordPullRequest(projectId, id, plan.version, pr.url, current);
        return {
          task: id,
          number: pr.number,
          url: pr.url,
          state: pr.state.toLowerCase(),
          draft: pr.isDraft,
          checks: pr.counts,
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
      'Ask a decision with two to four options. Never request secrets or approve a worker gate.',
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
        const { item, waitingId } = await projects.askQuestion(
          projectId,
          question,
          options,
          id,
          current,
        );
        if (item && port.isCurrent()) port.showQuestion(item);
        return { waiting_id: waitingId };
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
    assignment.appSessionId !== undefined &&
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
    pending:
      worker?.pending.slice(0, 5).map((request) => ({
        request_id: request.requestId,
        kind: request.kind,
        summary: Array.from(request.summary).slice(0, 200).join(''),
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

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isRunning(task: ProjectTask, worker: Worker | undefined) {
  return (
    (task.resumeState ?? task.state) === 'working' &&
    worker !== undefined &&
    worker.activity !== 'stopped'
  );
}

function hasRun(task: ProjectTask, worker: Worker | undefined) {
  return (
    worker !== undefined ||
    task.workerAppSessionId !== undefined ||
    ['queued', 'working', 'paused', 'done'].includes(task.resumeState ?? task.state)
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
    if (!hasRun(task, worker)) continue;
    const next = tasks.find((entry) => entry.id === task.id);
    if (!next) throw new Error(`${task.id} has a worker or is done, so it stays in the plan.`);
    const old = previous?.tasks.find((entry) => entry.id === task.id);
    const last = worker?.harness ?? old?.harness;
    if (last && next.harness !== last)
      throw new Error(
        `${task.id} has run on ${names[last]}. Changing its harness needs the user's tap: use move_task.`,
      );
    if ((task.resumeState ?? task.state) === 'done' && old && next.done_when !== old.doneWhen)
      throw new Error(`${task.id} is done; its done-when stays as it was.`);
  }
  return tasks.map(({ done_when: doneWhen, ...task }) => ({ ...task, doneWhen }));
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
