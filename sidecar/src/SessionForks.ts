import { setImmediate } from 'node:timers/promises';
import { harnessNames, ULTRACODE_UNSUPPORTED } from './providers/harnessNames.js';
import { branchConversation, ChangedFiles } from './branchConversation.js';
import { formatBranchPrompt } from './branchPrompt.js';
import { hasSessionTools } from './chatMcpServers.js';
import { resolveSessionChain, sessionFilePath } from './history.js';
import {
  HARNESSES,
  type ClientCommand,
  type ServerEvent,
  type SessionLineage,
  type SessionSummary,
  type TranscriptEvent,
  type ProviderKind,
} from '@droidex/protocol';
import type { LiveSession, SessionBranch, SessionCreateCommand } from './SessionLifecycle.js';
import type { SessionFileChange } from './sessionFileCache.js';
import { errMsg } from './errors.js';
import { locateNativeDroidSessionFile } from './nativeSessionImport.js';
import type { SessionLineageStore } from './sessionLineage.js';
import { formatSideChatPrompt } from './sideChatPrompt.js';
import {
  MAX_SESSION_BYTES,
  parseTranscriptLines,
  SessionTranscriptReader,
} from './sessionTranscript.js';
import type { SessionRegistry, SessionSummaryPatch } from './SessionRegistry.js';
import {
  forkedTranscript,
  writeForkedTranscript,
  type ForkedTranscript,
} from './providers/ProviderTranscriptFile.js';
import type { Provider, ProviderForkHandle, ProviderModelSettings } from './providers/session.js';

type SessionForkCommand = Extract<ClientCommand, { type: 'session.fork' }>;

const SLICE_LINES = 128;

export interface SessionForksDependencies {
  provider: (kind: ProviderKind) => Provider;
  registry: Pick<
    SessionRegistry<LiveSession>,
    'getLive' | 'resolveSummary' | 'updateStoredSummary'
  >;
  lineage: SessionLineageStore;
  // Indexes one session file now, or scans for every file when given null.
  indexSessionFiles: (change: SessionFileChange | null) => Promise<void>;
  // A session's DROIDEX transcript, behind every line its writer has queued.
  readTranscript: (appSessionId: string) => Promise<string>;
  // The settings owner's model change: it reaches the provider as well as the stored row.
  updateModel: (appSessionId: string, settings: ProviderModelSettings) => Promise<boolean>;
  admitForkOpen: (cwd: string | undefined) => (() => void) | undefined;
  beginForkOpen: (appSessionId: string) => void;
  endForkOpen: (appSessionId: string) => void;
  isCloseRequested: (appSessionId: string) => boolean;
  isShutdownStarted: () => boolean;
  create: (command: SessionCreateCommand, branch: SessionBranch) => Promise<void>;
  send: (appSessionId: string, text: string) => Promise<void>;
  emit: (event: ServerEvent) => void;
  emitError: (error: {
    code: string;
    clientRef?: string;
    appSessionId?: string;
    message: string;
  }) => void;
}

// Native copies preserve the provider's full context. Devin and OpenCode copies
// also carry an app-owned transcript seed; cross-provider branches and streaming
// sources start with context.
export class SessionForks {
  constructor(private readonly d: SessionForksDependencies) {}

  async fork(command: SessionForkCommand): Promise<void> {
    let copy: ProviderForkHandle | undefined;
    let releaseFork: (() => void) | undefined;
    try {
      const source = this.forkableSource(command);
      // The copy inherits the source cwd, so it pins that checkout exactly as
      // a create or resume would: cleanup cannot commit underneath an in-flight
      // fork, and a committed or foreign-owned removal refuses it outright.
      releaseFork = this.d.admitForkOpen(source.cwd);
      if (!releaseFork) throw new Error('This workspace is being removed right now.');
      const lineage: SessionLineage = {
        kind: command.lineage,
        sourceAppSessionId: source.appSessionId,
        forkedAt: Date.now(),
      };
      const provider = command.provider ?? source.provider;
      if (command.ultracode !== undefined && !HARNESSES[provider].models.ultracode)
        throw new Error(ULTRACODE_UNSUPPORTED);
      if (provider === source.provider && !this.isStreaming(source)) {
        copy = await this.copyConversation(command, source, lineage);
      } else {
        await this.branchFromTranscript(command, source, provider, lineage);
      }
    } catch (error) {
      this.d.emitError({
        code: 'session.create_failed',
        clientRef: command.clientRef,
        message: errMsg(error),
      });
    }
    try {
      // Outside the fork's own failure path: the copy exists by now, so a model
      // or a send that fails is that chat's error, not a failed fork.
      if (copy) await this.openCopy(copy, command);
    } finally {
      // A stored copy has no runtime to pin its checkout until its first
      // prompt opens one, so admission holds through that open.
      releaseFork?.();
    }
  }

  private async openCopy(copy: ProviderForkHandle, command: SessionForkCommand): Promise<void> {
    try {
      if (this.d.isCloseRequested(copy.providerSessionId)) return;
      if (command.modelId && !(await this.applyPickedModel(copy.providerSessionId, command)))
        return;
      // The renderer can close the announced copy while its model is being applied.
      if (this.d.isCloseRequested(copy.providerSessionId)) return;
      const request = command.prompt?.trim();
      if (request)
        await this.d.send(copy.providerSessionId, firstMessage(command.lineage, request));
    } finally {
      this.d.endForkOpen(copy.providerSessionId);
      // Resume owns a transferred client; failed or unopened copies release it.
      await copy.release?.();
    }
  }

  // A model picked for the copy replaces the source's and its effort, since an
  // effort only means something for the model it was chosen with.
  private async applyPickedModel(
    appSessionId: string,
    command: SessionForkCommand,
  ): Promise<boolean> {
    try {
      return await this.d.updateModel(appSessionId, {
        modelId: command.modelId,
        reasoningEffort: command.reasoningEffort ?? null,
      });
    } catch (error) {
      this.d.emitError({
        code: 'session.settings_failed',
        appSessionId,
        message: `Could not switch the copied chat's model: ${errMsg(error)}`,
      });
      return false;
    }
  }

  // A turn in progress has no settled copy yet: the provider would copy half
  // an answer. A fork waits for it; a side chat is asked about the work while
  // it runs, so it branches from the settled transcript instead of copying.
  private forkableSource(command: SessionForkCommand): SessionSummary {
    const source = this.d.registry.resolveSummary(command.appSessionId);
    if (!source) throw new Error('This chat is no longer available to fork.');
    if (command.lineage === 'fork' && this.isStreaming(source)) {
      throw new Error('Wait for the current turn to finish before forking this chat.');
    }
    return source;
  }

  private isStreaming(source: SessionSummary): boolean {
    return this.d.registry.getLive(source.appSessionId)?.summary.streaming === true;
  }

  private async copyConversation(
    command: SessionForkCommand,
    source: SessionSummary,
    lineage: SessionLineage,
  ): Promise<ProviderForkHandle> {
    const live = this.d.registry.getLive(source.appSessionId);
    const seeded = HARNESSES[source.provider].seedsForks
      ? await this.transcriptForkSeed(source, command.forkPointId)
      : undefined;
    this.requireUnchanged(source, live);
    let transcript = seeded?.transcript ?? null;
    const handle = await this.d.provider(source.provider).fork({
      providerSessionId: source.providerSessionId ?? source.appSessionId,
      ...(source.droidProfile ? { droidProfile: source.droidProfile } : {}),
      ...(source.resumeId ? { resumeId: source.resumeId } : {}),
      ...(source.compactedFromProviderSessionIds
        ? { compactedFromProviderSessionIds: source.compactedFromProviderSessionIds }
        : {}),
      ...(source.cwd ? { cwd: source.cwd } : {}),
      title: command.title,
      ...(live ? { live: live.session } : {}),
      ...(command.forkPointId ? { forkPointId: command.forkPointId } : {}),
      ...(seeded ? { transcriptSeed: seeded.seed } : {}),
    });
    try {
      this.d.beginForkOpen(handle.providerSessionId);
      // Droid writes its copy where its own sessions live. Every other provider's
      // scrollback is DROIDEX's transcript file, which is copied beside it.
      if (source.provider !== 'droid') {
        this.requireUnchanged(source, live);
        if (!transcript) {
          const stored = await this.d.readTranscript(source.appSessionId);
          this.requireUnchanged(source, live);
          transcript = forkedTranscript(source.appSessionId, stored, command.forkPointId);
        }
      }
      const appSessionId = handle.providerSessionId;
      let change: SessionFileChange | null = null;
      if (transcript) {
        change = {
          providerSessionId: appSessionId,
          path: await writeForkedTranscript(transcript, {
            appSessionId,
            title: command.title,
            ...(handle.resumeId ? { resumeId: handle.resumeId } : {}),
            ...(handle.forkPointRenames ? { forkPointRenames: handle.forkPointRenames } : {}),
            dropContextWindow: changesModel(command, source),
          }),
        };
      } else if (source.provider === 'droid') {
        const located = locateNativeDroidSessionFile(appSessionId, source.droidProfile);
        if (located) change = { providerSessionId: appSessionId, path: located.path };
      }
      // Recorded before the copy is indexed, so the list that indexing publishes
      // already keeps a side chat out of the sidebar.
      this.d.lineage.record(appSessionId, lineage);
      await this.d.indexSessionFiles(change);
      // The stored row makes the copy a DROIDEX chat and carries the source's
      // settings, which the provider's file does not always hold. Read now: the
      // user may have lowered its autonomy while it was being copied.
      const stored = await this.d.registry.updateStoredSummary(
        appSessionId,
        copiedSettings(command, this.d.registry.resolveSummary(source.appSessionId) ?? source),
        { claimProjectThread: true },
      );
      const session = stored && this.d.registry.resolveSummary(appSessionId);
      if (!session) throw new Error('The copied chat could not be found after forking.');
      this.d.emit({ type: 'session.forked', clientRef: command.clientRef, session });
      return handle;
    } catch (error) {
      this.d.endForkOpen(handle.providerSessionId);
      await handle.release?.();
      throw error;
    }
  }

  private async transcriptForkSeed(
    source: SessionSummary,
    forkPointId?: string,
  ): Promise<{ transcript: ForkedTranscript; seed: string }> {
    const providerName = harnessNames[source.provider];
    let stored: string;
    try {
      stored = await this.d.readTranscript(source.appSessionId);
    } catch (error) {
      throw new Error(`Cannot fork ${providerName}: the app-owned transcript is unavailable.`, {
        cause: error,
      });
    }
    if (!stored.trim())
      throw new Error(`Cannot fork ${providerName}: the app-owned transcript is empty.`);
    const transcript = forkedTranscript(source.appSessionId, stored, forkPointId);
    const events = parseTranscriptLines(
      source.appSessionId,
      source.providerSessionId ?? source.appSessionId,
      newestLines(transcript.lines, MAX_SESSION_BYTES),
      'primary',
      true,
    );
    const seed = branchConversation(events);
    if (!seed.trim())
      throw new Error(`Cannot fork ${providerName}: the app-owned transcript is empty.`);
    return { transcript, seed };
  }

  private async branchFromTranscript(
    command: SessionForkCommand,
    source: SessionSummary,
    provider: ProviderKind,
    lineage: SessionLineage,
  ): Promise<void> {
    const request = command.prompt?.trim();
    if (!request) throw new Error('A chat branched from a transcript needs a first message.');
    await this.d.create(
      {
        type: 'session.create',
        clientRef: command.clientRef,
        ...(source.cwd ? { cwd: source.cwd } : {}),
        title: command.title,
        goal: request,
        sessionPurpose: 'chat',
        provider,
        ...(provider === 'droid' && source.provider === 'droid' && source.droidProfile
          ? { droidProfile: source.droidProfile }
          : {}),
        interactionMode: source.interactionMode === 'spec' ? 'spec' : 'auto',
        autonomy: source.autonomy,
        ...(provider === source.provider
          ? { ...modelSettings(command, source), ...chatPreferences(command, source) }
          : pickedModelSettings(command)),
      },
      {
        lineage,
        prompt: formatBranchPrompt(
          firstMessage(command.lineage, request),
          await this.sourceConversation(source, provider, command.lineage === 'side'),
        ),
      },
    );
  }

  // The provider's copy was taken across an await: a source that closed, was
  // replaced or started a turn meanwhile would pair it with a transcript it
  // never had. A relaunch on a new context window keeps the provider session
  // and replaces the runtime, so the runtime itself is compared too, and a
  // turn that started and finished meanwhile moved the chat's activity time.
  private requireUnchanged(source: SessionSummary, runtime: unknown): void {
    const current = this.d.registry.resolveSummary(source.appSessionId);
    if (
      this.d.isShutdownStarted() ||
      current?.providerSessionId !== source.providerSessionId ||
      current?.updatedAt !== source.updatedAt ||
      this.d.registry.getLive(source.appSessionId) !== runtime ||
      this.isStreaming(source)
    ) {
      throw new Error('The chat changed while it was being copied. Try again.');
    }
  }

  // A chat opened this run is indexed only once it closes, so a missing
  // transcript is looked for on disk before the branch gives up.
  private async sourceConversation(
    source: SessionSummary,
    receiver: ProviderKind,
    withWork: boolean,
  ): Promise<string> {
    // Lines the source's writer still has queued are part of the conversation;
    // the read waits for them. A missing or unreadable file is found out by
    // the stored read below.
    if (source.provider !== 'droid')
      await this.d.readTranscript(source.appSessionId).catch(() => undefined);
    let conversation = await storedConversation(source, receiver, withWork);
    if (!conversation) {
      await this.d.indexSessionFiles(null);
      conversation = await storedConversation(source, receiver, withWork);
    }
    if (!conversation) throw new Error('This chat has no stored messages to fork.');
    return conversation;
  }
}

function firstMessage(lineage: SessionLineage['kind'], request: string): string {
  return lineage === 'side' ? formatSideChatPrompt(request) : request;
}

function copiedSettings(command: SessionForkCommand, source: SessionSummary): SessionSummaryPatch {
  return {
    title: command.title,
    goal: source.goal,
    cwd: source.cwd,
    autonomy: source.autonomy,
    interactionMode: source.interactionMode,
    ...(source.workspaceKind ? { workspaceKind: source.workspaceKind } : {}),
    // A picked model is applied through the settings owner once the copy exists.
    ...(command.modelId ? {} : modelSettings(command, source)),
    ...chatPreferences(command, source),
    ...(source.compactionModel ? { compactionModel: source.compactionModel } : {}),
  };
}

// A model picked for the copy replaces the source's model and its effort,
// since an effort only means something for the model it was chosen with.
function modelSettings(command: SessionForkCommand, source: SessionSummary): SessionSummaryPatch {
  if (command.modelId) return pickedModelSettings(command);
  return {
    ...(source.modelId ? { modelId: source.modelId } : {}),
    ...(source.reasoningEffort ? { reasoningEffort: source.reasoningEffort } : {}),
  };
}

// The Ultracode and fast mode the chat asked for stay with a copy on the same
// harness, unless the copy was asked for with its own Ultracode choice. Its window
// belongs to its model, like an effort: a model picked for the copy runs its own
// default, since it may have no 1M version at all.
function chatPreferences(command: SessionForkCommand, source: SessionSummary): SessionSummaryPatch {
  const ultracode = command.ultracode ?? source.ultracode;
  return {
    ...(ultracode !== undefined ? { ultracode } : {}),
    ...(source.fastMode !== undefined ? { fastMode: source.fastMode } : {}),
    ...(!changesModel(command, source) && source.contextWindowTokens !== undefined
      ? { contextWindowTokens: source.contextWindowTokens }
      : {}),
  };
}

// The side chat picker sends the source's own model when it is left alone.
function changesModel(command: SessionForkCommand, source: SessionSummary): boolean {
  return command.modelId !== undefined && command.modelId !== source.modelId;
}

// Another harness cannot run the source's model; without a pick it starts on its own default.
function pickedModelSettings(command: SessionForkCommand): SessionSummaryPatch {
  return {
    ...(command.modelId ? { modelId: command.modelId } : {}),
    ...(command.reasoningEffort ? { reasoningEffort: command.reasoningEffort } : {}),
    ...(command.ultracode !== undefined ? { ultracode: command.ultracode } : {}),
  };
}

// The seed keeps only the end of the conversation, so a long chat parses only
// its newest lines on the event loop. The newest line is kept whatever its size.
function newestLines(lines: string[], budgetChars: number): string[] {
  let start = lines.length - 1;
  let chars = lines.at(-1)?.length ?? 0;
  while (start > 0 && chars + lines[start - 1].length <= budgetChars) {
    start -= 1;
    chars += lines[start].length;
  }
  return lines.slice(Math.max(start, 0));
}

// The whole stored chat, a slice of lines at a time so that reading a long one
// does not hold up the others. A side chat is asked about the work itself, so it
// also gets the thinking and the tools; a fork to another harness what was said.
async function storedConversation(
  source: SessionSummary,
  receiver: ProviderKind,
  withWork: boolean,
): Promise<string> {
  const { appSessionId, providerSessionId = appSessionId } = source;
  const events = new Map<string, TranscriptEvent>();
  const changed = new ChangedFiles();
  for (const segment of resolveSessionChain(appSessionId, providerSessionId)) {
    const path = sessionFilePath(segment);
    if (!path) continue;
    const reader = await SessionTranscriptReader.open(appSessionId, segment, path, 'primary', true);
    for (let line = 0; line < reader.lineCount; line += SLICE_LINES) {
      for (const event of reader.windowLineRange(line, line + SLICE_LINES - 1, 0)) {
        changed.observe(event);
        // A message spanning two slices comes again, whole, with the second.
        if (withWork || (event.role === 'primary' && event.kind === 'text'))
          events.set(event.id, event);
      }
      await setImmediate();
    }
  }
  return branchConversation(events.values(), {
    changedFiles: [...changed.paths],
    ...(hasSessionTools(receiver) ? { historyOf: appSessionId } : {}),
  });
}
