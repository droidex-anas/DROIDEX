import { randomUUID } from 'node:crypto';
import type { ProviderKind } from '@droidex/protocol';
import { z } from 'zod';

import {
  HANDOFF_STATUSES,
  parseHandoff,
  parsePlan,
  parseReport,
  renderHandoff,
} from './formats.js';
import { fileVersion, workerFolder } from './projectFolder.js';
import type { WORKER_TOOL_NAMES } from './projectMcpPolicy.js';
import { projectHarnessNames as names, type ProjectService } from './ProjectService.js';
import { bounded, gateInput, text } from './projectInputs.js';
import { cut, localTime, minutesAgo, projectTool } from './projectTools.js';

/** Fixed to this launch, even if a later assignment reuses the session. */
export interface WorkerToolPort {
  currentAttempt():
    | { appSessionId: string; assignmentId: string; harness: ProviderKind }
    | undefined;
  finished?(attempt: { appSessionId: string; assignmentId: string }): void;
}

export const reportInput = z.object({
  status: z.enum(HANDOFF_STATUSES),
  check: bounded(600).optional(),
  summary: bounded(400).optional().describe('At most three lines.'),
  changed: bounded(600).optional(),
  decisions: bounded(1_500).optional(),
  tried_and_dropped: bounded(1_500).optional(),
  left: bounded(1_000).optional(),
  gotchas: bounded(1_000).optional(),
  question: bounded(600).optional().describe('Required when status is needs input.'),
  message: bounded(1_200)
    .optional()
    .describe('Up to six lines, starting with your task id and status.'),
});

export function checkReport(
  taskId: string,
  { status, message, summary, question }: z.infer<typeof reportInput>,
) {
  if (message !== undefined) {
    if (status === 'working')
      throw new Error(
        'A report message needs done, blocked, needs input or stopped. To only update HANDOFF.md, leave message out.',
      );
    const parsed = parseReport(message, taskId);
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
    if (parsed.value.status !== status)
      throw new Error(
        `Your report says ${parsed.value.status} but status is ${status}. Make them match.`,
      );
  }
  if (status === 'needs input' && !question?.trim())
    throw new Error('status needs input needs a question, with its options.');
  if (summary && summary.split(/\r\n?|\n/).length > 3)
    throw new Error('summary: keep it to 3 lines or fewer.');
}

export function workerTools(
  projectId: string,
  taskId: string,
  workerId: string,
  projects: ProjectService,
  port: WorkerToolPort,
) {
  function current() {
    const record = projects.leadRecord(projectId);
    const worker = record.tasks
      .find((t) => t.id === taskId)
      ?.workers.find((w) => w.id === workerId);
    const attempt = port.currentAttempt();
    if (
      !worker ||
      !attempt ||
      (worker.resumeState ?? worker.state) !== 'working' ||
      worker.assignmentId !== attempt.assignmentId ||
      worker.appSessionId !== attempt.appSessionId ||
      worker.harness !== attempt.harness
    )
      throw new Error(`You are no longer the worker on ${taskId}. Nothing was changed.`);
    projects.assertWorkerSettled(worker);
    return worker;
  }

  async function edit(worker: ReturnType<typeof current>, checkGate?: () => void) {
    function checkCurrent() {
      checkGate?.();
      if (current() !== worker) throw new Error(`${taskId} changed. Read the plan and try again.`);
    }
    const plan = await projects.readPlan(projectId);
    checkCurrent();
    const parsed = plan && parsePlan(plan.content);
    if (!plan || !parsed?.ok || !parsed.value.tasks.some((t) => t.id === taskId))
      throw new Error(`PLAN.md no longer assigns ${taskId} to you. Nothing was changed.`);
    return { worker, taskId, planVersion: plan.version, checkCurrent };
  }

  const define = projectTool<(typeof WORKER_TOOL_NAMES)[number], ReturnType<typeof current>>(
    current,
  );
  return [
    define(
      'report',
      'Update HANDOFF.md. Include a message to report to the lead. Done and stopped always report and finish your run.',
      reportInput,
      async (input, worker) => {
        checkReport(taskId, input);
        const context = await edit(worker);
        const previous = await projects.readHandoff(projectId, taskId, workerId);
        context.checkCurrent();
        const parsed = previous && parseHandoff(previous.content, taskId);
        if (parsed && !parsed.ok) throw new Error(parsed.problems.join('\n'));
        const { message, tried_and_dropped: dropped, ...fields } = input;
        const { label: owner, harness } = worker;
        const content = renderHandoff(taskId, {
          ...parsed?.value,
          ...fields,
          ...(dropped === undefined ? {} : { 'tried and dropped': dropped }),
          updated: `${localTime(Date.now())}, by the ${owner} (${names[harness]})`,
        });
        const update = { ...context, previous, content, status: input.status };
        const { sent, terminal } = await projects.report(projectId, update, message);
        if (terminal && worker.appSessionId && worker.assignmentId)
          port.finished?.({ appSessionId: worker.appSessionId, assignmentId: worker.assignmentId });
        return {
          handoff_path: `${workerFolder(taskId, workerId)}/HANDOFF.md`,
          handoff_version: fileVersion(content),
          sent,
          next: !sent
            ? 'Keep working.'
            : terminal
              ? 'Stop here; the lead has your report.'
              : "Stop here; the lead's reply arrives as your next message.",
        };
      },
    ),
    define(
      'ask',
      'Ask the lead a question, not the user. Stop for the answer.',
      z.object({
        kind: z.enum(['choice', 'blocker']),
        question: text(300),
        options: z.array(text(60)).max(4),
      }),
      async ({ kind, question, options }, worker) => {
        const context = await edit(worker);
        const pending = worker.pendingQuestion;
        if (pending)
          throw new Error(
            `You already have a question waiting on the lead (asked ${minutesAgo(pending.createdAt)}).`,
          );
        const requestId = randomUUID();
        const message = [
          `${taskId} (${workerId}, ${worker.label}, ${names[worker.harness]}) ${kind} (request ${requestId}): ${question}`,
          ...options.map((option) => `- ${option}`),
        ].join('\n');
        await projects.askLead(
          projectId,
          context,
          { requestId, summary: question, options, createdAt: Date.now() },
          message,
        );
        return {
          request_id: requestId,
          next: "Stop here; the lead's answer arrives as your next message.",
        };
      },
    ),
    define(
      'request_gate',
      'Ask the user to approve a gated step. Give the exact command if applicable, then stop.',
      gateInput,
      async (input, worker) => {
        const context = await edit(worker, projects.gateRequestGuard(worker));
        return {
          waiting_id: await projects.requestGate(projectId, context, input),
          next: "Stop here; the user's decision arrives as your next message.",
        };
      },
    ),
    define(
      'read_team',
      'Read TEAM.md, PLAN.md, your brief, your prior handoff or the newest twenty notes.',
      z.object({ file: z.enum(['team', 'plan', 'brief', 'handoff', 'notes', 'all']) }),
      async ({ file }, worker) => {
        const context = await edit(worker);
        const files = await projects.readTeam(projectId, taskId, file, workerId);
        context.checkCurrent();
        return teamResult(files);
      },
    ),
    define(
      'write_note',
      'Add a shared Markdown note. Each task can write twenty notes.',
      z.object({ title: text(80), text: text(4_000) }),
      async ({ title, text }, worker) => {
        const context = await edit(worker);
        const slug =
          title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .slice(0, 64)
            .replace(/^-|-$/g, '') || 'note';
        const header = `by ${taskId} (${names[worker.harness]}), ${localTime(Date.now())}`;
        return projects.writeNote(projectId, context, slug, `${header}\n\n${text}`);
      },
    ),
  ];
}

function teamResult(files: Awaited<ReturnType<ProjectService['readTeam']>>) {
  for (const file of files) {
    if (file.path.startsWith('notes/')) file.content = cut(file.content, 4_000);
  }
  // Include the metadata and JSON escaping in the budget. Cut the oldest notes first.
  let excess = Array.from(JSON.stringify({ files })).length - 32_000;
  for (let i = files.length - 1; i >= 0 && excess > 0; i--) {
    const { content } = files[i];
    const shorter = cut(content, Array.from(content).length - excess - 1);
    if (shorter.length >= content.length) continue;
    files[i].content = shorter;
    excess -=
      Array.from(JSON.stringify(content)).length - Array.from(JSON.stringify(shorter)).length;
  }
  return { files };
}
