import { z } from 'zod/v3';
import { appSessionIdSchema, boundedInt, boundedStr, nonNegInt, posInt } from './primitives.js';
import { droidProfileSchema } from './providers.js';

const threadStateSchema = z.enum([
  'working',
  'queued',
  'waiting',
  'approval',
  'rate-limited',
  'stopped',
  'failed',
  'idle',
]);

export const projectTodoSchema = z.object({
  id: appSessionIdSchema,
  text: boundedStr(400),
  after: appSessionIdSchema.optional(),
  dueAt: nonNegInt.optional(),
  due: z.literal(true).optional(),
});

export const threadWaitSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('turn') }),
  z.object({ kind: z.literal('start'), position: posInt }),
  z.object({ kind: z.literal('slot'), position: posInt }),
]);

export const projectThreadSchema = z
  .object({
    appSessionId: appSessionIdSchema,
    ownerAppSessionId: appSessionIdSchema.optional(),
    title: boundedStr(120),
    droidProfile: droidProfileSchema.optional(),
    waiting: z.boolean(),
    unread: z.literal(true).optional(),
    state: threadStateSchema,
    wait: threadWaitSchema.optional(),
    approval: z.object({ requestId: appSessionIdSchema, summary: boundedStr(600) }).optional(),
    resetsAt: nonNegInt.optional(),
  })
  .refine((thread) => thread.state !== 'approval' || thread.approval !== undefined);

export const projectDoneSchema = z.object({
  at: nonNegInt,
  outcome: boundedStr(600),
});

function isValidOwnerChain(
  id: string,
  parent: string | undefined,
  owners: Map<string, string | undefined>,
): boolean {
  const seen = new Set([id]);
  let owner = parent;
  while (owner !== undefined) {
    if (seen.has(owner) || !owners.has(owner)) return false;
    seen.add(owner);
    owner = owners.get(owner);
  }
  return true;
}

function hasValidOwnership(
  threads: readonly { appSessionId: string; ownerAppSessionId?: string | undefined }[],
): boolean {
  const owners = new Map<string, string | undefined>();
  for (const thread of threads) {
    owners.set(thread.appSessionId, thread.ownerAppSessionId);
  }
  const roots = [...owners.values()].filter((owner) => owner === undefined).length;
  if (owners.size !== threads.length || (owners.size > 0 && roots !== 1)) return false;
  return [...owners].every(([id, parent]) => isValidOwnerChain(id, parent, owners));
}

export const projectViewSchema = z
  .object({
    id: appSessionIdSchema,
    title: boundedStr(120),
    startedAt: nonNegInt.optional(),
    workedMs: nonNegInt.optional(),
    workingSince: nonNegInt.optional(),
    done: projectDoneSchema.optional(),
    cwd: boundedStr(4_096).optional(),
    paused: z.boolean(),
    leadStopped: z.literal(true).optional(),
    launching: nonNegInt,
    brief: z.string().max(2_000).optional(),
    todos: z.array(projectTodoSchema).max(40),
    runtimeLoad: z.object({ live: nonNegInt, limit: posInt }),
    threads: z.array(projectThreadSchema),
    queued: boundedInt(0, 64),
    uncertain: boundedInt(0, 64),
    error: boundedStr(2_000).optional(),
  })
  .refine((project) => hasValidOwnership(project.threads));

export const projectEventSchema = z.union([
  z.object({ type: z.literal('projects.snapshot'), projects: z.array(projectViewSchema) }),
  z.object({
    type: z.literal('project.result'),
    requestId: appSessionIdSchema,
    ok: z.literal(true),
    projectId: appSessionIdSchema.optional(),
    appSessionId: appSessionIdSchema.optional(),
  }),
  z.object({
    type: z.literal('project.result'),
    requestId: appSessionIdSchema,
    ok: z.literal(false),
    error: boundedStr(8_192),
  }),
]);

export function isProjectView(value: unknown): value is z.infer<typeof projectViewSchema> {
  return projectViewSchema.safeParse(value).success;
}
