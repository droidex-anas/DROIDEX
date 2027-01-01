import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ModelInfo, ProviderStatus, SkillInfo } from '@droidex/protocol';
import { errMsg } from '../../errors.js';
import { unavailableStatus } from '../providerStatus.js';
import type {
  Provider,
  ProviderAnswer,
  ProviderForkHandle,
  ProviderForkSource,
  ProviderOpenInput,
  ProviderQuestion,
  ProviderResumeInput,
  ProviderSession,
  UsageMetersListener,
  UsageReading,
} from '../session.js';
import {
  AppServerClient,
  effectiveConfig,
  givenServers,
  outsideServersOff,
  skillsOff,
} from './appServer.js';
import { CodexCatalog } from './codexCatalog.js';
import { botCodexHome } from './botCodexHome.js';
import { codexHome } from './codexHarnessProcesses.js';
import { askCodex } from './codexQuestion.js';
import { CodexRateLimits } from './codexRateLimits.js';
import { resolveCodexPath } from './codexExecutable.js';
import { listModels } from './codexModels.js';
import { CodexSession, type CodexSessionInput } from './codexSession.js';

// Codex only echoes this back in its user agent. The sidecar is not told the
// app's version, so `0.0.0` stands for "unknown" outside a dev run.
const CLIENT_INFO = {
  name: 'droidex',
  title: 'DROIDEX',
  version: process.env.npm_package_version ?? '0.0.0',
};

// The oldest app-server this build was written against. `experimentalApi`
// exposes shapes that settled in this release (v2 threads, `turn/steer`,
// reasoning summaries), so an older CLI is refused rather than half-supported;
// newer releases keep the protocol and are accepted.
const MINIMUM_VERSION = '0.149.0';
const PROBE_TIMEOUT_MS = 25_000;
// The probe's catalog has no reader waiting on it, only a process to release.
const CATALOG_TIMEOUT_MS = 60_000;
const INSTALL_HINT = 'Codex CLI not found. Install it, then refresh.';
const PROBE_CANCELLED = 'Codex was not checked.';

interface InitializeResponse {
  userAgent: string;
}

// Every connection starts here, after its handlers are registered: the
// capability opt-in that exposes the thread and turn API, then the bare
// `initialized` notification Codex waits for before serving anything else.
async function initialize(client: AppServerClient): Promise<InitializeResponse> {
  const response = await client.request<InitializeResponse>('initialize', {
    clientInfo: CLIENT_INFO,
    capabilities: { experimentalApi: true },
  });
  client.notify('initialized');
  return response;
}

// A process for one read, which the signal ends.
async function withClient<T>(
  signal: AbortSignal,
  use: (client: AppServerClient) => Promise<T>,
): Promise<T> {
  const executable = requireCodexExecutable();
  signal.throwIfAborted();
  const client = new AppServerClient(executable, tmpdir());
  const stop = () => {
    void client.close();
  };
  signal.addEventListener('abort', stop);
  try {
    await initialize(client);
    return await use(client);
  } finally {
    signal.removeEventListener('abort', stop);
    await client.close();
  }
}

export class CodexProvider implements Provider {
  readonly kind = 'codex' as const;
  private readonly forkClients = new Map<string, AppServerClient>();

  constructor(private readonly onUsage?: UsageMetersListener) {}

  create(input: ProviderOpenInput): Promise<ProviderSession> {
    // Codex's thread id is the separate resume handle, never the application identity.
    return this.openSession(codexSessionInput(input.appSessionId ?? randomUUID(), input));
  }

  resume(providerSessionId: string, input: ProviderResumeInput): Promise<ProviderSession> {
    if (!input.resumeId)
      throw new Error('This Codex session has no stored thread and cannot be reopened.');
    const forkClient = this.forkClients.get(providerSessionId);
    this.forkClients.delete(providerSessionId);
    return this.openSession(
      { ...codexSessionInput(input.appSessionId, input), providerSessionId },
      input.resumeId,
      forkClient,
    );
  }

  // Native forks keep the full rollout. Retain this client for the copy's
  // first resume so a side chat needs only one app-server startup.
  async fork({ resumeId, cwd, forkPointId }: ProviderForkSource): Promise<ProviderForkHandle> {
    if (!resumeId) throw new Error('This Codex session has no stored thread to fork.');
    const executable = requireCodexExecutable();
    const client = new AppServerClient(executable, cwd ?? tmpdir());
    try {
      await initialize(client);
      const config = await effectiveConfig(client, cwd ?? tmpdir());
      const { sharedServers } = await import('../../connectors/sharedServers.js');
      const overrides = {
        ...outsideServersOff(config, false, cwd ?? tmpdir()).config,
        ...givenServers(config, (await sharedServers.given('codex', cwd)).servers),
        ...skillsOff(cwd),
      };
      const response = await client.request<{ thread: { id: string } }>('thread/fork', {
        threadId: resumeId,
        excludeTurns: true,
        ...(Object.keys(overrides).length ? { config: overrides } : {}),
        ...(forkPointId ? { lastTurnId: forkPointId } : {}),
      });
      const providerSessionId = randomUUID();
      this.forkClients.set(providerSessionId, client);
      return {
        providerSessionId,
        resumeId: response.thread.id,
        release: async () => {
          if (this.forkClients.get(providerSessionId) !== client) return;
          this.forkClients.delete(providerSessionId);
          await client.close();
        },
      };
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  // What Codex can do for the user right now: one app-server process that
  // reports its version, its account and its models. Its catalog follows from
  // the same process, which is torn down once the last source has answered.
  async probe(
    signal: AbortSignal,
    publishItems: (items: SkillInfo[]) => void,
  ): Promise<ProviderStatus> {
    const executable = resolveCodexPath();
    if (!executable) return unavailableStatus('codex', 'missing', INSTALL_HINT);
    // A refresh cancelled during shutdown must not leave a process behind.
    if (signal.aborted) return unavailableStatus('codex', 'error', PROBE_CANCELLED);

    let client: AppServerClient;
    try {
      client = new AppServerClient(executable, tmpdir());
    } catch (error) {
      return unavailableStatus('codex', 'error', errMsg(error));
    }
    const deadline = { expired: false };
    const stop = () => {
      void client.close();
    };
    const timer = setTimeout(() => {
      deadline.expired = true;
      stop();
    }, PROBE_TIMEOUT_MS);
    signal.addEventListener('abort', stop);
    let status: ProviderStatus;
    try {
      status = await readiness(client);
    } catch (error) {
      status = unavailableStatus(
        'codex',
        'error',
        deadline.expired ? 'Codex did not answer in time.' : errMsg(error),
      );
    } finally {
      clearTimeout(timer);
    }
    if (status.readiness !== 'ready') {
      signal.removeEventListener('abort', stop);
      await client.close();
      return status;
    }
    // Readiness never waits for the catalog: its first app listing can take
    // tens of seconds while Codex discovers connectors, so each source is
    // published as it lands and the process ends with the last one.
    const catalog = new CodexCatalog(client, [tmpdir()]);
    catalog.onUpdated(publishItems);
    client.onClose(() => {
      signal.removeEventListener('abort', stop);
      // Requests the close rejected are not failed sources.
      catalog.close();
    });
    const release = setTimeout(stop, CATALOG_TIMEOUT_MS);
    void catalog.catalogItems().then(() => {
      clearTimeout(release);
      stop();
    });
    return status;
  }

  readUsage(signal: AbortSignal): Promise<UsageReading> {
    return withClient(signal, (client) => new CodexRateLimits(client).read());
  }

  ask(question: ProviderQuestion, signal: AbortSignal): Promise<ProviderAnswer> {
    return withClient(signal, (client) => askCodex(client, question));
  }

  private async openSession(
    {
      extraEnv,
      ...input
    }: Omit<CodexSessionInput, 'client' | 'onUsage'> & Pick<ProviderOpenInput, 'extraEnv'>,
    resumeId?: string,
    forkClient?: AppServerClient,
  ): Promise<ProviderSession> {
    // A Bot chat runs in DROIDEX's rule-free Codex home, signed in as the user.
    const env = input.botTools ? { ...extraEnv, CODEX_HOME: await botCodexHome() } : extraEnv;
    const client = forkClient ?? new AppServerClient(requireCodexExecutable(), input.cwd, env);
    // New clients need handlers before initialize; a fork client has already
    // initialized and keeps its process for the copy's resume.
    const session = new CodexSession({
      ...input,
      client,
      ...(this.onUsage ? { onUsage: this.onUsage } : {}),
    });
    try {
      if (!forkClient) await initialize(client);
      let { modelId } = input.model;
      if (!modelId) {
        // Resuming without an override otherwise inherits the thread's last
        // model, not the provider default the picker advertises.
        const configured = await configuredModel(client);
        modelId = publishedDefault(await listModels(client, configured), configured);
      }
      await session.open(resumeId, modelId);
    } catch (error) {
      // A session that never opened must not leave its process behind.
      await client.close();
      throw error;
    }
    return session;
  }
}

/**
 * Whether Codex is signed in inside the Bot home, where Bot chats run. The
 * user's own Codex can be ready on a login Bot cannot use, such as one kept
 * only in the keyring.
 */
export async function codexBotSignedIn(): Promise<boolean> {
  const executable = resolveCodexPath();
  if (!executable) return false;
  const home = await botCodexHome().catch((error: unknown) => {
    console.error('Bot could not prepare its Codex home', error);
    return undefined;
  });
  if (!home) return false;
  const client = new AppServerClient(executable, tmpdir(), { CODEX_HOME: home });
  const timer = setTimeout(() => void client.close(), PROBE_TIMEOUT_MS);
  try {
    await initialize(client);
    const { account } = await client.request<AccountResponse>('account/read', {});
    return account !== null;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    await client.close();
  }
}

function requireCodexExecutable(): string {
  const executable = resolveCodexPath();
  if (!executable) throw new Error(INSTALL_HINT);
  return executable;
}

function codexSessionInput(
  appSessionId: string,
  input: ProviderOpenInput | ProviderResumeInput,
): Omit<CodexSessionInput, 'client' | 'onUsage'> & Pick<ProviderOpenInput, 'extraEnv'> {
  return {
    appSessionId,
    cwd: input.cwd,
    ...('title' in input && input.title ? { title: input.title } : {}),
    autonomy: input.autonomy ?? 'off',
    sessionPurpose: input.sessionPurpose,
    projectRole: input.projectRole,
    botTools: input.botTools,
    extraEnv: input.extraEnv,
    appDesignSystem: input.appDesignSystem,
    ...(input.systemPromptAppend ? { systemPromptAppend: input.systemPromptAppend } : {}),
    editableGuidance: input.editableGuidance,
    ...(input.disableNativeMemory ? { disableNativeMemory: input.disableNativeMemory } : {}),
    model: {
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      fastMode: input.fastMode ?? false,
    },
    interactions: input.interactions,
    inAppMcpServers: input.inAppMcpServers,
    mcpServers: input.mcpServers,
  };
}

async function readiness(client: AppServerClient): Promise<ProviderStatus> {
  const { userAgent } = await initialize(client);
  const version = codexVersion(userAgent);
  if (!version)
    return unavailableStatus('codex', 'error', `Codex did not report a version (${userAgent}).`);
  if (!atLeast(version, MINIMUM_VERSION))
    return unavailableStatus(
      'codex',
      'unsupported',
      `Codex ${version} is installed; this build needs ${MINIMUM_VERSION} or newer.`,
      version,
    );
  // A CLI with no ChatGPT sign-in can still reach a provider its own config
  // names, and it reports its own auth failures, so sign-in never gates a chat.
  const account = await client.request<AccountResponse>('account/read', {});
  const label = accountLabel(account.account);
  const configured = await configuredModel(client);
  const models = await listModels(client, configured);
  const defaultModelId = publishedDefault(models, configured);
  return {
    provider: 'codex',
    readiness: 'ready',
    version,
    ...(label ? { accountLabel: label } : {}),
    ...(defaultModelId ? { defaultModelId } : {}),
    models,
  };
}

type CodexAccount = { type: string; email?: string | null; planType?: string } | null;

interface AccountResponse {
  account: CodexAccount;
}

// Who the CLI is signed in as, for the picker's secondary line.
function accountLabel(account: CodexAccount): string | undefined {
  if (!account) return undefined;
  return account.email ?? account.planType ?? account.type;
}

// The user agent reads `<client>/<codex version> (...)`, and is the only place
// the running CLI reports its own version.
function codexVersion(userAgent: string): string | undefined {
  return /\/(\S+)/.exec(userAgent)?.[1];
}

// Dot-separated numeric comparison; anything after the digits of a part
// (a pre-release tag) does not count.
function atLeast(version: string, minimum: string): boolean {
  const parts = (value: string) => value.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const [have, need] = [parts(version), parts(minimum)];
  for (let index = 0; index < need.length; index += 1) {
    const [a, b] = [have[index] ?? 0, need[index] ?? 0];
    if (a !== b) return a > b;
  }
  return true;
}
// The model a new thread starts on, in the order the CLI resolves it: the
// effective config the app server serves, then the `model` key of config.toml
// for a server that will not serve it — one that cannot parse the whole config
// refuses the request, and the file still names the setting the CLI reads.
async function configuredModel(client: AppServerClient): Promise<string | undefined> {
  try {
    const { config } = await client.request<{ config: { model?: string | null } }>(
      'config/read',
      {},
    );
    if (typeof config.model === 'string' && config.model.trim()) return config.model;
  } catch {
    // The file below is the same setting, read without the server's help.
  }
  return configFileModel();
}

// The top-level `model` key, read only until the first table header so a model
// named inside a profile or a provider table is never mistaken for the default.
function configFileModel(): string | undefined {
  try {
    for (const line of readFileSync(join(codexHome(), 'config.toml'), 'utf8').split(/\r?\n/)) {
      const text = line.trim();
      if (text.startsWith('[')) return undefined;
      const match = /^model\s*=\s*["']([^"']+)["']/.exec(text);
      if (match) return match[1];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// The default row has to name a model the catalog publishes, or it would offer
// no reasoning efforts to pick from. A configured model Codex no longer knows
// is not one it can run either, so the catalog's own default stands in.
function publishedDefault(
  models: ModelInfo[],
  configuredId: string | undefined,
): string | undefined {
  const configured = models.find((model) => model.id === configuredId);
  return (configured ?? models.find((model) => model.isDefault))?.id;
}
