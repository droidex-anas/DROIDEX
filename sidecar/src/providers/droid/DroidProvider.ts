import { readFileSync } from 'node:fs';

import { DESIGN_SESSION_GUIDANCE } from '../../canvas/designSessionGuidance.js';
import { sessionGuidance } from '../../sessionGuidance.js';
import type { DroidProfile, Autonomy } from '@droidex/protocol';

import { normalizeAutonomy } from '../../values.js';
import type { FactoryRuntime, FactorySession } from '../../DroidRuntime.js';
import { sessionFilePath } from '../../history.js';
import type { StoredMessageLine } from '../../sessionTranscriptParser.js';
import type {
  Provider,
  ProviderForkHandle,
  ProviderForkSource,
  ProviderOpenInput,
  ProviderResumeInput,
  ProviderSession,
  UsageReading,
} from '../session.js';
import { droidInteractionHandlers } from './droidInteractions.js';
import { readFactoryUsage } from './factoryUsage.js';
import { DroidProviderSession, droidSessionOf } from './DroidProviderSession.js';
import { requireAltDroidModel } from './droidModels.js';

export class DroidProvider implements Provider {
  readonly kind = 'droid' as const;

  constructor(
    private readonly runtime: FactoryRuntime,
    /** Receives the account's live model catalog each session reports on init. */
    private readonly onAvailableModels: (models: readonly Record<string, unknown>[]) => void,
  ) {}

  async create({
    appSessionId,
    cwd,
    interactionMode,
    autonomy,
    modelId,
    reasoningEffort,
    mcpServers,
    interactions,
    droidLaunch,
    sessionPurpose,
    appDesignSystem,
    droidProfile,
    projectRole,
    extraEnv,
  }: ProviderOpenInput): Promise<ProviderSession> {
    const guidance = sessionGuidance(sessionPurpose, appDesignSystem, projectRole);
    // Ordinary chats adopt Droid's id; queued threads bring their own. The daemon
    // can ask for permission before the session exists, so the handlers read its
    // autonomy lazily from this holder.
    let providerSession: DroidProviderSession | undefined = undefined;
    const ref = {
      id: appSessionId ?? '',
      get autonomy(): Autonomy {
        return providerSession?.autonomy ?? autonomy;
      },
    };
    const session = await this.runtime.createSession({
      cwd,
      interactionMode,
      ...(modelId !== undefined ? { modelId } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      autonomyLevel: autonomy,
      mcpServers,
      // Design's guidance rides the process, which every load passes again; a
      // chat's is kept with the session, so loads and compactions restore it.
      ...(guidance && sessionPurpose === 'design' ? { systemPromptAppend: guidance } : {}),
      ...(guidance && sessionPurpose !== 'design' ? { systemPrompt: guidance } : {}),
      ...droidLaunch,
      droidProfile,
      extraEnv,
      ...droidInteractionHandlers(ref, interactions),
    });
    try {
      if (droidProfile) {
        for (const model of [
          modelId ?? session.initResult.settings.modelId,
          droidLaunch?.specModeModelId,
          droidLaunch?.compactionModel === 'current-model'
            ? undefined
            : droidLaunch?.compactionModel,
          droidLaunch?.workerModelId,
          droidLaunch?.validatorModelId,
        ])
          if (model) requireAltDroidModel(session, model, droidProfile);
      } else this.onAvailableModels(session.initResult.availableModels ?? []);
      if (projectRole === 'lead' || projectRole === 'rescue')
        await removeBuiltInTools(session, projectRole);
      ref.id = appSessionId ?? session.sessionId;
      providerSession = new DroidProviderSession(
        ref.id,
        session,
        this.runtime,
        autonomy,
        droidProfile,
      );
      return providerSession;
    } catch (error) {
      await session.close();
      throw error;
    }
  }

  async resume(
    providerSessionId: string,
    {
      appSessionId,
      interactions,
      cwd,
      mcpServers,
      autonomy,
      sessionPurpose,
      droidProfile,
      projectRole,
      extraEnv,
    }: ProviderResumeInput,
  ): Promise<ProviderSession> {
    // Droid resumes by session id, so the generic resume handle is not needed.
    let providerSession: DroidProviderSession | undefined = undefined;
    const ref = {
      id: appSessionId,
      get autonomy(): Autonomy {
        return providerSession?.autonomy ?? autonomy ?? 'off';
      },
    };
    const session = await this.runtime.loadSession(providerSessionId, {
      cwd,
      mcpServers,
      ...(sessionPurpose === 'design' ? { systemPromptAppend: DESIGN_SESSION_GUIDANCE } : {}),
      droidProfile,
      extraEnv,
      ...droidInteractionHandlers(ref, interactions),
    });
    try {
      if (!droidProfile) this.onAvailableModels(session.initResult.availableModels ?? []);
      else if (session.initResult.settings.modelId)
        requireAltDroidModel(session, session.initResult.settings.modelId, droidProfile);
      providerSession = new DroidProviderSession(
        appSessionId,
        session,
        this.runtime,
        autonomy ?? 'off',
        droidProfile,
      );
      // The SDK's stored level cannot distinguish Supervised from edits-only.
      await providerSession.setAutonomy(
        autonomy ?? normalizeAutonomy(session.initResult.settings.autonomyLevel) ?? 'off',
      );
      if (projectRole === 'lead' || projectRole === 'rescue')
        await removeBuiltInTools(session, projectRole);
      return providerSession;
    } catch (error) {
      await (providerSession?.close() ?? session.close());
      throw error;
    }
  }

  // The daemon copies a session it has loaded. An open session is forked in
  // place; loading a second handle on it would race the one already running.
  async fork({
    providerSessionId,
    compactedFromProviderSessionIds = [],
    cwd,
    title,
    live,
    forkPointId,
    droidProfile,
  }: ProviderForkSource): Promise<ProviderForkHandle> {
    const point = forkPointId
      ? findForkPoint(
          [providerSessionId, ...compactedFromProviderSessionIds].reverse(),
          forkPointId,
        )
      : { providerSessionId, rewindTo: undefined };
    const open =
      live && point.providerSessionId === providerSessionId ? droidSessionOf(live) : undefined;
    const copiedId = open
      ? await copySession(open, title, point.rewindTo)
      : await this.copyLoaded(point.providerSessionId, cwd, title, point.rewindTo, droidProfile);
    // A whole-session fork keeps its source's title in the daemon, which a
    // resume would then show instead of the copy's own.
    if (!point.rewindTo) await this.rename(copiedId, cwd, title, droidProfile);
    return { providerSessionId: copiedId };
  }

  // An HTTP read, never a session: the account's limits live only on Factory.
  readUsage(signal: AbortSignal): Promise<UsageReading> {
    return readFactoryUsage(this.runtime.factoryApiKey(), signal);
  }

  private async copyLoaded(
    providerSessionId: string,
    cwd: string | undefined,
    title: string,
    rewindTo: string | undefined,
    droidProfile?: DroidProfile,
  ): Promise<string> {
    const session = await this.runtime.loadSession(providerSessionId, { cwd, droidProfile });
    try {
      return await copySession(session, title, rewindTo);
    } finally {
      await session.close();
    }
  }

  private async rename(
    providerSessionId: string,
    cwd: string | undefined,
    title: string,
    droidProfile?: DroidProfile,
  ) {
    const session = await this.runtime.loadSession(providerSessionId, { cwd, droidProfile });
    try {
      await session.renameSession({ title });
    } finally {
      await session.close();
    }
  }
}

// A rewind copies the messages before `rewindTo` into a new session, titled,
// and leaves the source and the working tree alone.
async function copySession(
  session: FactorySession,
  title: string,
  rewindTo: string | undefined,
): Promise<string> {
  if (!rewindTo) return (await session.forkSession()).newSessionId;
  const rewind = await session.executeRewind({
    messageId: rewindTo,
    filesToRestore: [],
    filesToDelete: [],
    forkTitle: title,
  });
  return rewind.newSessionId;
}

// A fork point is the id of the answer's message. Droid rewinds to the message
// after it; an answer with nothing after it forks the whole session. An answer
// from before a compaction lives in the session the chat compacted from, newest
// first, and is copied from there.
function findForkPoint(
  providerSessionIds: readonly string[],
  messageId: string,
): { providerSessionId: string; rewindTo: string | undefined } {
  for (const providerSessionId of providerSessionIds) {
    const path = sessionFilePath(providerSessionId);
    if (!path) continue;
    const ids = readFileSync(path, 'utf8')
      .split('\n')
      .flatMap((line) => storedMessageId(line) ?? []);
    const index = ids.indexOf(messageId);
    if (index >= 0) return { providerSessionId, rewindTo: ids.at(index + 1) };
  }
  throw new Error('Droid no longer has this answer to fork from.');
}

function storedMessageId(line: string): string | undefined {
  if (!line.trim()) return undefined;
  try {
    const stored = JSON.parse(line) as StoredMessageLine;
    return stored.type === 'message' ? stored.id : undefined;
  } catch {
    return undefined;
  }
}

// A Project lead works only through its Project tools, and a rescue agent
// keeps only the built-in tools that read. The built-in set differs by Droid
// version and model, so it is read from the session. ToolSearch cannot be
// disabled; with nothing else left it finds nothing.
async function removeBuiltInTools(session: FactorySession, role: 'lead' | 'rescue'): Promise<void> {
  const tools = await session.listTools();
  const kept = (tool: (typeof tools)[number]) =>
    tool.source === 'mcp' || (role === 'rescue' && tool.category === 'read');
  await session.updateSettings({
    disabledToolIds: tools.filter((tool) => !kept(tool)).map((tool) => tool.id),
  });
}
