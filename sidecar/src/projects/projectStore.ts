import { readFile, rm } from 'node:fs/promises';
import { z } from 'zod';
import {
  COMPUTER_USE_LEVELS,
  DROID_PROFILES,
  PROJECT_TASK_STATES,
  PROJECT_WORKER_STATES,
  PROVIDER_KINDS,
} from '@droidex/protocol';
import { reasoningEffortSchema } from '@droidex/protocol/wire';

import { writeFileAtomically } from './atomicWrite.js';
import type { ProjectRecord } from './types.js';
import { parsePortRange } from './portRanges.js';
import { gateInput, WORKER_LABEL_LIMIT, workerId, text as boundedText } from './projectInputs.js';

const text = z.string().min(1);
const time = z.number().int().nonnegative();
const waitingItem = { id: text, text, createdAt: time };
const gate = z
  .object({
    ...waitingItem,
    kind: z.literal('gate'),
    taskId: text.regex(/^T[1-9]\d*$/),
    workerId,
    options: z.tuple([z.literal('Approve'), z.literal('Deny')]),
    appSessionId: text,
    assignmentId: text,
    step: z.union([
      // A gate saved by 1.7.17 or earlier has no detail. Loading drops every saved
      // gate, so the default can go once no such store is left to open.
      z
        .object({
          requestId: text,
          detail: z.string().default(''),
          diff: z.string().optional(),
          access: z.object({ level: z.enum(COMPUTER_USE_LEVELS), reason: z.string() }).optional(),
        })
        .strict(),
      gateInput,
    ]),
  })
  .strict();
const failureChoice = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('move'),
      harness: z.enum(PROVIDER_KINDS),
      model: text,
      profile: z.enum(DROID_PROFILES).optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal('restart-lead'), harness: z.enum(PROVIDER_KINDS), model: text })
    .strict(),
  z.object({ kind: z.literal('wait'), at: time }).strict(),
  z.object({ kind: z.literal('keep-paused') }).strict(),
]);
const assignment = {
  appSessionId: text.optional(),
  modelId: text.optional(),
  queuedAt: time.optional(),
  assignmentId: text.optional(),
  ports: text.refine((value) => parsePortRange(value) !== undefined).optional(),
  queuedLaunch: z
    .object({
      harness: z.enum(PROVIDER_KINDS),
      model: text,
      profile: z.enum(DROID_PROFILES).optional(),
      effort: reasoningEffortSchema.optional(),
      restart: z.boolean(),
      moved: z.literal(true).optional(),
    })
    .strict()
    .optional(),
};

const worker = z
  .object({
    id: workerId,
    title: text.optional(),
    label: boundedText(WORKER_LABEL_LIMIT),
    started: z.literal(true).optional(),
    harness: z.enum(PROVIDER_KINDS),
    state: z.enum(PROJECT_WORKER_STATES),
    resumeState: z.enum(['working', 'queued', 'paused']).optional(),
    worktree: text.optional(),
    branch: text.optional(),
    baseCommit: text.regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(),
    ...assignment,
    commandGrants: z
      .array(
        z.object({ command: text, worktree: text, assignmentId: text, expiresAt: time }).strict(),
      )
      .optional(),
    pendingStart: z
      .object({
        previous: z
          .object({
            ...assignment,
            harness: z.enum(PROVIDER_KINDS),
            title: text.optional(),
            state: z.enum(['paused', 'queued', 'done']),
          })
          .strict()
          .optional(),
        previousCanonical: z.string().optional(),
        previousBriefFrom: workerId.optional(),
        previousBrief: z.string().optional(),
        briefVersion: text,
      })
      .strict()
      .optional(),
    handoffUpdatedAt: time.optional(),
    lastReport: text.optional(),
    reportedAt: time.optional(),
    changedFiles: z.number().int().nonnegative().optional(),
    pendingQuestion: z
      .object({
        requestId: text,
        summary: text,
        options: z.array(text).max(4),
        createdAt: time,
      })
      .strict()
      .optional(),
    pullRequestUrl: text.optional(),
  })
  .strict();

const recordSchema = z
  .object({
    id: z.string().uuid(),
    name: text,
    goal: text,
    cwd: text,
    integrationBranch: text.optional(),
    lead: z
      .object({
        provider: z.enum(PROVIDER_KINDS),
        modelId: text.optional(),
        appSessionId: text.optional(),
      })
      .strict(),
    earlierLeads: z
      .array(
        z
          .object({
            provider: z.enum(PROVIDER_KINDS),
            modelId: text.optional(),
            appSessionId: text,
          })
          .strict(),
      )
      .optional(),
    tasks: z.array(
      z
        .object({
          id: z.string().regex(/^T[1-9]\d*$/),
          title: text.optional(),
          state: z.enum(PROJECT_TASK_STATES),
          workers: z.array(worker),
          briefFrom: workerId.optional(),
          handoffFrom: workerId.optional(),
          resolvedSummary: boundedText(400).optional(),
          resolvedAt: time.optional(),
          pendingQuestion: text.optional(),
          rescue: z
            .object({
              appSessionId: text,
              workerId,
              workerAppSessionId: text,
              failure: z
                .object({
                  harness: z.enum(PROVIDER_KINDS),
                  summary: text,
                  resetsAt: time.optional(),
                })
                .strict()
                .optional(),
            })
            .strict()
            .optional(),
        })
        .strict(),
    ),
    wakes: z.array(
      z.discriminatedUnion('kind', [
        z
          .object({
            id: text,
            kind: z.literal('time'),
            at: time,
            note: z.string(),
            resumes: text.optional(),
          })
          .strict(),
        z
          .object({
            id: text,
            kind: z.literal('pull-request'),
            url: text,
            note: z.string(),
            seen: z
              .object({ checks: z.enum(['pending', 'passed', 'failed']), review: z.string() })
              .strict()
              .optional(),
          })
          .strict(),
      ]),
    ),
    inbox: z.array(
      z
        .object({
          id: text,
          kind: z.enum(['message', 'report', 'time', 'pull-request']),
          text,
          at: time,
          nativeRequest: z.object({ appSessionId: text, requestId: text }).strict().optional(),
        })
        .strict(),
    ),
    heldLead: text.optional(),
    waiting: z.array(
      z.union([
        gate,
        z
          .object({
            ...waitingItem,
            kind: z.literal('question'),
            taskId: text.optional(),
            workerId: workerId.optional(),
            options: z.array(z.string()),
          })
          .strict(),
        z
          .object({
            ...waitingItem,
            kind: z.literal('failure'),
            taskId: text.optional(),
            workerId: workerId.optional(),
            workerAppSessionId: text.optional(),
            options: z.array(z.string()),
            choices: z.array(failureChoice).optional(),
          })
          .strict(),
      ]),
    ),
    createdAt: time,
    updatedAt: time,
    archivedAt: time.optional(),
  })
  .strict();

const recordsSchema = z.array(
  recordSchema.refine((record) => {
    const ids = record.tasks.flatMap((task) => task.workers.map((worker) => worker.id));
    return new Set(ids).size === ids.length;
  }, 'Worker ids must be unique within a Project.'),
);

const handoffUndo = z.object({
  projectId: z.string().uuid(),
  taskId: z.string().regex(/^T[1-9]\d*$/),
  workerId,
  previousCanonical: z.object({ content: z.string(), updatedAt: time }).optional(),
  priorReportAt: time.optional(),
  version: text,
  previous: z.object({ content: z.string(), updatedAt: time }).optional(),
});

/** `records.json`: every Project record in one file, replaced whole on each save. */
export class ProjectStore {
  constructor(private readonly path: string) {}

  async load(): Promise<ProjectRecord[]> {
    let json: string;
    try {
      json = await readFile(this.path, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    }
    // A file that fails the schema stays on disk untouched for a person to look at.
    // Drop what older records may carry and DROIDEX no longer keeps: the lead's wake
    // count and wake-limit card, and the checkout a worker shared. Remove this when
    // upgrades from 1.7.16 and earlier are no longer supported.
    const records: ProjectRecord[] = recordsSchema.parse(
      JSON.parse(json, (key, value: unknown) => {
        if (key === 'goalWakes' || key === 'sharedWorktreeFrom') return undefined;
        if (key !== 'waiting' || !Array.isArray(value)) return value;
        const items: unknown[] = value;
        return items.filter(
          (item) =>
            !(item && typeof item === 'object' && 'kind' in item && item.kind === 'wake-cap'),
        );
      }),
    );
    return records;
  }

  async save(records: ProjectRecord[], checkCurrent?: () => void): Promise<void> {
    await writeFileAtomically(this.path, JSON.stringify(records), checkCurrent);
  }

  // ProjectService serializes all writes, so at most one handoff can be between renames.
  saveHandoffUndo(undo: z.infer<typeof handoffUndo>) {
    return writeFileAtomically(`${this.path}.handoff`, JSON.stringify(undo));
  }

  async loadHandoffUndo() {
    try {
      return handoffUndo.parse(JSON.parse(await readFile(`${this.path}.handoff`, 'utf8')));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  clearHandoffUndo() {
    return rm(`${this.path}.handoff`, { force: true });
  }
}
