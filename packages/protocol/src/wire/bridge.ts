import { z } from 'zod/v3';
import { AGENT_CURSORS, COMPUTER_USE_LEVELS } from '../computerUse.js';
import { isRecord } from '../record.js';
import type { ServerEvent, ServerWireMessage } from '../events.js';
import { NATIVE_IMPORT_PROVIDERS } from '../environment.js';
import { SECRET_SERVICES, SECRET_STATUSES } from '../secrets.js';
import { automationBridgeEventSchema, automationSnapshotSchema } from './automations.js';
import { canvasEventSchema } from './canvas.js';
import {
  computerAccessSchema,
  finiteNum,
  nonEmptyStr,
  nonNegInt,
  plainRecord,
  posInt,
  reasoningEffortSchema,
} from './primitives.js';
import { PROJECT_TOOL_SETS } from '../projects.js';
import { ANSWERING_PROVIDERS } from '../providers.js';
import { GUESS_OUTCOMES, TASK_SEARCHES } from '../suggestions.js';
import {
  projectFileResultSchema,
  projectFilesResultSchema,
  projectPlanResultSchema,
  projectResultSchema,
  projectsSnapshotSchema,
} from './projects.js';
import {
  prWatchSchema,
  pullRequestUpdateSchema,
  timedPullRequestUpdateSchema,
} from './pullRequests.js';
import {
  contextWindowTokensSchema,
  droidProfileSchema,
  modelInfoSchema,
  providerKindSchema,
  providerStatusSchema,
  providerUsageSchema,
  skillInfoSchema,
  usageWindowSchema,
} from './providers.js';

const computerUsePictureSchema = z.object({
  appSessionId: z.string(),
  app: z.string(),
  agent: z.string(),
  isRefused: z.boolean().optional(),
  picture: z
    .object({
      image: z.string(),
      width: z.number(),
      height: z.number(),
      cursor: z.object({ x: z.number(), y: z.number(), look: z.enum(AGENT_CURSORS) }).nullable(),
    })
    .nullable(),
});

const computerUseAppSchema = z.object({
  bundleId: z.string(),
  name: z.string(),
  level: z.enum(COMPUTER_USE_LEVELS),
});

const processSchema = z.object({
  pid: posInt,
  managedId: nonEmptyStr.optional(),
  name: z.string(),
  command: z.string(),
  originCommand: z.string().optional(),
  startedAt: nonNegInt,
  ports: z.array(posInt),
});

const processListSchema = z.array(processSchema);
const processSnapshotSchema = z.record(z.string(), processListSchema);
const progressArrSchema = z.array(z.object({ type: z.string(), timestamp: z.string() }));
const recordArrSchema = z.array(plainRecord);

const runtimeStatusSchema = z.object({
  mode: z.literal('cli_auth'),
  droidPath: z.string(),
  apiKeyConfigured: z.boolean(),
});

const persistenceRecoverySchema = z.object({
  durable: z.boolean(),
  hadUnflushedWork: z.boolean(),
  message: z.string().optional(),
  unavailableReason: z.string().optional(),
  searchUnavailableReason: z.string().optional(),
});

const interruptedRecordSchema = z.object({
  appSessionId: nonEmptyStr,
  reason: z.string(),
  childSessionId: z.string().optional(),
});

export const usageLimitSchema = z.object({
  window: usageWindowSchema.optional(),
  model: z.string().optional(),
  resetsAt: nonNegInt.optional(),
});

export const sessionLineageSchema = z.object({
  kind: z.enum(['fork', 'side']),
  sourceAppSessionId: z.string(),
  forkedAt: finiteNum,
});

export const bridgeFeatureSchema = z.object({
  id: z.string(),
  description: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']),
  skillName: z.string(),
  preconditions: z.array(z.string()),
  expectedBehavior: z.array(z.string()),
  verificationSteps: z.array(z.string()),
  fulfills: z.array(z.string()).optional(),
  milestone: z.string().optional(),
});

const sessionSummarySchema = z
  .object({
    appSessionId: z.string(),
    provider: providerKindSchema,
    sessionPurpose: z.string(),
    interactionMode: z.string(),
    role: z.string(),
    title: z.string(),
    goal: z.string(),
    cwd: z.string(),
    autonomy: z.string(),
    phase: z.string(),
    features: z.array(bridgeFeatureSchema),
    tokensIn: finiteNum,
    tokensOut: finiteNum,
    contextTokens: finiteNum,
    createdAt: finiteNum,
    updatedAt: finiteNum,
    interruptReason: z.string().optional(),
    resumeId: z.string().optional(),
    canvasTools: z.enum(['v2', 'none']).optional(),
    projectTools: z.enum(PROJECT_TOOL_SETS).optional(),
    reportsHeld: z.literal(true).optional(),
    startedBy: z
      .discriminatedUnion('by', [
        z.object({
          by: z.literal('chat'),
          appSessionId: z.string(),
          reportBack: z.boolean(),
          coPiloted: z.literal(true).optional(),
        }),
        z.object({ by: z.literal('outside'), clientId: z.string() }),
      ])
      .optional(),
    projectThread: z.literal(true).optional(),
    ultracode: z.boolean().optional(),
    fastMode: z.boolean().optional(),
    contextWindowTokens: contextWindowTokensSchema.optional(),
    pendingSteers: z
      .array(z.object({ id: z.string(), text: z.string(), canWithdraw: z.boolean() }))
      .optional(),
    lineage: sessionLineageSchema.optional(),
    usageLimit: usageLimitSchema.optional(),
    failedMcpServers: z.array(z.string()).optional(),
    droidProfile: z.unknown().optional(),
  })
  .refine(
    (s) =>
      s.droidProfile === undefined ||
      (s.provider === 'droid' && droidProfileSchema.safeParse(s.droidProfile).success),
  );

const childSessionSummarySchema = z.object({
  parentAppSessionId: z.string(),
  childSessionId: z.string(),
  role: z.enum(['worker', 'validator']),
  status: z.enum(['pending', 'running', 'paused', 'completed', 'failed']),
  modelId: z.string(),
  transcriptAvailable: z.boolean(),
  streamFidelity: z.enum(['token', 'tool', 'state']),
  group: z.string().optional(),
  phase: z.string().optional(),
  groupRunning: z.boolean().optional(),
  startedAt: nonNegInt.optional(),
  settledAt: nonNegInt.optional(),
  tokensUsed: nonNegInt.optional(),
});

const permissionRequestSchema = z
  .object({
    appSessionId: z.string(),
    requestId: z.string(),
    kind: z.enum(['edit', 'exec', 'create', 'apply_patch', 'mcp', 'spec', 'mission_plan', 'other']),
    title: z.string(),
    detail: z.string(),
    canAlwaysAllow: z.boolean(),
    app: computerUseAppSchema.optional(),
    access: computerAccessSchema.optional(),
    diff: z.string().optional(),
    raw: z.unknown(),
  })
  .refine((value) => 'raw' in value);

const sessionQuestionSchema = z.object({
  appSessionId: z.string(),
  requestId: z.string(),
  questions: z.array(
    z.object({
      index: finiteNum,
      question: z.string(),
      header: z.string().optional(),
      multiSelect: z.boolean().optional(),
      options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
    }),
  ),
  whileWorking: z.literal(true).optional(),
});

const secretServiceSchema = z.enum(SECRET_SERVICES);
const secretStatusSchema = z.enum(SECRET_STATUSES);

const savedSecretSchema = z.object({
  id: z.string(),
  name: z.string(),
  label: z.string(),
  service: secretServiceSchema,
  status: secretStatusSchema,
  usedWith: z.array(z.string()),
});

const secretRequestBase = {
  requestId: z.string(),
  name: z.string(),
  label: z.string(),
  service: secretServiceSchema,
  reason: z.string(),
  saved: z.array(savedSecretSchema),
  pastedEnding: z.string().optional(),
};

const secretRequestSchema = z.object({
  appSessionId: z.string(),
  ...secretRequestBase,
});

const secretRunBase = {
  requestId: z.string(),
  resolvedPath: z.string(),
  cwd: z.string(),
  argv: z.array(z.string()),
  secrets: z.array(z.string()),
  warnings: z.array(z.string()),
  stdin: z.string().optional(),
};

const secretRunSchema = z.object({
  appSessionId: z.string(),
  ...secretRunBase,
});

const secretConnectionBase = {
  requestId: z.string(),
  name: z.string(),
  host: z.string(),
  warnings: z.array(z.string()),
};

const secretConnectionSchema = z.object({
  appSessionId: z.string(),
  ...secretConnectionBase,
});

const signInRequestSchema = z.object({
  appSessionId: z.string(),
  requestId: z.string(),
  origin: z.string(),
  saved: z.boolean(),
});

const secretCardEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('secret.requested'), request: secretRequestSchema }),
  z.object({ type: z.literal('secret.run_requested'), run: secretRunSchema }),
  z.object({
    type: z.literal('secret.connection_requested'),
    connection: secretConnectionSchema,
  }),
  z.object({ type: z.literal('secret.sign_in_requested'), signIn: signInRequestSchema }),
]);

const runtimeSnapshotSchema = z.object({
  runtime: runtimeStatusSchema,
  sessions: z.array(sessionSummarySchema),
  children: z.array(childSessionSummarySchema),
  prWatches: z.array(prWatchSchema).optional(),
  processes: processSnapshotSchema,
  persistence: persistenceRecoverySchema,
  interrupted: z.array(interruptedRecordSchema),
  approvals: z.array(permissionRequestSchema),
  questions: z.array(sessionQuestionSchema),
  secrets: z.array(secretCardEventSchema),
});

function hasOrderedBatchEntries(
  events: readonly { seq: number }[],
  firstSeq: number,
  lastSeq: number,
): boolean {
  let previousSeq = firstSeq - 1;
  for (const entry of events) {
    if (entry.seq <= previousSeq || entry.seq < firstSeq || entry.seq > lastSeq) return false;
    previousSeq = entry.seq;
  }
  return previousSeq === lastSeq;
}

const serverWireMessageSchema = z.union([
  z
    .object({
      type: z.literal('events.batch'),
      generation: nonEmptyStr,
      firstSeq: posInt,
      lastSeq: posInt,
      events: z.array(z.object({ seq: posInt })).min(1),
    })
    .refine(
      (b) => b.lastSeq >= b.firstSeq && hasOrderedBatchEntries(b.events, b.firstSeq, b.lastSeq),
    ),
  z.object({
    type: z.literal('bridge.reset'),
    generation: nonEmptyStr,
    lastSeq: nonNegInt,
    reason: z.literal('invalid_resume'),
  }),
  z.object({
    type: z.literal('bridge.snapshot'),
    generation: nonEmptyStr,
    lastSeq: nonNegInt,
    reason: z.enum(['generation_changed', 'replay_unavailable', 'no_cursor']),
    snapshot: runtimeSnapshotSchema,
  }),
  z.object({ type: z.literal('error'), message: z.string() }),
  computerUsePictureSchema.extend({ type: z.literal('computerUse.picture') }),
]);

function isServerWireMessage(value: unknown): value is ServerWireMessage {
  return serverWireMessageSchema.safeParse(value).success;
}

const libraryEventTable = {
  'library.snapshot': z.object({ type: z.literal('library.snapshot'), snapshot: plainRecord }),
  'library.artifact.search.result': z.object({
    type: z.literal('library.artifact.search.result'),
    requestId: z.string(),
    artifacts: z.array(z.unknown()),
  }),
  'library.artifact.resolve.result': z.object({
    type: z.literal('library.artifact.resolve.result'),
    requestId: z.string(),
    results: z.array(z.unknown()),
  }),
  'library.artifact.content': z.object({
    type: z.literal('library.artifact.content'),
    requestId: z.string(),
    content: plainRecord,
  }),
  'library.artifact.created': z.object({
    type: z.literal('library.artifact.created'),
    artifact: plainRecord,
  }),
  'library.memory.search.result': z.object({
    type: z.literal('library.memory.search.result'),
    requestId: z.string(),
    memories: z.array(z.unknown()),
  }),
  'library.memory.headerPreview.result': z.object({
    type: z.literal('library.memory.headerPreview.result'),
    requestId: z.string(),
    preview: plainRecord,
  }),
  'library.import.sources': z.object({
    type: z.literal('library.import.sources'),
    requestId: z.string(),
    sources: z.array(z.unknown()),
  }),
  'library.import.result': z.object({
    type: z.literal('library.import.result'),
    requestId: z.string(),
    importedCount: z.number(),
  }),
  'library.backfill.result': z.object({
    type: z.literal('library.backfill.result'),
    requestId: z.string(),
    artifactsAdded: z.number(),
    memoriesAdded: z.number(),
  }),
  'library.skill.installed': z.object({
    type: z.literal('library.skill.installed'),
    requestId: z.string(),
    path: z.string(),
    created: z.boolean(),
  }),
  'library.changed': z.object({ type: z.literal('library.changed') }),
  'library.error': z.object({ type: z.literal('library.error'), message: z.string() }),
};

const libraryEventSchemas = new Map<string, z.ZodTypeAny>(Object.entries(libraryEventTable));

function isLibraryWireMessage(
  value: unknown,
): value is Extract<ServerWireMessage, { type: `library.${string}` }> {
  if (!isRecord(value) || typeof value['type'] !== 'string') return false;
  return libraryEventSchemas.get(value['type'])?.safeParse(value).success === true;
}

export function serverWireMessage(value: unknown): ServerWireMessage | null {
  if (isServerWireMessage(value)) return value;
  return isLibraryWireMessage(value) ? value : null;
}

const kitActivitySchema = z.object({
  id: z.string(),
  version: posInt,
  status: z.enum(['saved', 'proposed', 'applied']),
});

const canvasActivitySchema = z.object({
  toolUseId: z.string(),
  message: z.string(),
  action: z.enum(['create', 'write', 'inspect', 'arrange', 'remove', 'annotate', 'theme', 'image']),
  state: z.enum(['running', 'completed', 'failed']),
  designIds: z.array(z.string()),
  canvasId: z.string().optional(),
  title: z.string().optional(),
  revisionId: z.string().optional(),
  firstArtifact: z.literal(true).optional(),
  designSystem: kitActivitySchema.optional(),
});

const textUpdateSchema = z.object({
  messageId: nonEmptyStr,
  kind: z.enum(['delta', 'snapshot']),
});

export const modelSwitchSchema = z.object({
  from: z.string(),
  to: z.string(),
  cause: z.enum(['harness', 'usage_limit']).optional(),
});

const nonNegFiniteNum = z.number().finite().nonnegative();
const posFiniteNum = z.number().finite().positive();

const transcriptTurnRangeSchema = z
  .object({
    start: nonNegInt,
    end: nonNegInt,
  })
  .refine((r) => r.start <= r.end);

const transcriptTurnOutlineSchema = z
  .object({
    turnIndex: nonNegInt,
    promptEventId: z.string(),
    label: z.string(),
    reply: z.string().optional(),
    startSeq: nonNegFiniteNum,
    endSeq: nonNegFiniteNum,
    estimatedHeightPx: posFiniteNum,
    promptLines: nonNegFiniteNum,
    replyLines: nonNegFiniteNum,
    hasWorkFold: z.boolean().optional(),
  })
  .refine((o) => o.startSeq <= o.endSeq);

const transcriptEventSchema = z
  .object({
    id: z.string(),
    appSessionId: z.string(),
    sourceSessionId: z.string(),
    role: z.string(),
    kind: z.string(),
    ts: finiteNum,
    errorKind: z.literal('usage_limit').optional(),
    resetsAt: nonNegInt.optional(),
    pollsChildSessionId: z.string().optional(),
    parentToolUseId: z.string().optional(),
    interrupted: z.literal(true).optional(),
    pullRequestUpdate: pullRequestUpdateSchema.optional(),
    transient: z.literal(true).optional(),
    forkPointId: z.string().optional(),
    steerId: z.string().optional(),
    sideChatReplies: z.array(z.string()).optional(),
    canvasFrames: z.array(z.string()).optional(),
    canvasComponents: z.array(z.string()).optional(),
    canvasActivity: canvasActivitySchema.optional(),
    modelSwitch: modelSwitchSchema.optional(),
    newSetting: z.literal(true).optional(),
    textUpdate: textUpdateSchema.optional(),
    text: z.unknown().optional(),
    author: z.unknown().optional(),
    spoken: z.unknown().optional(),
  })
  .refine(
    (e) =>
      (e.pullRequestUpdate === undefined || e.kind === 'status') &&
      (e.textUpdate === undefined ||
        ((e.kind === 'text' || e.kind === 'thinking') &&
          typeof e.text === 'string' &&
          e.author === undefined &&
          (e.spoken === undefined || e.spoken === false))),
  );

const needsYouItemSchema = z.object({
  id: posInt,
  parentAppSessionId: z.string(),
  sourceAppSessionId: z.string(),
  createdAt: finiteNum,
  live: z.boolean(),
  ask: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('approval'),
      title: z.string(),
      detail: z.string(),
      diff: z.string().optional(),
    }),
    z.object({ kind: z.literal('question'), questions: sessionQuestionSchema.shape.questions }),
  ]),
});

const outsideAgentSchema = z.object({ id: z.string(), name: z.string() });

const outsideSecretCardSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('request'), agent: outsideAgentSchema, ...secretRequestBase }),
  z.object({ kind: z.literal('run'), agent: outsideAgentSchema, ...secretRunBase }),
  z.object({
    kind: z.literal('connection'),
    agent: outsideAgentSchema,
    ...secretConnectionBase,
  }),
]);

const contextStatsSchema = z.object({
  used: finiteNum,
  remaining: finiteNum,
  limit: finiteNum,
  accuracy: z.enum(['exact', 'estimated']),
  updatedAt: z.string(),
});

const environmentReportSchema = z.object({
  platform: z.string(),
  arch: z.string(),
  osVersion: z.string(),
  node: plainRecord,
  cli: plainRecord,
  packageManagers: plainRecord,
  auth: plainRecord,
  availableChannels: z.array(z.string()),
});

export const harnessCliProviderSchema = z.enum(['claude', 'codex', 'devin', 'opencode']);
export const harnessInstallSourceSchema = z.enum(['homebrew', 'npm', 'native', 'chatgpt']);

export const harnessCliStateSchema = z.discriminatedUnion('installed', [
  z.object({ provider: harnessCliProviderSchema, installed: z.literal(false) }),
  z.object({
    provider: harnessCliProviderSchema,
    installed: z.literal(true),
    path: z.string(),
    source: harnessInstallSourceSchema,
    version: z.string().optional(),
    updating: z.boolean(),
    updateError: z.string().optional(),
  }),
]);

export const droidProxyProviderKeySchema = z.enum([
  'claude',
  'codex',
  'antigravity',
  'kimi',
  'junie',
  'grok',
  'copilot',
  'meta',
]);

export const droidProxyInstallPhaseSchema = z.enum([
  'downloading',
  'verifying',
  'installing',
  'launching',
  'applying',
]);

export const droidProxyAccountSchema = z.object({
  provider: droidProxyProviderKeySchema,
  id: z.string().optional(),
  email: z.string().optional(),
  login: z.string().optional(),
  expired: z.string().optional(),
  disabled: z.boolean(),
});

export const droidProxyProviderStateSchema = z.object({
  provider: droidProxyProviderKeySchema,
  enabled: z.boolean(),
  canLoginHere: z.boolean(),
  accounts: z.array(droidProxyAccountSchema),
});

export const droidProxyStatusSchema = z.object({
  appInstalled: z.boolean(),
  proxyRunning: z.boolean(),
  backendRunning: z.boolean(),
  loginBinaryAvailable: z.boolean(),
  loginInProgress: droidProxyProviderKeySchema.optional(),
  installInProgress: droidProxyInstallPhaseSchema.optional(),
  installUnavailable: z.enum(['unsupported-platform', 'unsupported-arch']).optional(),
  metaContributorMode: z.boolean(),
  factoryModelCount: finiteNum,
  factoryModelsInstalled: z.boolean(),
  providers: z.array(droidProxyProviderStateSchema),
});

const sessionHistoryEntrySchema = z.object({
  providerSessionId: z.string(),
  title: z.string(),
  modifiedTime: finiteNum,
  createdTime: finiteNum,
  messageCount: finiteNum,
});

const browserStateSchema = z.object({
  browserSessionId: z.string(),
  url: z.string(),
  viewportMode: z.string(),
  viewport: plainRecord,
  scroll: plainRecord,
});

const chatOrganizationSchema = z.object({
  displayTitle: z.string().optional(),
  pinnedAt: finiteNum.optional(),
  archivedAt: finiteNum.optional(),
  deletedAt: finiteNum.optional(),
});

const appSessionIdOnly = z.object({ appSessionId: z.string() });
const appAndRequestId = z.object({ appSessionId: z.string(), requestId: z.string() });
const appAndMessage = z.object({ appSessionId: z.string(), message: z.string() });
const sessionArrival = z.object({ clientRef: z.string(), session: sessionSummarySchema });
const installStreamSchema = z.enum(['stdout', 'stderr']);
const installPhaseSchema = z.enum(['install', 'update']);
const messageOnly = z.object({ message: z.string() });

const serverEventTable: Record<ServerEvent['type'], z.ZodTypeAny> = {
  'projects.snapshot': projectsSnapshotSchema,
  'project.result': projectResultSchema,
  'project.files.result': projectFilesResultSchema,
  'project.plan.result': projectPlanResultSchema,
  'project.file.result': projectFileResultSchema,
  'pr_watch.snapshot': z.object({ prWatches: z.array(prWatchSchema) }),
  'pr_watch.updated': z
    .object({ prUrl: nonEmptyStr, watch: prWatchSchema.nullable() })
    .refine((event) => event.watch === null || event.watch.prUrl === event.prUrl),
  'canvas.summaries': canvasEventSchema,
  'canvas.snapshot': canvasEventSchema,
  'canvas.change': canvasEventSchema,
  'canvas.result': canvasEventSchema,
  'canvas.captureRequest': canvasEventSchema,
  'canvas.designSystemsChanged': canvasEventSchema,
  connection: z.object({ status: z.enum(['connected', 'error']) }),
  'runtime.updated': z.object({ status: runtimeStatusSchema }),
  'env.report': z.object({ report: environmentReportSchema }),
  'cli.install.progress': z.object({
    phase: installPhaseSchema,
    stream: installStreamSchema,
    line: z.string(),
  }),
  'cli.install.done': z.object({
    phase: installPhaseSchema,
    ok: z.boolean(),
    exitCode: finiteNum,
  }),
  'harness.cli.report': z.object({ clis: z.array(harnessCliStateSchema) }),
  'harness.cli.install.progress': z.object({
    provider: harnessCliProviderSchema,
    stream: installStreamSchema,
    line: z.string(),
  }),
  'harness.cli.install.done': z.object({
    provider: harnessCliProviderSchema,
    ok: z.boolean(),
    exitCode: finiteNum,
  }),
  'harness.cli.update.done': z.object({
    provider: harnessCliProviderSchema,
    ok: z.boolean(),
    previousVersion: z.string().optional(),
    version: z.string().optional(),
  }),
  'droidproxy.report': z.object({ status: droidProxyStatusSchema }),
  'droidproxy.login.started': z.object({ provider: droidProxyProviderKeySchema }),
  'droidproxy.account.updated': z.object({
    provider: droidProxyProviderKeySchema,
    id: z.string(),
    enabled: z.boolean(),
    ok: z.boolean(),
    message: z.string().optional(),
  }),
  'droidproxy.login.done': z.object({
    provider: droidProxyProviderKeySchema,
    ok: z.boolean(),
    cancelled: z.literal(true).optional(),
    message: z.string().optional(),
  }),
  'droidproxy.install.progress': z.object({
    phase: droidProxyInstallPhaseSchema,
    receivedBytes: finiteNum.optional(),
    totalBytes: finiteNum.optional(),
  }),
  'droidproxy.install.done': z.object({
    ok: z.boolean(),
    cancelled: z.literal(true).optional(),
    message: z.string().optional(),
  }),
  'droidproxy.factoryModels.applied': z.object({
    ok: z.boolean(),
    applied: finiteNum,
    removed: finiteNum,
    backupPath: z.string().optional(),
    message: z.string().optional(),
  }),
  'session.created': sessionArrival,
  'session.forked': sessionArrival,
  'session.updated': z.object({ session: sessionSummarySchema }),
  'session.steerWithdrawn': z.object({
    appSessionId: z.string(),
    steerId: z.string(),
    requestId: z.string(),
    withdrawn: z.boolean(),
    text: z.string().optional(),
    mentions: z.array(z.object({ name: z.string(), kind: z.string() })).optional(),
  }),
  'session.model_update_applied': appAndRequestId,
  'session.autonomy_update_applied': appAndRequestId,
  'session.closed': appSessionIdOnly,
  'browser.closed': appSessionIdOnly,
  'session.processes': z.object({ appSessionId: z.string(), processes: processListSchema }),
  'sessions.processes': z.object({ processes: processSnapshotSchema }),
  'sessions.cwdReanchored': z.object({
    requestId: z.string(),
    ok: z.boolean(),
    count: finiteNum,
  }),
  'sessions.worktreeRemoved': z.object({
    requestId: z.string(),
    result: z.object({
      status: z.enum(['removed', 'removedWithoutReanchor', 'skipped', 'failed']),
    }),
  }),
  'session.markdownExported': z.discriminatedUnion('ok', [
    z.object({ requestId: z.string(), ok: z.literal(true), markdown: z.string() }),
    z.object({ requestId: z.string(), ok: z.literal(false), message: z.string() }),
  ]),
  'child.updated': z.discriminatedUnion('access', [
    z.object({
      parentAppSessionId: z.string(),
      childSessionId: z.string(),
      requestId: z.string(),
      access: z.literal('history'),
    }),
    z.object({
      parentAppSessionId: z.string(),
      childSessionId: z.string(),
      requestId: z.string(),
      access: z.literal('ready'),
      runtimeGeneration: nonNegInt,
    }),
  ]),
  'child.error': z.object({
    parentAppSessionId: z.string(),
    childSessionId: z.string(),
    operation: z.string(),
    code: z.string(),
    message: z.string(),
    requestId: z.string().nullable(),
  }),
  'event.appended': z.object({ event: transcriptEventSchema }),
  'approval.requested': z.object({ request: permissionRequestSchema }),
  'question.requested': z.object({ question: sessionQuestionSchema }),
  'secret.requested': z.object({ request: secretRequestSchema }),
  'secret.run_requested': z.object({ run: secretRunSchema }),
  'secret.connection_requested': z.object({ connection: secretConnectionSchema }),
  'secret.sign_in_requested': z.object({ signIn: signInRequestSchema }),
  'secret.outside_opened': z.object({ card: outsideSecretCardSchema }),
  'secret.outside_closed': z.object({ requestId: z.string() }),
  'interaction.cancelled': appAndRequestId.extend({ answeredByUser: z.literal(true).optional() }),
  'question.answered': appAndRequestId,
  'context.updated': z.object({
    appSessionId: z.string(),
    sourceSessionId: z.string(),
    stats: contextStatsSchema,
  }),
  'catalog.updated': z.discriminatedUnion('catalog', [
    z.object({ catalog: z.literal('models'), items: z.array(modelInfoSchema) }),
    z.object({ catalog: z.literal('skills'), items: z.array(skillInfoSchema) }),
  ]),
  'provider.status': z.object({ statuses: z.array(providerStatusSchema) }),
  'usage.updated': z.object({ usage: providerUsageSchema }),
  'settings.defaults': z.object({ defaults: plainRecord }),
  error: messageOnly,
  'browser.error': messageOnly,
  'mission.features': z.object({
    appSessionId: z.string(),
    features: z.array(bridgeFeatureSchema),
  }),
  'mission.progress': z.object({ appSessionId: z.string(), entries: progressArrSchema }),
  'session.child': z.object({
    event: z.literal('upserted'),
    child: childSessionSummarySchema,
    runtimeAvailable: z.boolean(),
    runtimeGeneration: nonNegInt,
  }),
  'sessions.list': z.object({
    sessions: z.array(sessionSummarySchema),
    catalogComplete: z.boolean().optional(),
    outsideDroidSessionsPruned: posInt.optional(),
  }),
  'session.history': z
    .object({
      appSessionId: z.string(),
      childSessionId: z.string().optional(),
      mode: z.enum(['replace', 'prepend', 'refresh', 'slice']).optional(),
      turnRange: transcriptTurnRangeSchema.optional(),
      turnOutline: z.array(transcriptTurnOutlineSchema).optional(),
      pullRequestUpdates: z.array(timedPullRequestUpdateSchema).optional(),
      progress: progressArrSchema,
      transcripts: z.array(transcriptEventSchema),
    })
    .refine(
      (h) =>
        (h.mode !== 'refresh' ||
          (typeof h.childSessionId === 'string' && h.childSessionId.length > 0)) &&
        (h.mode !== 'slice' || h.turnRange !== undefined) &&
        (h.pullRequestUpdates === undefined || h.childSessionId === undefined),
    ),
  'session.history.error': z.object({
    appSessionId: z.string(),
    childSessionId: z.string().optional(),
    message: z.string(),
    turnRange: transcriptTurnRangeSchema.optional(),
  }),
  'sessions.searchResults': z.object({
    requestId: z.string(),
    results: recordArrSchema,
    indexingIncomplete: z.boolean(),
  }),
  'sessions.nativeList': z.object({
    requestId: z.string(),
    sessions: z.array(
      z.object({
        provider: z.enum(NATIVE_IMPORT_PROVIDERS),
        nativeSessionId: nonEmptyStr,
        title: z.string(),
        cwd: z.string(),
        updatedAt: finiteNum,
        preview: z.string().optional(),
        modelId: z.string().optional(),
        droidProfile: droidProfileSchema.optional(),
        existingAppSessionId: nonEmptyStr.optional(),
      }),
    ),
    exactLookup: z
      .object({
        nativeSessionId: nonEmptyStr,
        checkedProviders: z.array(z.enum(NATIVE_IMPORT_PROVIDERS)),
      })
      .optional(),
  }),
  'sessions.nativeImported': z.discriminatedUnion('ok', [
    z.object({
      requestId: z.string(),
      ok: z.literal(true),
      session: sessionSummarySchema,
      alreadyImported: z.boolean().optional(),
    }),
    z.object({
      requestId: z.string(),
      ok: z.literal(false),
      message: z.string(),
    }),
  ]),
  'history.persistenceRecovered': z.object({}),
  'history.list': z.object({ sessions: z.array(sessionHistoryEntrySchema) }),
  'browser.updated': z.object({ state: browserStateSchema }),
  'chats.organization': z.object({
    chats: z.record(z.string(), chatOrganizationSchema),
    imported: z.boolean(),
  }),
  'computerUse.apps': z.object({
    apps: z.array(computerUseAppSchema),
    others: z.enum(COMPUTER_USE_LEVELS),
    cursor: z.enum(AGENT_CURSORS),
    proposed: z.array(computerUseAppSchema.extend({ agent: z.string(), reason: z.string() })),
  }),
  'computerUse.installed': z.object({
    apps: z.array(computerUseAppSchema.omit({ level: true })),
  }),
  'computerUse.picture': computerUsePictureSchema,
  'needsYou.items': z.object({ items: z.array(needsYouItemSchema) }),
  'suggestions.settings': z.object({
    settings: z.object({
      predictions: z.boolean(),
      predictionModel: z
        .object({
          provider: z.enum(ANSWERING_PROVIDERS),
          modelId: z.string(),
          effort: reasoningEffortSchema.optional(),
        })
        .nullable(),
      tasks: z.boolean(),
      taskSearch: z.enum(TASK_SEARCHES),
      taskSearchModel: z
        .object({
          provider: z.enum(ANSWERING_PROVIDERS),
          modelId: z.string(),
          effort: reasoningEffortSchema.optional(),
        })
        .nullable(),
      leftOut: z.array(z.string()),
      tasksForgottenAt: z.number(),
    }),
  }),
  'suggestions.prediction': z.object({
    appSessionId: z.string(),
    prediction: z.string().nullable(),
  }),
  'suggestions.lastGuess': z.object({
    lastGuess: z.object({
      askedAt: z.number(),
      outcome: z.enum(GUESS_OUTCOMES),
      reason: z.string().optional(),
    }),
  }),
  'suggestions.tasks': z.object({
    cwd: z.string(),
    tasks: z.array(
      z.object({
        key: z.string(),
        kind: z.enum(['deferred', 'plan', 'promise', 'blocker', 'broken']),
        title: z.string(),
        quote: z.string(),
        prompt: z.string().optional(),
        saidBy: z.enum(['user', 'agent']).optional(),
        done: z.array(z.string()),
        left: z.array(z.string()),
        sources: z.array(
          z.object({
            appSessionId: z.string(),
            title: z.string(),
            turnId: z.string().optional(),
            ts: finiteNum,
          }),
        ),
        updatedAt: finiteNum,
      }),
    ),
  }),
  'suggestions.hidden': z.object({
    tasks: z.array(
      z.object({
        workspace: z.string(),
        key: z.string(),
        title: z.string(),
      }),
    ),
  }),
  'mcp.authRequested': z.object({ requestId: z.string() }),
  'mcp.catalog': z.object({
    requestId: z.string(),
    servers: recordArrSchema,
    tools: recordArrSchema,
    summary: plainRecord,
  }),
  'mcp.error': z.object({ requestId: z.string(), message: z.string() }),
  'automations.snapshot': z.object({ snapshot: automationSnapshotSchema }),
  'automations.result': automationBridgeEventSchema,
  'voice.answer': z.object({ appSessionId: z.string(), sdp: z.string(), attempt: z.string() }),
  'voice.state': z.object({ appSessionId: z.string(), status: z.enum(['live', 'closed']) }),
  'voice.transcript': z.object({
    appSessionId: z.string(),
    text: z.string(),
    role: z.enum(['user', 'assistant']),
    final: z.boolean(),
  }),
  'voice.voices': z.object({
    appSessionId: z.string(),
    voices: z.array(z.string()),
    defaultVoice: z.string().optional(),
  }),
  'voice.error': appAndMessage,
  ...libraryEventTable,
};

const serverEventSchemas = new Map<string, z.ZodTypeAny>(Object.entries(serverEventTable));

export function isServerEvent(value: unknown): value is ServerEvent {
  if (!isRecord(value)) return false;
  const tag = value['type'];
  if (typeof tag !== 'string') return false;
  return serverEventSchemas.get(tag)?.safeParse(value).success === true;
}
