import {
  forkSession,
  getSessionMessages,
  query,
  type SDKUserMessage,
  type SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { McpServerConfig } from '@factory/droid-sdk';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { nonEmptyEnv } from '../../droidexPaths.js';
import { errMsg } from '../../errors.js';
import { unavailableStatus } from '../providerStatus.js';
import { reasoningValue } from '../../modelCatalog.js';
import { objectValue } from '../../values.js';
import type { ProviderStatus, ReasoningEffort, TranscriptEvent } from '@droidex/protocol';
import type {
  Provider,
  ProviderAgentTranscriptSource,
  ProviderAnswer,
  ProviderForkHandle,
  ProviderForkSource,
  ProviderOpenInput,
  ProviderModelSettings,
  ProviderQuestion,
  ProviderResumeInput,
  ProviderSession,
  UsageMetersListener,
  UsageReading,
} from '../session.js';
import { resolveClaudePath } from './claudeExecutable.js';
import { readClaudeAgentTranscript } from './claudeAgentTranscript.js';
import { claudeCatalogItems } from './claudeCatalog.js';
import { childEnv } from '../../childEnv.js';
import { claudeContextEnv } from './claudeContextWindow.js';
import {
  CLAUDE_MODEL_PICKER,
  claudeCatalog,
  claudeDefaultModel,
  claudeLaunchModel,
  claudeModelRows,
  cliRunsUltracode,
  LISTED_VERSIONS,
  type ClaudeDefaultModel,
} from './claudeModels.js';
import type { SettingsQuery } from './claudeMessages.js';
import { askClaude } from './claudeQuestion.js';
import { readClaudeUsage } from './claudeRateLimits.js';
import { ClaudeSession, type ClaudeMcpServer, type ClaudeSessionInput } from './claudeSession.js';
import { requireNoManagedExecutables } from './claudeOptions.js';
import { hasClaudeTranscript } from './claudeTranscriptReanchor.js';
import { isReadOnlyBot } from '../../bot/botMcpServer.js';

const PROBE_TIMEOUT_MS = 25_000;
const PROBE_CANCELLED = 'Claude Code was not checked.';
const INSTALL_HINT = 'Claude Code CLI not found. Install it, then refresh.';

// The CLI's name for its newest Haiku.
const SMALL_MODEL = 'haiku';

export class ClaudeProvider implements Provider {
  readonly kind = 'claude' as const;
  private models = LISTED_VERSIONS;
  // The model a chat that pins none runs on: the row published for it and the
  // CLI's own name for it, suffix included.
  private defaultModel?: ClaudeDefaultModel;

  constructor(private readonly onUsage?: UsageMetersListener) {}

  validateModelSettings(settings: ProviderModelSettings): void {
    claudeLaunchModel(
      settings.modelId ?? undefined,
      settings.contextWindowTokens,
      this.models,
      this.defaultModel,
    );
  }

  create(input: ProviderOpenInput): Promise<ProviderSession> {
    // Claude pins the supplied id for a new conversation.
    return this.open(claudeSessionInput(input.appSessionId ?? randomUUID(), input));
  }

  // Claude Code saves a conversation once it reads the first prompt. One closed
  // before then, such as a CLI stopped while it booted, has nothing to resume:
  // it starts again under the same id instead of failing every later prompt.
  resume(providerSessionId: string, input: ProviderResumeInput): Promise<ProviderSession> {
    return this.open({
      ...claudeSessionInput(input.appSessionId, input),
      resumeId: providerSessionId,
      ...(hasClaudeTranscript(providerSessionId) ? {} : { resumeUnsaved: true }),
    });
  }

  // Claude Code keeps a session under the project directory it ran in, which is
  // where resume looks for it too, and a copy is written beside its source. A
  // chat with no folder on record is found by its id alone. One with a folder
  // must name it: a reanchored chat left another transcript under its old one.
  // A fork point is the uuid of the prompt that opened the answer's turn, so the
  // copy runs through that turn's last message. The copy gives every message a
  // fresh uuid, so its prompts are renamed.
  async fork({
    providerSessionId,
    cwd: dir,
    title,
    forkPointId,
  }: ProviderForkSource): Promise<ProviderForkHandle> {
    const messages = await getSessionMessages(providerSessionId, { dir });
    const copied = forkPointId ? messagesThroughTurn(messages, forkPointId) : messages;
    const { sessionId } = await forkSession(providerSessionId, {
      dir,
      title,
      ...(forkPointId ? { upToMessageId: copied[copied.length - 1].uuid } : {}),
    });
    return {
      providerSessionId: sessionId,
      forkPointRenames: await renamedPrompts(copied, sessionId, dir),
    };
  }

  readAgentTranscript(
    source: ProviderAgentTranscriptSource,
  ): Promise<TranscriptEvent[] | undefined> {
    return readClaudeAgentTranscript(source);
  }

  private async open(
    input: Omit<ClaudeSessionInput, 'executable' | 'models' | 'onUsage'>,
  ): Promise<ProviderSession> {
    const modelId = claudeLaunchModel(
      input.modelId,
      input.contextWindowTokens,
      this.models,
      this.defaultModel,
    );
    if (isReadOnlyBot(input.botTools)) await requireNoManagedExecutables(input.cwd);
    const session = new ClaudeSession({
      ...input,
      modelId,
      models: this.models,
      ...(this.defaultModel ? { defaultModel: this.defaultModel } : {}),
      executable: this.requireExecutable(),
      ...(this.onUsage ? { onUsage: this.onUsage } : {}),
    });
    try {
      await session.start();
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }

  // What Claude Code can do for the user right now. The prompt never yields, so
  // the CLI starts, reports its capabilities and is torn down without a turn
  // ever reaching the API.
  async probe(signal: AbortSignal): Promise<ProviderStatus> {
    const executable = resolveClaudePath();
    if (!executable) return unavailableStatus('claude', 'missing', INSTALL_HINT);
    // A refresh cancelled while this provider loaded must not start the CLI:
    // the abort it would have listened for has already fired.
    if (signal.aborted) return unavailableStatus('claude', 'error', PROBE_CANCELLED);

    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort();
    }, PROBE_TIMEOUT_MS);
    signal.addEventListener('abort', () => {
      abort.abort();
    });
    const probe = idleQuery(executable, abort, claudeContextEnv(childEnv(), 1000000));
    try {
      const init = await probe.initializationResult();
      const account = accountLabel(init.account);
      const [models, commands] = await Promise.all([
        probe.supportedModels(),
        probe.supportedCommands(),
      ]);
      const catalog = claudeCatalog(models, init.account.apiProvider);
      const settings = claudeSettings();
      const defaultModel = claudeDefaultModel(models, catalog, settings.model);
      const runsUltracode = await cliRunsUltracode(probe, catalog);
      this.models = catalog;
      this.defaultModel = defaultModel;
      return {
        provider: 'claude',
        readiness: 'ready',
        ...(account ? { accountLabel: account } : {}),
        ...(defaultModel ? { defaultModelId: defaultModel.modelId } : {}),
        ...(defaultModel?.contextWindowTokens !== undefined
          ? { defaultContextWindowTokens: defaultModel.contextWindowTokens }
          : {}),
        models: claudeModelRows(catalog, settings.effortLevel, runsUltracode),
        items: claudeCatalogItems(commands),
      };
    } catch (error) {
      return claudeProbeFailure(error);
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }

  // The probe's idle CLI, with the claude.ai connectors and IDE discovery off
  // too, since it only has to answer the usage call.
  async readUsage(signal: AbortSignal): Promise<UsageReading> {
    const executable = this.requireExecutable();
    signal.throwIfAborted();
    const abort = new AbortController();
    const stop = () => {
      abort.abort();
    };
    signal.addEventListener('abort', stop);
    const probe = idleQuery(executable, abort, {
      ...childEnv(),
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_AUTO_CONNECT_IDE: '0',
      CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
    });
    try {
      await probe.initializationResult();
      // The usage call takes no signal, so it must not start once cancelled.
      signal.throwIfAborted();
      return await readClaudeUsage(probe);
    } finally {
      signal.removeEventListener('abort', stop);
      abort.abort();
    }
  }

  async ask(question: ProviderQuestion, signal: AbortSignal): Promise<ProviderAnswer> {
    const wanted = question.modelId ?? SMALL_MODEL;
    const modelId = claudeLaunchModel(wanted, undefined, this.models, this.defaultModel) ?? wanted;
    return askClaude({ ...question, modelId }, this.requireExecutable(), signal);
  }

  private requireExecutable(): string {
    const executable = resolveClaudePath();
    if (!executable) throw new Error(INSTALL_HINT);
    return executable;
  }
}

// The claude.ai sign-in or configured key the CLI reports, or the backend it is
// signed in to instead, such as Bedrock. The CLI reports 'none' for a source it
// does not have, so a blank or 'none' value is no sign-in. That does not block
// a session: the CLI may reach its models through a gateway its own settings
// configure, and it reports its own auth failures.
function accountLabel(account: {
  email?: string;
  organization?: string;
  tokenSource?: string;
  apiKeySource?: string;
  apiProvider?: string;
}): string | undefined {
  const backend = account.apiProvider === 'firstParty' ? undefined : account.apiProvider;
  return [account.email, account.organization, account.tokenSource, account.apiKeySource, backend]
    .map((value) => value?.trim() ?? '')
    .find((value) => value !== '' && value.toLowerCase() !== 'none');
}

// The CLI keeps its own defaults under its config directory, which
// CLAUDE_CONFIG_DIR relocates. A file that is missing or unreadable simply
// names neither a model nor an effort.
function claudeSettings(): { model?: string; effortLevel?: ReasoningEffort } {
  const directory = nonEmptyEnv(process.env.CLAUDE_CONFIG_DIR, join(homedir(), '.claude'));
  try {
    const settings = JSON.parse(readFileSync(join(directory, 'settings.json'), 'utf8')) as {
      model?: unknown;
      effortLevel?: unknown;
    };
    const model = typeof settings.model === 'string' ? settings.model.trim() : '';
    const effortLevel = reasoningValue(settings.effortLevel);
    return { ...(model ? { model } : {}), ...(effortLevel ? { effortLevel } : {}) };
  } catch {
    return {};
  }
}

function messagesThroughTurn(messages: SessionMessage[], promptUuid: string): SessionMessage[] {
  const turnStart = messages.findIndex((message) => message.uuid === promptUuid);
  if (turnStart < 0) throw new Error('Claude Code no longer has this answer to fork from.');
  const nextTurn = messages.findIndex((message, index) => index > turnStart && isPrompt(message));
  return nextTurn < 0 ? messages : messages.slice(0, nextTurn);
}

// The SDK records tool results as user messages too; a prompt is what the user sent.
function isPrompt(message: SessionMessage): boolean {
  if (message.type !== 'user' || message.parent_tool_use_id !== null) return false;
  const content = objectValue(message.message)?.content;
  return (
    !Array.isArray(content) || !content.some((block) => objectValue(block)?.type === 'tool_result')
  );
}

// The copy is the same chain under fresh uuids, so its messages pair with the
// source's by position. A copy that does not line up renames nothing, and its
// earlier answers then cannot be forked again.
async function renamedPrompts(
  source: SessionMessage[],
  copySessionId: string,
  dir: string | undefined,
): Promise<Map<string, string>> {
  const copy = await getSessionMessages(copySessionId, { dir });
  const renames = new Map<string, string>();
  if (copy.length !== source.length) return renames;
  source.forEach((message, index) => {
    if (isPrompt(message)) renames.set(message.uuid, copy[index].uuid);
  });
  return renames;
}

// The servers the lifecycle started for this session, in the SDK's own shape.
// Every Droid config form (stdio, http, sse) has an equivalent, so none is
// dropped; the SDK keys them by name where Droid carries the name inline.
function sdkMcpServers(configs: McpServerConfig[] | undefined): Record<string, ClaudeMcpServer> {
  const servers: Record<string, ClaudeMcpServer> = {};
  for (const config of configs ?? []) {
    if (!('command' in config)) {
      servers[config.name] = {
        type: config.type,
        url: config.url,
        headers: Object.fromEntries(config.headers.map((header) => [header.name, header.value])),
      };
      continue;
    }
    servers[config.name] = {
      type: 'stdio',
      command: config.command,
      args: config.args,
      env: config.env,
    };
  }
  return servers;
}

const LOGIN_MARKERS = ['not logged in', 'log in', 'login', 'authenticat', 'oauth', 'api key'];

function claudeSessionInput(
  appSessionId: string,
  input: ProviderOpenInput | ProviderResumeInput,
): Omit<ClaudeSessionInput, 'executable' | 'models' | 'onUsage'> {
  return {
    appSessionId,
    cwd: input.cwd,
    autonomy: input.autonomy ?? 'off',
    interactionMode: input.interactionMode ?? 'auto',
    sessionPurpose: input.sessionPurpose,
    projectRole: input.projectRole,
    botTools: input.botTools,
    appDesignSystem: input.appDesignSystem,
    ...(input.systemPromptAppend ? { systemPromptAppend: input.systemPromptAppend } : {}),
    editableGuidance: input.editableGuidance,
    ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
    ...(input.modelId ? { modelId: input.modelId } : {}),
    ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
    ultracode: input.ultracode ?? false,
    fastMode: input.fastMode ?? false,
    ...(input.contextWindowTokens !== undefined
      ? { contextWindowTokens: input.contextWindowTokens }
      : {}),
    mcpServers: sdkMcpServers(input.mcpServers),
    canvasActiveScope: input.canvasActiveScope,
    interactions: input.interactions,
  };
}

function claudeProbeFailure(error: unknown): ProviderStatus {
  const message = errMsg(error);
  const readiness = LOGIN_MARKERS.some((marker) => message.toLowerCase().includes(marker))
    ? 'unauthenticated'
    : 'error';
  return unavailableStatus('claude', readiness, message);
}

// A CLI that starts, answers control requests and is torn down without a turn
// ever reaching the API: no hooks, no MCP servers, no tools, no session file.
function idleQuery(
  executable: string,
  abort: AbortController,
  env: NodeJS.ProcessEnv,
): SettingsQuery {
  return query({
    prompt: idlePrompt(abort.signal),
    options: {
      abortController: abort,
      cwd: tmpdir(),
      pathToClaudeCodeExecutable: executable,
      persistSession: false,
      env,
      allowedTools: [],
      mcpServers: {},
      strictMcpConfig: true,
      settingSources: ['user'],
      settings: { disableAllHooks: true, modelPicker: CLAUDE_MODEL_PICKER },
    },
  }) as SettingsQuery;
}

// A prompt that never yields: the CLI initializes and then waits, so the probe
// costs a process and no tokens.
// eslint-disable-next-line require-yield -- yielding here would send a prompt, which is the one thing a probe must not do.
async function* idlePrompt(signal: AbortSignal): AsyncGenerator<SDKUserMessage> {
  await new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => {
      resolve();
    });
  });
}
