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
  type BotIntent,
  type BotRecord,
} from './botStore.js';
import { readChanges } from './childBase.js';
import { askQuestionId, lastDelivery } from './childDeliveries.js';
import { recordOutput } from './commitments.js';
import { dropGoneRequests, type BotDecisions } from './decisions.js';
import { captureArtifactOrigin } from './evidence.js';
import { readOutput, readVersion, type OutputInput } from './outputs.js';
import type { PrReplyInput } from './prReply.js';
import { showEvent } from './timeline.js';
import type { BotWatches } from './watches.js';
import { readWorkspaceFile, reservedWorktree, type WorkspaceFile } from './workspaceFiles.js';

interface ChildToolContext {
  service: BotService;
  library?: Pick<LibraryService, 'saveArtifact' | 'readArtifact' | 'reconcileBotWrite'>;
  watches?: Pick<BotWatches, 'findPr' | 'readEvidencePr' | 'replyOnPr'>;
  decisions?: BotDecisions;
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

/** A command shows no gate that sits in a script it runs, so the child says so itself. */
const NOT_GATED =
  "Nothing in this command is the user's to allow, so no card was opened. If it does something of theirs that it does not show, such as a deploy inside a script, call request_gate again without command. Otherwise run it yourself now.";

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
  reviewOf?: string;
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
function gateDecisionId(
  { decisions }: Readonly<BotRecord>,
  child: BotChildLaunch,
  request: readonly unknown[],
): string {
  for (let attempt = 0; ; attempt += 1) {
    const key = scopeEffect(child, 'gate', attempt === 0 ? request : [...request, attempt]);
    const decisionId = `d_${hash(key.actionId).slice(0, 32)}`;
    const known = decisions.find(({ id }) => id === decisionId);
    const hasEnded =
      known?.state === 'expired' ||
      known?.result === 'refused' ||
      known?.result === 'grant-expired';
    if (!hasEnded) return decisionId;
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

  return {
    changes_read: checked(async (input) => {
      await context.checkWorkspace();
      return readChanges(child, input.path as string | undefined);
    }),
    report: checked(async (input, requireCurrent) => {
      const { status, summary, next, head, artifacts } = input as unknown as ReportInput;
      // Read first: a message that cuts this turn short meanwhile is not what it answers.
      const answering = lastDelivery(service, child.appSessionId);
      // Bot then hears of the pull request along with the work.
      if (status !== 'working') await context.watches?.findPr(child);
      const text = [
        `Child ${child.appSessionId} reported ${status}: ${summary}`,
        head && `Reported head: ${head}.`,
        artifacts?.length && `Reported artifacts: ${artifacts.join(', ')}.`,
        // Home checks it there rather than in the user's own checkout.
        status === 'done' && child.kind === 'implement' && `It worked in ${child.workspace.cwd}.`,
        `Next: ${next}`,
      ]
        .filter(Boolean)
        .join(' ');
      // The same words after a new message are a new report; a repeated call is not.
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
          showEvent(draft, event, `An agent reported ${REPORT_PREVIEW[status]}.`);
          for (const file of files) recordWorkspaceOutput(draft, child, file, at);
          if (status === 'done') dropGoneRequests(draft, chat, at);
        },
        // Progress leaves the answer owed, so a child that stops after it is still missed.
        ...(status === 'working'
          ? { key: `progress:${child.appSessionId}` }
          : answering && {
              destination: {
                answers: answering.actionId,
                ...(status === 'done' && { done: true }),
              },
            }),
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
          showEvent(draft, event, 'An agent asked Bot a question.');
        },
      });
      return { questionId, state: 'queued' };
    }),
    pr_reply: checked((input, requireCurrent) => {
      if (!context.watches) throw new Error('Pull requests are unavailable here.');
      return context.watches.replyOnPr(child, input as unknown as PrReplyInput, () => {
        requireCurrent();
        context.requireDispatch();
      });
    }),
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
      if (command && (await context.decisions?.isUngated(child, command)))
        return { state: 'not-gated', next: NOT_GATED };
      // A policy edit withdraws an open gate, so asking again under the new policy is a new gate.
      const policyRevision = service.peek((bot) => bot.policyRevision);
      const decisionId = service.peek((bot) =>
        gateDecisionId(bot, child, [action, command, reason, policyRevision]),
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
        () =>
          `Child ${child.appSessionId} requested a user decision (${decisionId}) for "${action}": ${reason}`,
      );
      context.wake();
      return { decisionId, state: decision.state };
    }),
    artifact_save: checked((input, requireCurrent) =>
      saveArtifact(context, input as unknown as SaveInput, requireCurrent),
    ),
    artifact_read: checked((input) =>
      Promise.resolve(readOutput(service, context.library, input as unknown as OutputInput)),
    ),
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

/** A reported artifact that is a file in the child's folder. Anything else stays a claim in the report. */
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
  recordOutput(draft, { ref, type: 'file', commitmentId, chat, title, createdAt, sha256 });
}

function libraryFor({ library }: ChildToolContext) {
  if (!library) throw new Error('Library is unavailable for this child.');
  return library;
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
  const { title, kind, content, path, artifactId, expectedVersion, reviewOf } = input;
  if ((content === undefined) === (path === undefined) || (path !== undefined && !isAbsolute(path)))
    throw new Error(
      'Provide either inline content or an absolute path of a file in the folder you work in.',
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
    ...(reviewOf ? [reviewOf] : []),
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
    const { kind: type, title } = saved.artifact;
    const output = { ref, type, commitmentId, chat, title };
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
  const observed = await captureArtifactOrigin(context, child, reviewOf, requireCurrent);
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
  const current = await captureArtifactOrigin(context, child, reviewOf, requireCurrent);
  if (hash([request.fingerprint, current]) !== fingerprint)
    throw new Error('The worktree or reviewed head changed before the artifact was saved; retry.');
  requireCurrent();
  const version =
    library.reconcileBotWrite(destination)?.version ??
    library.saveArtifact({
      title,
      kind: kind ?? (reviewOf ? 'doc' : undefined),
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
