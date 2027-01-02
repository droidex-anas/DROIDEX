import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import type { ArtifactKind } from '@droidex/protocol';
import type { BotArtifactDestination, LibraryService } from '../library/LibraryService.js';
import { objectValue } from '../values.js';
import type { BotToolHandler } from './botMcpServer.js';
import type { BotService } from './BotService.js';
import {
  COALESCE_MS,
  activeChild,
  ownerOf,
  type BotChildLaunch,
  type BotIntent,
  type BotRecord,
  helpersOf,
} from './botStore.js';
import { branchOf, catchUp, readChanges } from './childBase.js';
import { askQuestionId, doneKey, lastDelivery } from './childDeliveries.js';
import { hearsFromHelper, helperAtWork } from './childSupervision.js';
import { recordOutput } from './commitments.js';
import { dropGoneRequests } from './decisions.js';
import { captureArtifactOrigin } from './evidence.js';
import { readOutput, readVersion, type OutputInput } from './outputs.js';
import type { PrReplyInput } from './prReply.js';
import { teammateAtWork } from './workerAsks.js';
import { showEvent } from './timeline.js';
import type { BotWatches } from './watches.js';
import { readWorkspaceFile, reservedWorktree, type WorkspaceFile } from './workspaceFiles.js';

export interface ChildToolContext {
  service: BotService;
  library?: Pick<LibraryService, 'saveArtifact' | 'readArtifact' | 'reconcileBotWrite'>;
  watches?: Pick<BotWatches, 'findPr' | 'readEvidencePr' | 'replyOnPr'>;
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
  wake?: boolean;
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

export function childToolHandlers(context: ChildToolContext): Record<string, BotToolHandler> {
  const { child, service } = context;
  const { appSessionId: chat, commitmentId } = child;
  const branch = branchOf(child);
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
      const { path, since } = input as { path?: string; since?: string };
      if (since === undefined) return readChanges(child, path);
      const helped = service.peek((bot) => ownerOf(bot, chat));
      const theirs = helped && branchOf(helped);
      if (theirs === undefined)
        throw new Error(
          'Leave since out: it is for a helper, to see what its agent did meanwhile.',
        );
      return readChanges(child, path, { since, head: await catchUp(child, theirs) });
    }),
    report: checked(async (input, requireCurrent) => {
      const { status, summary, next, wake, head, artifacts } = input as unknown as ReportInput;
      // Read first: a message that cuts this turn short meanwhile is not what it answers.
      const answering = lastDelivery(service, child.appSessionId);
      // Bot then hears of the pull request along with the work.
      if (status !== 'working') await context.watches?.findPr(child);
      const text = [
        `Child ${child.appSessionId} reported ${status}: ${summary}`,
        head && `Reported head: ${head}.`,
        artifacts?.length && `Reported artifacts: ${artifacts.join(', ')}.`,
        // Home checks it there rather than in the user's own checkout.
        status === 'done' &&
          child.kind === 'implement' &&
          `It worked in ${child.workspace.cwd}${child.owner && branch ? `, on ${branch}` : ''}.`,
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
        ...(status === 'working' && wake ? [wake] : []),
      ]);
      const files =
        artifacts?.length && reservedWorktree(child) === 'available'
          ? artifacts.flatMap((artifact) => worktreeFile(child, artifact))
          : [];
      // Progress shows on the job. Home hears it when it asked, or when it changes the plan.
      const heard = status === 'working' && !wake ? undefined : text;
      const reportId = await queue(context, heard, key, requireCurrent, {
        record: (draft, at) => {
          if (status === 'done') requireHelpersDone(draft, chat);
          const event = { commitmentId, at, chat, kind: 'report' as const, text: summary };
          showEvent(draft, event, `An agent reported ${REPORT_PREVIEW[status]}.`);
          for (const file of files) recordWorkspaceOutput(draft, child, file, at);
          if (status === 'done') dropGoneRequests(draft, chat, at);
        },
        // Progress leaves the answer owed, so a child that stops after it is still missed.
        ...(status === 'working'
          ? { key: `progress:${child.appSessionId}` }
          : answering && {
              ...(status === 'done' && { key: doneKey(chat) }),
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
    artifact_save: checked((input, requireCurrent) =>
      saveArtifact(context, input as unknown as SaveInput, requireCurrent),
    ),
    artifact_read: checked((input) =>
      Promise.resolve(readOutput(service, context.library, input as unknown as OutputInput)),
    ),
  };
}

/** What a helper says next could change what the agent it helps would report. */
function requireHelpersDone(bot: Readonly<BotRecord>, chat: string): void {
  // Nothing starts it by itself, unless DROIDEX does so now.
  const unstarted = helpersOf(bot, chat).find(({ state }) => state === 'queued')?.child;
  if (unstarted)
    throw new Error(
      `Your helper ${unstarted.appSessionId} (${unstarted.title}) has not started. Start it again with the inputs chat_read shows, or give it up with chat_stop.`,
    );
  if (!hearsFromHelper(bot, chat)) return;
  const helper = helperAtWork(bot, chat);
  if (helper)
    throw new Error(
      `Your helper ${helper.appSessionId} (${helper.title}) is still at work. End your turn to wait for it, since its report wakes you, or stop it with chat_stop.`,
    );
  const teammate = teammateAtWork(bot, chat);
  if (teammate)
    throw new Error(
      `Teammate ${teammate} is still answering. End your turn to wait for it, since its answer wakes you.`,
    );
  throw new Error(
    'News from a helper or teammate is on its way to you. End your turn: it wakes you.',
  );
}

async function queue(
  { child, service, wake }: ChildToolContext,
  text: string | undefined,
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
    text === undefined
      ? undefined
      : {
          source: 'child',
          about: child.appSessionId,
          commitmentId: child.commitmentId,
          text,
          ...(key && { key }),
        },
    Date.now() + COALESCE_MS,
    { key: effectKey, requireCurrent, destination, record },
  );
  if (text !== undefined) wake();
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
