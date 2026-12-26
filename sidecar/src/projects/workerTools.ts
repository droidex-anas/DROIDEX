import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import type { ProviderKind } from '@droidex/protocol';
import { z } from 'zod';
import type { LibraryService } from '../library/LibraryService.js';
import { prWatchTools, type PrWatchPort } from '../pullRequests/prWatchTools.js';
import { resolveAndReadAllowedArtifactPath } from '../library/libraryMcpServer.js';

import {
  foldLines,
  HANDOFF_STATUSES,
  parseHandoff,
  parsePlan,
  parseReport,
  PROJECT_PROSE_GUIDE,
  renderHandoff,
  renderReport,
} from './formats.js';
import { fileVersion, workerFolder } from './projectFolder.js';
import type { WORKER_TOOL_NAMES } from './projectMcpPolicy.js';
import { type ProjectService } from './ProjectService.js';
import { bounded, gateInput, savableArtifactKind, text } from './projectInputs.js';
import { cut, localTime, minutesAgo, projectTool } from './projectTools.js';
import type { ProjectWorker } from './types.js';
import { harnessNames as names } from '../providers/harnessNames.js';

/** Fixed to this launch, even if a later assignment reuses the session. */
export interface WorkerToolPort {
  prWatch?: PrWatchPort;
  hasActiveAutoFix?(): boolean;
  library?: Pick<LibraryService, 'saveArtifact'>;
  currentAttempt():
    | { appSessionId: string; assignmentId: string; harness: ProviderKind; modelId?: string | null }
    | undefined;
  finished?(attempt: { appSessionId: string; assignmentId: string }): void;
  beginLeadContact?(worker: ProjectWorker): ((sent: boolean) => void) | undefined;
}

function readArtifactFile(worktree: string | undefined, path: string) {
  const refusal = 'path must be inside your worktree.';
  if (!worktree || isAbsolute(path) || path.split(sep).includes('..')) throw new Error(refusal);
  let symlinkRoot = false;
  try {
    symlinkRoot = lstatSync(worktree).isSymbolicLink();
  } catch {
    throw new Error(refusal);
  }
  if (symlinkRoot) throw new Error(refusal);
  try {
    const { sourcePath, bytes } = resolveAndReadAllowedArtifactPath(
      resolve(worktree, path),
      [worktree],
      true,
    );
    if (sourcePath !== sourcePath.trim()) throw new Error(refusal);
    return { sourcePath, content: bytes };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Access denied:'))
      throw new Error(refusal);
    throw error;
  }
}

export const reportInput = z.object({
  status: z.enum(HANDOFF_STATUSES),
  check: bounded(600).optional(),
  summary: bounded(400).optional().describe('A short summary for HANDOFF.md.'),
  changed: bounded(600).optional(),
  decisions: bounded(1_500).optional(),
  tried_and_dropped: bounded(1_500).optional(),
  left: bounded(1_000).optional(),
  gotchas: bounded(1_000).optional(),
  question: bounded(600)
    .optional()
    .describe('What you need from the lead when status is needs input, with its options.'),
  message: bounded(1_200)
    .optional()
    .describe(
      `A short plain-English report for the lead: what you did, what is verified and what is left. DROIDEX adds your task id and status. ${PROJECT_PROSE_GUIDE}`,
    ),
});

const SUMMARY_LINES = 3;

/** The report as HANDOFF.md and the lead take it, or a refusal when its parts contradict each other. */
export function checkReport<Input extends z.infer<typeof reportInput>>(
  taskId: string,
  input: Input,
) {
  const { status, message, summary } = input;
  const normalized = { ...input };
  if (message !== undefined || status === 'needs input') {
    if (status === 'working')
      throw new Error(
        'A report message needs done, blocked, needs input or stopped. To only update HANDOFF.md, leave message out.',
      );
    const parsed = parseReport(message ?? '', taskId, status);
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
    const report = parsed.value;
    if (status === 'needs input') {
      if (input.question?.trim()) report.needs = input.question.trim();
      if (!report.needs) throw new Error('status needs input needs a question, with its options.');
      normalized.question = report.needs;
    }
    normalized.message = renderReport(taskId, status, report);
  }
  const summaryLines = summary?.replace(/\r\n?/g, '\n').split('\n');
  if (summaryLines && summaryLines.length > SUMMARY_LINES)
    normalized.summary = foldLines(summaryLines, SUMMARY_LINES).join('\n');
  return normalized;
}

export function workerTools(
  projectId: string,
  taskId: string,
  workerId: string,
  projects: ProjectService,
  port: WorkerToolPort,
) {
  function current(access: 'task' | 'watch' = 'task') {
    const record = projects.leadRecord(projectId);
    const worker = record.tasks
      .find((t) => t.id === taskId)
      ?.workers.find((w) => w.id === workerId);
    const attempt = port.currentAttempt();
    if (
      !worker ||
      !attempt ||
      ((worker.resumeState ?? worker.state) !== 'working' &&
        !(access === 'watch' && worker.state === 'done' && port.hasActiveAutoFix?.())) ||
      worker.assignmentId !== attempt.assignmentId ||
      worker.appSessionId !== attempt.appSessionId ||
      worker.harness !== attempt.harness
    )
      throw new Error(`You are no longer the worker on ${taskId}. Nothing was changed.`);
    projects.assertWorkerSettled(worker);
    return { worker, attempt };
  }

  async function edit(worker: ProjectWorker, checkGate?: () => void) {
    function checkCurrent() {
      checkGate?.();
      const active = current();
      if (active.worker !== worker)
        throw new Error(`${taskId} changed. Read the plan and try again.`);
      return active.attempt;
    }
    const plan = await projects.readPlan(projectId);
    checkCurrent();
    const parsed = plan && parsePlan(plan.content);
    const task = parsed?.ok && parsed.value.tasks.find((t) => t.id === taskId);
    if (!plan || !task)
      throw new Error(`PLAN.md no longer assigns ${taskId} to you. Nothing was changed.`);
    return { worker, taskId, task, planVersion: plan.version, checkCurrent };
  }

  const define = projectTool<(typeof WORKER_TOOL_NAMES)[number], ProjectWorker>(
    () => current().worker,
  );
  return [
    ...prWatchTools(
      () => current('watch').attempt.appSessionId,
      undefined,
      port.prWatch,
      () => {
        current('watch');
      },
    ),
    define(
      'library_add',
      `Save a deliverable to the Project Library. Give content or a worktree-relative file path. ${PROJECT_PROSE_GUIDE}`,
      z.object({
        title: z.string().trim().min(1).max(120),
        kind: savableArtifactKind,
        content: z.string().max(200_000).optional(),
        path: z.string().max(500).optional(),
        note: z.string().max(300).optional(),
        tags: z.array(z.string().max(32)).max(8).optional(),
      }),
      async ({ title, kind, content, path, note, tags }, worker) => {
        if ((content === undefined) === (path === undefined))
          throw new Error('Give content or path, not both.');
        const { library } = port;
        if (!library) throw new Error('The Library is unavailable.');
        const { task, checkCurrent } = await edit(worker);
        const attempt = checkCurrent();
        const record = projects.leadRecord(projectId);
        const saved = library.saveArtifact({
          title,
          kind,
          ...(path === undefined ? { content } : readArtifactFile(worker.worktree, path)),
          authorKind: 'agent',
          appSessionId: worker.appSessionId,
          provider: worker.harness,
          modelId: attempt.modelId === undefined ? worker.modelId : (attempt.modelId ?? undefined),
          projectId: record.id,
          projectTitle: record.name,
          threadTitle: task.title,
          ...(tags ? { tags } : {}),
          ...(note ? { note } : {}),
        });
        return { id: saved.id, title: saved.title };
      },
    ),
    define(
      'report',
      'Update HANDOFF.md and report to the lead. A reply in chat never reaches the lead: when you finish, are blocked or need input, call report with that status and a plain-English message. Done and stopped always report and finish your run.',
      reportInput,
      async (raw, worker) => {
        const input = checkReport(taskId, raw);
        const finish = port.beginLeadContact?.(worker);
        let sent = false;
        try {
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
          const result = await projects.report(projectId, update, message);
          sent = result.sent;
          const { appSessionId, assignmentId } = worker;
          if (result.terminal && appSessionId && assignmentId)
            port.finished?.({ appSessionId, assignmentId });
          return {
            handoff_path: `${workerFolder(taskId, workerId)}/HANDOFF.md`,
            handoff_version: fileVersion(content),
            sent,
            next: !sent
              ? 'Keep working.'
              : result.terminal
                ? 'Stop here; the lead has your report.'
                : "Stop here; the lead's reply arrives as your next message.",
          };
        } finally {
          finish?.(sent);
        }
      },
    ),
    define(
      'ask',
      `Ask the lead a question, not the user. Stop for the answer. ${PROJECT_PROSE_GUIDE}`,
      z.object({
        kind: z.enum(['choice', 'blocker']),
        question: text(300),
        options: z.array(text(60)).max(4),
      }),
      async ({ kind, question, options }, worker) => {
        const finish = port.beginLeadContact?.(worker);
        let sent = false;
        try {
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
          sent = true;
          return {
            request_id: requestId,
            next: "Stop here; the lead's answer arrives as your next message.",
          };
        } finally {
          finish?.(sent);
        }
      },
    ),
    define(
      'request_gate',
      `Ask the user to approve a gated step. Give the exact command if applicable, then stop. ${PROJECT_PROSE_GUIDE}`,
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
      `Add a shared Markdown note. Each task can write twenty notes. ${PROJECT_PROSE_GUIDE}`,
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
