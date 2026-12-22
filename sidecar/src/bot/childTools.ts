import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import type { ArtifactKind } from '@droidex/protocol';
import type { BotArtifactDestination, LibraryService } from '../library/LibraryService.js';
import { isCiWatch, withoutOwnFolder } from '../projects/gateApproval.js';
import { objectValue } from '../values.js';
import type { BotToolHandler } from './botMcpServer.js';
import type { BotService } from './BotService.js';
import {
  COALESCE_MS,
  activeChild,
  type BotChildLaunch,
  type BotInboxItem,
  type BotIntent,
  type BotRecord,
} from './botStore.js';
import { readChanges } from './childBase.js';
import {
  commitWork,
  pushWork,
  updateBranch,
  type PrOpenInput,
  type PrReplyInput,
} from './childGit.js';
import { askQuestionId, lastDelivery } from './childDeliveries.js';
import { recordOutput } from './commitments.js';
import { captureArtifactOrigin } from './evidence.js';
import { showEvent } from './timeline.js';
import type { BotWatches } from './watches.js';
import { readWorkspaceFile, reservedWorktree, type WorkspaceFile } from './workspaceFiles.js';

interface ChildToolContext {
  service: BotService;
  library?: Pick<LibraryService, 'saveArtifact' | 'readArtifact' | 'reconcileBotWrite'>;
  watches?: BotWatches;
  child: BotChildLaunch;
  requireCurrent: () => void;
  checkWorkspace: () => Promise<void>;
  /** Throws while the child may not be given work, as a pause has it. */
  requireDispatch: () => void;
  wake: () => void;
}

interface ReportInput {
  status: 'working' | 'done' | 'blocked' | 'needs-input';
  summary: string;
  next: string;
  head?: string;
  artifacts?: string[];
}

/** The row's own words for a report, whose text is the model's and stays in the timeline. */
const REPORT_PREVIEW: Record<ReportInput['status'], string> = {
  working: 'progress',
  done: 'its work done',
  blocked: 'that it is blocked',
  'needs-input': 'that it needs input',
};

interface AskInput {
  question: string;
  options?: string[];
}

interface SaveInput {
  title: string;
  kind?: ArtifactKind;
  content?: string;
  path?: string;
  artifactId?: string;
  expectedVersion?: number;
  review?: { pr: string; head: string };
}

interface ReadInput {
  artifactId: string;
  version: number;
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function scopeEffect(child: BotChildLaunch, name: string, payload: readonly unknown[]) {
  const fingerprint = hash(payload);
  return {
    actionId: `child:${child.appSessionId}:${String(child.epoch)}:${name}:${fingerprint}`,
    fingerprint,
  };
}

/**
 * The gate this exact request opens or repeats. An approval of it that ended
 * unspent, as a pause ends it, makes the next ask a new gate; no other request counts.
 */
function gateRequest(
  { decisions }: Readonly<BotRecord>,
  child: BotChildLaunch,
  request: readonly unknown[],
) {
  for (let attempt = 0; ; attempt += 1) {
    const key = scopeEffect(child, 'gate', attempt === 0 ? request : [...request, attempt]);
    const decisionId = `d_${hash(key.actionId).slice(0, 32)}`;
    const result = decisions.find(({ id }) => id === decisionId)?.result;
    if (result !== 'refused' && result !== 'grant-expired') return { key, decisionId };
  }
}

export function childToolHandlers(context: ChildToolContext): Record<string, BotToolHandler> {
  const { child, service } = context;
  const { appSessionId: chat, commitmentId } = child;
  const checked =
    (
      handler: (input: Record<string, unknown>, requireCurrent: () => void) => Promise<object>,
    ): BotToolHandler =>
    async (input, requireRuntime) => {
      const requireCurrent = () => {
        requireRuntime?.();
        context.requireCurrent();
      };
      requireCurrent();
      return await handler(input, requireCurrent);
    };

  /** A step on the child's branch or pull request, for a child that may work on now. */
  const works = (
    step: (input: Record<string, unknown>, requireCurrent: () => void) => Promise<object>,
  ) =>
    checked(async (input, requireCurrent) => {
      const requireWork = () => {
        requireCurrent();
        context.requireDispatch();
      };
      requireWork();
      await context.checkWorkspace();
      return step(input, requireWork);
    });
  const pullRequests = () => {
    if (!context.watches) throw new Error('Pull requests are unavailable here.');
    return context.watches;
  };

  return {
    changes_read: checked(async (input) => {
      await context.checkWorkspace();
      return readChanges(child, input.path as string | undefined);
    }),
    report: checked(async (input, requireCurrent) => {
      const { status, summary, next, head, artifacts } = input as unknown as ReportInput;
      const text = [
        `Child ${child.appSessionId} reported ${status}: ${summary}`,
        head && `Reported head: ${head}.`,
        artifacts?.length && `Reported artifacts: ${artifacts.join(', ')}.`,
        `Next: ${next}`,
      ]
        .filter(Boolean)
        .join(' ');
      // The same words after a new message are a new report; a repeated call is not.
      const answering = lastDelivery(service, child.appSessionId);
      const key = scopeEffect(child, 'report', [
        status,
        summary,
        next,
        head,
        artifacts,
        answering?.actionId,
      ]);
      const files =
        artifacts?.length && reservedWorktree(child) === 'available'
          ? artifacts.flatMap((artifact) => worktreeFile(child, artifact))
          : [];
      const reportId = await queue(context, text, key, requireCurrent, {
        record: (draft, at) => {
          const event = { commitmentId, at, chat, kind: 'report' as const, text: summary };
          showEvent(draft, event, `A child reported ${REPORT_PREVIEW[status]}.`);
          for (const file of files) recordWorkspaceOutput(draft, child, file, at);
        },
        // Progress leaves the answer owed, so a child that stops after it is still missed.
        ...(status === 'working'
          ? { key: `progress:${child.appSessionId}` }
          : answering && { destination: { answers: answering.actionId } }),
      });
      return { reportId };
    }),
    ask: checked(async (input, requireCurrent) => {
      const { question, options } = input as unknown as AskInput;
      const key = scopeEffect(child, 'ask', [question, options]);
      const questionId = askQuestionId(key.actionId);
      const text = `Child ${child.appSessionId} asked (${questionId}): ${question}${options ? ` Options: ${options.join(' / ')}.` : ''}`;
      await queue(context, text, key, requireCurrent, {
        record: (draft, at) => {
          const event = { commitmentId, at, chat, kind: 'question' as const, text: question };
          showEvent(draft, event, 'A child asked Bot a question.');
        },
      });
      return { questionId, state: 'queued' };
    }),
    commit: works((input, requireWork) =>
      commitWork(child, input as { message: string; paths?: string[] }, requireWork),
    ),
    branch_update: works((input, requireWork) =>
      updateBranch(child, input.base as string | undefined, requireWork),
    ),
    push: works((_input, requireWork) => pushWork(child, requireWork)),
    pr_open: works((input, requireWork) =>
      pullRequests().openPr(child, input as unknown as PrOpenInput, requireWork),
    ),
    pr_update: works((input, requireWork) => pullRequests().updatePr(child, input, requireWork)),
    pr_reply: works((input, requireWork) =>
      pullRequests().replyOnPr(child, input as unknown as PrReplyInput, requireWork),
    ),
    request_gate: checked(async (input, requireCurrent) => {
      if (child.kind !== 'implement')
        throw new Error('This assignment cannot request a write gate.');
      const { action, reason, ...request } = input as {
        action: string;
        command?: string;
        reason: string;
      };
      // As the step itself will read, so the grant matches it.
      const command = request.command && withoutOwnFolder(request.command, child.workspace.cwd);
      if (command && isCiWatch(command))
        throw new Error(
          'DROIDEX watches the pull request and brings you what fails, so do not wait for its checks.',
        );
      // A policy edit withdraws an open gate, so asking again under the new policy is a new gate.
      const policyRevision = service.peek((bot) => bot.policyRevision);
      const { key, decisionId } = service.peek((bot) =>
        gateRequest(bot, child, [action, command, reason, policyRevision]),
      );
      const decision = await service.openDecision(
        {
          id: decisionId,
          policyRevision,
          commitmentId: child.commitmentId,
          bindingEpoch: child.epoch,
          subject: {
            kind: 'gate-request',
            chat: child.appSessionId,
            toolCallId: decisionId,
            action,
            ...(command && { command }),
            reason,
          },
        },
        requireCurrent,
      );
      const item: Omit<BotInboxItem, 'id' | 'at'> = {
        source: 'decision',
        commitmentId: child.commitmentId,
        text: `Child ${child.appSessionId} requested a user decision (${decisionId}) for "${action}": ${reason}`,
      };
      await service.queueInboxItem(item, Date.now() + COALESCE_MS, { key, requireCurrent });
      context.wake();
      return { decisionId, state: decision.state };
    }),
    artifact_save: checked((input, requireCurrent) =>
      saveArtifact(context, input as unknown as SaveInput, requireCurrent),
    ),
    artifact_read: checked((input) => {
      const { artifactId, version } = input as unknown as ReadInput;
      if (!service.peek((bot) => ownsArtifact(bot, child, artifactId, version)))
        throw new Error('Only exact Library versions recorded on this commitment can be read.');
      const value = readVersion(libraryFor(context), artifactId, version);
      const { title, kind } = value.artifact;
      return Promise.resolve({
        artifactId,
        version,
        title,
        kind,
        content: value.content,
        truncated: value.truncated,
      });
    }),
  };
}

async function queue(
  { child, service, wake }: ChildToolContext,
  text: string,
  effectKey: ReturnType<typeof scopeEffect>,
  requireCurrent: () => void,
  {
    key,
    destination,
    record,
  }: {
    key?: string;
    destination?: BotIntent['destination'];
    record?: (draft: BotRecord, at: number) => void;
  } = {},
): Promise<string> {
  const id = await service.queueInboxItem(
    {
      source: 'child',
      commitmentId: child.commitmentId,
      text,
      ...(key && { key }),
    },
    Date.now() + COALESCE_MS,
    { key: effectKey, requireCurrent, destination, record },
  );
  wake();
  return id;
}

/** A reported artifact that is a file in the child's worktree. Anything else stays a claim in the report. */
function worktreeFile(child: BotChildLaunch, artifact: string): WorkspaceFile[] {
  const { cwd } = child.workspace;
  try {
    return [readWorkspaceFile(resolve(cwd, artifact), cwd)];
  } catch {
    return [];
  }
}

function recordWorkspaceOutput(
  draft: BotRecord,
  { appSessionId: chat, commitmentId, workspace }: BotChildLaunch,
  { path, sha256 }: WorkspaceFile,
  createdAt: number,
): void {
  const recorded = draft.outputs.some(
    (output) =>
      output.commitmentId === commitmentId &&
      output.ref.kind === 'workspace' &&
      output.ref.path === path &&
      output.sha256 === sha256,
  );
  if (recorded) return;
  const ref = { kind: 'workspace' as const, outputId: `o_${randomUUID()}`, path };
  const title = relative(workspace.cwd, path);
  recordOutput(draft, { ref, commitmentId, chat, title, createdAt, sha256 });
}

function libraryFor({ library }: ChildToolContext) {
  if (!library) throw new Error('Library is unavailable for this child.');
  return library;
}

function readVersion(library: ReturnType<typeof libraryFor>, artifactId: string, version: number) {
  const result = library.readArtifact(artifactId, version);
  if (result.artifact.id !== artifactId || result.artifact.archived || result.version !== version)
    throw new Error('That exact Library output is unavailable.');
  return result;
}

function ownsArtifact(
  bot: Readonly<BotRecord>,
  child: BotChildLaunch,
  artifactId: string,
  version: number,
) {
  return (
    bot.commitments
      .find(({ commitmentId }) => commitmentId === child.commitmentId)
      ?.outputs.some(
        (ref) => ref.kind === 'library' && ref.artifactId === artifactId && ref.version === version,
      ) ?? false
  );
}

async function saveArtifact(
  context: ChildToolContext,
  input: SaveInput,
  requireCurrent: () => void,
) {
  const { child, service } = context;
  const library = libraryFor(context);
  const { title, kind, content, path, artifactId, expectedVersion, review } = input;
  if ((content === undefined) === (path === undefined) || (path !== undefined && !isAbsolute(path)))
    throw new Error(
      'Provide either inline content or an absolute file path inside the child worktree.',
    );
  if ((artifactId === undefined) !== (expectedVersion === undefined))
    throw new Error('To add a version, pass both artifactId and expectedVersion.');
  const request = scopeEffect(child, 'artifact_save', [
    title,
    kind,
    content,
    path,
    artifactId,
    expectedVersion,
    ...(review ? [review] : []),
  ]);
  const prior = service.peek(({ intents }) =>
    intents
      .filter(
        ({ actionId }) =>
          actionId === request.actionId || actionId.startsWith(`${request.actionId}:`),
      )
      .reverse(),
  );
  const destinationFor = (intent: BotIntent): BotArtifactDestination => {
    const target = objectValue(intent.destination);
    if (typeof target?.artifactId !== 'string')
      throw new Error('The Library write has no saved destination.');
    const fixed = {
      artifactId: target.artifactId,
      commitmentId: child.commitmentId,
      writeKey: intent.actionId,
      allowedSourceRoots: [child.workspace.cwd],
    };
    const base =
      typeof target.expectedVersion === 'number' ? target.expectedVersion : expectedVersion;
    return base === undefined
      ? { ...fixed, kind: 'new' }
      : { ...fixed, kind: 'version', expectedVersion: base };
  };
  const record = async (
    intent: BotIntent,
    destination: BotArtifactDestination,
    version: number,
  ) => {
    const saved = readVersion(library, destination.artifactId, version);
    if (!saved.objectPath) throw new Error('Library could not verify the saved output.');
    const ref = { kind: 'library' as const, artifactId: destination.artifactId, version };
    const { appSessionId: chat, commitmentId } = child;
    const output = { ref, commitmentId, chat, title: saved.artifact.title };
    await service.recordChildArtifact(intent, output, requireCurrent);
    return ref;
  };
  // Settle a Library write that survived an interrupted Bot receipt before making another write.
  let previousVersion: { artifactId: string; version: number } | undefined;
  for (const intent of prior) {
    const destination = destinationFor(intent);
    const saved = library.reconcileBotWrite(destination);
    if (!saved) continue;
    if (intent.state === 'queued') return record(intent, destination, saved.version);
    previousVersion ??= { artifactId: destination.artifactId, version: saved.version };
  }
  if (path) await context.checkWorkspace();
  requireCurrent();
  const observed = await captureArtifactOrigin(context, child, review, requireCurrent);
  const fingerprint = hash([request.fingerprint, observed]);
  const key = { actionId: `${request.actionId}:${fingerprint}`, fingerprint };
  const baseVersion = expectedVersion ?? previousVersion?.version;
  const targetId = artifactId ?? previousVersion?.artifactId ?? randomUUID();
  const { intent } = await service.reserveEffect(
    key,
    { artifactId: targetId, ...(baseVersion !== undefined && { expectedVersion: baseVersion }) },
    () => {
      requireCurrent();
      if (
        baseVersion !== undefined &&
        !service.peek((bot) => ownsArtifact(bot, child, targetId, baseVersion))
      )
        throw new Error(
          'Only this commitment’s recorded Library outputs can receive a new version.',
        );
    },
    observed,
  );
  requireCurrent();
  const destination = destinationFor(intent);
  const replay = library.reconcileBotWrite(destination);
  if (replay) return record(intent, destination, replay.version);
  const current = await captureArtifactOrigin(context, child, review, requireCurrent);
  if (hash([request.fingerprint, current]) !== fingerprint)
    throw new Error('The worktree or reviewed head changed before the artifact was saved; retry.');
  requireCurrent();
  const version =
    library.reconcileBotWrite(destination)?.version ??
    library.saveArtifact({
      title,
      kind: kind ?? (review ? 'doc' : undefined),
      content,
      sourcePath: path,
      botDestination: destination,
      authorKind: 'agent',
      appSessionId: child.appSessionId,
      provider: child.settings.login.provider,
      modelId: service.peek((bot) => activeChild(bot, child.appSessionId))?.settings.modelId,
      threadTitle: child.title,
    }).currentVersion;
  return record(intent, destination, version);
}
