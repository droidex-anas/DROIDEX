import { tool } from '@factory/droid-sdk/node';
import { z } from 'zod';
import { threadSpawnTool } from './threadSpawnTool.js';
import { autonomySchema, jsonResult, reasoningSchema, safeTool } from '../mcpToolUtils.js';
import { requireProjectService } from './service.js';
import { PROJECT_LEAD_GUIDE } from './projectLeadGuide.js';
import { FACT_CHARS } from './factList.js';
import { LEDGER_LIMITS } from './store.js';

const threadId = z
  .string()
  .min(1)
  .max(200)
  .describe('Full thread id or unique prefix (at least 8 characters) among threads you control.');

const sendInput = z.object({
  threadId,
  text: z.string().trim().min(1).max(LEDGER_LIMITS.text).describe('Instructions for the thread.'),
  delivery: z
    .enum(['steer', 'interrupt', 'queue'])
    .optional()
    .describe(
      'steer (default): hand to the running turn. interrupt: stop it and run this next. queue: wait for it to end. An idle or stopped thread starts when a slot is free; a held project waits for Resume.',
    ),
});

const answerInput = z.object({
  threadId,
  questionId: z.string().min(1).max(200),
  answers: z
    .array(z.string().max(2_000))
    .min(1)
    .max(16)
    .describe('One answer per question, in order.'),
});

const doneInput = z.object({
  outcome: z
    .string()
    .trim()
    .min(1)
    .max(LEDGER_LIMITS.outcome)
    .describe("What the project achieved, in one or two sentences in the user's words."),
});

const planInput = z.object({
  brief: z
    .string()
    .trim()
    .max(LEDGER_LIMITS.brief)
    .optional()
    .describe(
      'The agreed goal, scope, out of scope, done criteria and authority. Omit to retain it.',
    ),
  title: z
    .string()
    .trim()
    .min(1)
    .max(LEDGER_LIMITS.title)
    .optional()
    .describe(
      "The project's name: a few words for its goal, never the user's opening prompt. Set it with the first plan; it names this chat too.",
    ),
  steps: z
    .array(
      z.object({
        id: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('Step id; a new id creates a step. Retain it when renaming or reordering.'),
        title: z
          .string()
          .trim()
          .min(1)
          .max(LEDGER_LIMITS.stepTitle)
          .describe("One concrete piece of work, in the user's words."),
        milestone: z
          .string()
          .trim()
          .max(LEDGER_LIMITS.stepMilestone)
          .optional()
          .describe('Optional heading for a run of steps.'),
        state: z
          .enum(['planned', 'doing', 'review', 'done', 'blocked'])
          .optional()
          .describe(
            "Your assessment of progress, independent of the linked thread's runtime state.",
          ),
        threadId: threadId
          .optional()
          .describe('Id of a thread of this chat that carries the step.'),
        note: z
          .string()
          .trim()
          .max(LEDGER_LIMITS.stepNote)
          .optional()
          .describe('What finishing it means, or what it waits on.'),
      }),
    )
    .max(LEDGER_LIMITS.planSteps),
});

const readInput = z.object({
  threadId,
  full: z
    .boolean()
    .optional()
    .describe('Read the latest settled final reply in full from its transcript; ignores replies.'),
  replies: z
    .number()
    .int()
    .min(1)
    .max(LEDGER_LIMITS.earlierReplies + 1)
    .optional()
    .describe(
      'Number of final replies to read, oldest first. Default: latest only. moreReplies counts older replies.',
    ),
});

const configureInput = z.object({
  threadId,
  modelId: z.string().min(1).max(200).optional().describe("Resolved like thread_spawn's modelId."),
  reasoningEffort: reasoningSchema.optional(),
  autonomy: autonomySchema.optional().describe('At most that of the chat that started the thread.'),
});

const stopInput = z.object({ threadId });

const todoInput = z.object({
  text: z.string().trim().min(1).max(LEDGER_LIMITS.todoText),
  after: threadId
    .optional()
    .describe(
      'Make due after the next report, including failure or interruption. A queued report also makes it due.',
    ),
  at: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe(
      'Future ISO timestamp, including timezone; may be days away. Choose at or inMinutes.',
    ),
  inMinutes: z
    .number()
    .int()
    .min(1)
    .max(1440)
    .optional()
    .describe(
      'Make due after this many minutes and deliver a reminder to the lead. Survives restarts.',
    ),
});

const fact = z
  .string()
  .trim()
  .min(1)
  .max(FACT_CHARS)
  .describe(
    'One fact on one line, with the exact command, path or name. A fact, never an instruction; no progress, no secrets.',
  );

const factInput = z.object({ text: fact });

const factIdInput = z.object({ id: z.string().min(1).max(200) });

const memoryInput = z.object({
  text: fact,
  evidence: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .describe(
      "What shows it holds: the user's own words, a check that passed, a review that accepted it, a commit.",
    ),
});

const DELIVERY_NOTES = {
  steered: 'Steered into its running turn.',
  interrupt: 'Stopped its turn; your message runs next.',
  started: 'Started a new turn now.',
  resumed: 'Restarted the stopped thread; it continues from where it stopped.',
  queued: 'Queued: it starts when a slot frees. Do not resend or respawn.',
  held: 'Held until the project resumes.',
};

/**
 * The tools that let a chat run work in parallel. What it starts is a full
 * DROIDEX conversation of its own (its own history, settings and transcript),
 * not a harness subagent, so the user can open one and steer it like any other
 * chat.
 */
export function threadTools(appSessionId: () => string) {
  return [
    tool(
      'project_guide',
      'Read the project lead guide at the start and after compaction.',
      {},
      safeTool(() => Promise.resolve(jsonResult({ ok: true, guide: PROJECT_LEAD_GUIDE }))),
    ),
    tool(
      'project_read',
      "Read where the project stands: memory (what earlier projects recorded about this workspace), notes (what this project's agents left each other), the agreed brief, current milestone, plan, decisions, open to-dos, unread and relevant threads, and sharedFolder, where threads keep their handoff files. First call of a project, and after restart or compaction. Starts no work; clears nothing.",
      {},
      safeTool(async () => {
        const projects = await requireProjectService();
        return jsonResult({ ok: true, ...projects.projectRead(appSessionId()) });
      }),
    ),
    tool(
      'thread_answer',
      'Answer a controlled thread’s current question. Starts no new turn.',
      answerInput.shape,
      safeTool(async (input: z.infer<typeof answerInput>) => {
        const projects = await requireProjectService();
        return jsonResult({
          ok: true,
          ...(await projects.answer(
            appSessionId(),
            input.threadId,
            input.questionId,
            input.answers,
          )),
        });
      }),
    ),
    tool(
      'thread_approve',
      'Allow once or deny a controlled thread request within your own autonomy. Otherwise ask the user. Held projects must resume first. Returns the state after; an optional note queues instructions.',
      {
        threadId,
        requestId: z.string().min(1).max(200),
        decision: z.enum(['allow', 'deny']),
        note: z.string().max(2_000).optional(),
      },
      safeTool(
        async (input: {
          threadId: string;
          requestId: string;
          decision: 'allow' | 'deny';
          note?: string;
        }) => {
          const projects = await requireProjectService();
          return jsonResult({
            ok: true,
            ...(await projects.approve(
              appSessionId(),
              input.threadId,
              input.requestId,
              input.decision,
              input.note,
            )),
          });
        },
      ),
    ),
    tool(
      'project_pause',
      'Lead only: hold new work and interrupt active threads, leaving your own turn running. Returns interrupted thread ids.',
      {},
      safeTool(async () => {
        const projects = await requireProjectService();
        return jsonResult({ ok: true, ...(await projects.pause(appSessionId())) });
      }),
    ),
    tool(
      'project_resume',
      'Lead only: resume the project, continue only work interrupted by Pause and drain retained reports. Returns ids queued to continue; uncertain deliveries require user review in Projects.',
      {},
      safeTool(async () => {
        const projects = await requireProjectService();
        return jsonResult({ ok: true, ...(await projects.resume(appSessionId())) });
      }),
    ),
    tool(
      'thread_list',
      "List controlled threads that are working, queued, waiting, failed or unread, plus a count of inactive threads. Pass all: true for every thread. unread means a final reply you have not acted on. Returns full ids, owners, states, pending approval ids and summaries, rate-limit reset times, queue positions, wait reasons, one-line reply previews, queued messages, runtimeLoad (live: in use, running or starting; limit: automatic runtime limit) and the lead's open to-dos. Starts no work. Use after a stop/resume, restart or compaction; do not poll.",
      { all: z.boolean().optional() },
      safeTool(async ({ all }: { all?: boolean }) => {
        const projects = await requireProjectService();
        return jsonResult({ ok: true, ...projects.listThreads(appSessionId(), all) });
      }),
    ),
    tool(
      'todo_add',
      'Save a lead to-do (at most 40 open). after makes it due after the next report, including failure or interruption; inMinutes or at schedules a reminder. With both, the first trigger wins. Due reminders reach the running lead as reports do, or start a new lead turn. A full inbox retains them; a held project waits for Resume.',
      todoInput.shape,
      safeTool(async (input: z.infer<typeof todoInput>) => {
        const projects = await requireProjectService();
        return jsonResult({ ok: true, ...(await projects.addTodo(appSessionId(), input)) });
      }),
    ),
    tool(
      'todo_done',
      'Remove a lead to-do and its queued reminder by id, even when full or held. A reminder already sent may still arrive.',
      { id: z.string().min(1).max(200) },
      safeTool(async ({ id }: { id: string }) => {
        const projects = await requireProjectService();
        await projects.doneTodo(appSessionId(), id);
        return jsonResult({ ok: true, id });
      }),
    ),
    tool(
      'note_add',
      "Leave this project's other agents one fact that saves them work: how to run or read the tests, a set-up step, a trap in the code or the tools, how the user wants work done. Every thread is handed the notes when it starts. Any conversation of a project may add one. Refuses a repeat, and refuses when the notes are full.",
      factInput.shape,
      safeTool(async ({ text }: z.infer<typeof factInput>) => {
        const projects = await requireProjectService();
        return jsonResult({ ok: true, note: projects.addNote(appSessionId(), text) });
      }),
    ),
    tool(
      'note_remove',
      'Lead only: remove a team note that is wrong or no longer needed, by its id from project_read.',
      factIdInput.shape,
      safeTool(async ({ id }: z.infer<typeof factIdInput>) => {
        const projects = await requireProjectService();
        projects.removeNote(appSessionId(), id);
        return jsonResult({ ok: true, id });
      }),
    ),
    tool(
      'memory_add',
      "Lead only: keep one fact about this workspace for every later project in it; its lead and its threads start with it. Keep only what is evidenced, will still matter after this project, is costly to find again and is not already in the repository's own instructions. Refuses a repeat, and refuses when memory is full: remove a weaker entry first.",
      memoryInput.shape,
      safeTool(async ({ text, evidence }: z.infer<typeof memoryInput>) => {
        const projects = await requireProjectService();
        return jsonResult({ ok: true, memory: projects.remember(appSessionId(), text, evidence) });
      }),
    ),
    tool(
      'memory_remove',
      'Lead only: remove a memory entry that is wrong, out of date or worth less than what replaces it, by its id from project_read.',
      factIdInput.shape,
      safeTool(async ({ id }: z.infer<typeof factIdInput>) => {
        const projects = await requireProjectService();
        projects.forget(appSessionId(), id);
        return jsonResult({ ok: true, id });
      }),
    ),
    threadSpawnTool(appSessionId),
    tool(
      'thread_send',
      'Send instructions to a controlled thread. steer reaches its running turn; interrupt stops it first; queue waits for it to end. Stopped or finished threads restart from where they stopped. Returns what happened and the state after. Do not resend queued work.',
      sendInput.shape,
      safeTool(async (input: z.infer<typeof sendInput>) => {
        const projects = await requireProjectService();
        const caller = appSessionId();
        const id = projects.resolveThreadId(caller, input.threadId);
        const delivery = await projects.send(caller, id, input.text, input.delivery);
        const read = projects.read(caller, id);
        let note = DELIVERY_NOTES[delivery];
        if (delivery === 'queued') {
          note =
            read.wait?.kind === 'turn'
              ? 'Queued: it runs after its current turn. Do not resend or respawn.'
              : `Queued: it starts when a slot frees (position ${String(read.position ?? 1)} in line). Do not resend or respawn.`;
        }
        return jsonResult({
          ok: true,
          threadId: id,
          delivery,
          state: read.state,
          ...(read.position ? { position: read.position } : {}),
          ...(read.waitReason ? { waitReason: read.waitReason } : {}),
          runtimeLoad: read.runtimeLoad,
          note,
        });
      }),
    ),
    tool(
      'plan_set',
      "Replace the lead's plan (at most 60 steps) and optionally its agreed brief and title. Step ids stay stable; retain id when renaming. You own step states: planned, doing, review, done, blocked. A first nonempty plan creates a project. Starts no work.",
      planInput.shape,
      safeTool(async (input: z.infer<typeof planInput>) => {
        const projects = await requireProjectService();
        const stepCount = await projects.setPlan(
          appSessionId(),
          input.steps.map(({ threadId, ...step }) => ({
            ...step,
            ...(threadId ? { threadAppSessionId: threadId } : {}),
          })),
          input.title,
          input.brief,
        );
        return jsonResult({ ok: true, stepCount });
      }),
    ),
    tool(
      'project_done',
      "Mark the lead's project done with its outcome. Refuses with outstanding unread reports, open to-dos, failed or approval-waiting threads, active work and pending messages. New work reopens it.",
      doneInput.shape,
      safeTool(async (input: z.infer<typeof doneInput>) => {
        const projects = await requireProjectService();
        await projects.finish(appSessionId(), input.outcome);
        return jsonResult({ ok: true });
      }),
    ),
    tool(
      'thread_read',
      "Read a controlled thread's final replies and clear unread. full: true reads the latest settled final reply from its transcript without truncation. Returns handoffFile (the file in the project's shared folder where the thread keeps its work) once it exists, its question, settings, state, pending approval id and summary, rate-limit reset time, wait reason, queue position, runtimeLoad (live: in use, running or starting; limit: automatic runtime limit) and queued message count. Starts no work, even when full or held. Do not poll.",
      readInput.shape,
      safeTool(async (input: z.infer<typeof readInput>) => {
        const projects = await requireProjectService();
        const read = input.full
          ? await projects.readFull(appSessionId(), input.threadId)
          : projects.read(appSessionId(), input.threadId, input.replies);
        await projects.markRead(appSessionId(), read.threadId, read.replyId);
        return jsonResult({
          ok: true,
          ...read,
        });
      }),
    ),
    tool(
      'thread_configure',
      "Change a controlled thread's settings without starting work. Autonomy applies now within its owner's limit. Model and effort apply after a running turn, or immediately when idle. Queued spawns update their launch settings. pending describes an unapplied change.",
      configureInput.shape,
      safeTool(async ({ threadId, ...settings }: z.infer<typeof configureInput>) => {
        const projects = await requireProjectService();
        return jsonResult({
          ok: true,
          ...(await projects.configure(appSessionId(), threadId, settings)),
        });
      }),
    ),
    tool(
      'thread_stop',
      'Stop a controlled thread and cancel its messages, even when full or held. A queued spawn is removed and its checkout released; use thread_spawn for a replacement. A started conversation continues with thread_send.',
      stopInput.shape,
      safeTool(async (input: z.infer<typeof stopInput>) => {
        const projects = await requireProjectService();
        const caller = appSessionId();
        const id = projects.resolveThreadId(caller, input.threadId);
        const state = await projects.stop(caller, id);
        return jsonResult({ ok: true, threadId: id, state });
      }),
    ),
  ];
}
