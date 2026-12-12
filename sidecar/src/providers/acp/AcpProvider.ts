import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { childEnv } from '../../childEnv.js';
import {
  PROVIDER_LABELS,
  PROVIDER_SIGN_IN_COMMANDS,
  type ModelInfo,
  type ProviderStatus,
  type SkillInfo,
} from '@droidex/protocol';
import type {
  ProviderForkHandle,
  ProviderForkSource,
  ProviderOpenInput,
  ProviderResumeInput,
  ProbedProvider,
  UsageReading,
} from '../session.js';
import {
  acpExecutableCandidates,
  isRunnableAcpExecutable,
  parseAcpVersion,
  resolveAcpCompanion,
  wrapAcpInvocation,
} from './acpExecutable.js';
import { readAcpForkSeed, saveAcpForkSeed } from './acpForkSeed.js';
import { AcpSession } from './acpSession.js';
import { AcpClient, AcpLaunchError, acpAuthRequiredError, authenticateAcp } from './acpClient.js';
import {
  configModelCatalog,
  extensionModelCatalog,
  effortMetadata,
  selectValues,
  acpConfigOption,
  type AcpEffortMetadata,
} from './acpModels.js';
import type { AcpHarness } from './acpAgents.js';

const exec = promisify(execFile);

interface AcpCommandOptions {
  env: Record<string, string>;
  signal: AbortSignal;
  timeout: number;
}

export class AcpProvider implements ProbedProvider {
  readonly kind: AcpHarness['kind'];

  constructor(private readonly agent: AcpHarness) {
    this.kind = agent.kind;
  }

  async create(input: ProviderOpenInput): Promise<AcpSession> {
    return this.withExecutableFallback(async (executable) => {
      const session = new AcpSession(this.agent, executable, input);
      await session.open();
      return session;
    });
  }

  async resume(providerSessionId: string, input: ProviderResumeInput): Promise<AcpSession> {
    return this.withExecutableFallback(async (executable) => {
      const session = new AcpSession(this.agent, executable, input);
      await session.open(providerSessionId);
      return session;
    });
  }

  async fork(source: ProviderForkSource): Promise<ProviderForkHandle> {
    return this.withExecutableFallback(async (executable) => {
      const cwd = source.cwd ?? homedir();
      const client = new AcpClient(this.agent, executable, cwd, {
        update: () => undefined,
        permission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
        elicitation: () => Promise.resolve({ action: 'cancel' }),
      });
      try {
        const signal = AbortSignal.timeout(30_000);
        const initialized = await client.initialize(signal);
        await authenticateAcp(client, this.agent, initialized, signal);
        // Transcript turn points are not ACP cursors. A source holding an unsent
        // seed has backend history that is missing that seed, so cloning it
        // natively would clone incomplete context.
        const native =
          initialized.agentCapabilities?.sessionCapabilities?.fork != null &&
          !source.forkPointId &&
          (await readAcpForkSeed(this.agent.kind, source.providerSessionId)) === undefined;
        if (!native && !source.transcriptSeed?.trim())
          throw new Error(
            `Cannot fork ${PROVIDER_LABELS[this.agent.kind]}: the app-owned transcript is unavailable or empty.`,
          );
        const options = { cancellationSignal: signal, stopWaitingOnCancel: true };
        const copy = native
          ? await client.connection.agent.request(
              'session/fork',
              {
                sessionId: source.providerSessionId,
                cwd,
                mcpServers: [],
              },
              options,
            )
          : await client.connection.agent.request(
              'session/new',
              {
                cwd,
                mcpServers: [],
              },
              options,
            );
        if (!native && source.transcriptSeed !== undefined)
          await saveAcpForkSeed(this.agent.kind, copy.sessionId, source.transcriptSeed);
        return { providerSessionId: copy.sessionId };
      } catch (error) {
        throw acpAuthRequiredError(error, this.agent) ?? error;
      } finally {
        await client.stop();
      }
    });
  }

  readUsage(): Promise<UsageReading> {
    return Promise.resolve({ meters: [], unavailable: 'no_plan_limits' });
  }

  async probe(
    signal: AbortSignal,
    publishItems?: (items: SkillInfo[]) => void,
    publishModels?: (models: ModelInfo[]) => void,
  ): Promise<ProviderStatus> {
    if (
      !acpExecutableCandidates(this.agent).some((path) => isRunnableAcpExecutable(this.agent, path))
    )
      return unavailable(this.agent, 'missing', this.agent.installHint);
    const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let version: string | undefined;
    try {
      return await this.withExecutableFallback(async (executable) => {
        version = undefined;
        let session: AcpSession | undefined;
        let stopCatalogUpdates: (() => void) | undefined;
        try {
          await checkAuthenticationProbe(this.agent, executable, abort);
          const versionArgs = this.agent.versionArgs ?? ['--version'];
          if (versionArgs.length > 0) {
            const reported = await execAcp(executable, [...versionArgs], {
              env: childEnv(),
              signal: abort,
              timeout: 15_000,
            });
            version = parseAcpVersion(reported.stdout);
          }
          session = probeSession(this.agent, executable);
          if (publishItems)
            stopCatalogUpdates = session.onCatalogUpdated((items) => {
              if (!signal.aborted) publishItems(items);
            });
          await session.open(undefined, abort);
          abort.throwIfAborted();
          const model = acpConfigOption(session.configOptions, 'model');
          const uniform = this.agent.uniformEfforts
            ? effortMetadata(acpConfigOption(session.configOptions, 'effort'))
            : undefined;
          const minimumScanVersion = this.agent.minimumScanAgentVersion;
          const canScan =
            this.agent.scanModelEfforts === true &&
            (!minimumScanVersion || versionAtLeast(session.agentVersion, minimumScanVersion));
          const efforts = canScan
            ? await scanEffortMetadata(session, model, abort)
            : new Map<string, AcpEffortMetadata>(
                uniform ? selectValues(model).map((modelId) => [modelId, uniform]) : [],
              );
          abort.throwIfAborted();
          const catalog = this.agent.catalogMethod
            ? extensionModelCatalog(
                await session.requestExtension(this.agent.catalogMethod, abort),
                typeof model?.currentValue === 'string' ? model.currentValue : undefined,
              )
            : configModelCatalog(model, efforts);
          if (catalog.models.length > 0) publishModels?.(catalog.models);
          return {
            provider: this.agent.kind,
            readiness: 'ready',
            models: catalog.models,
            ...(session.accountLabel ? { accountLabel: session.accountLabel } : {}),
            ...(version ? { version } : {}),
            ...(catalog.defaultModelId ? { defaultModelId: catalog.defaultModelId } : {}),
          };
        } finally {
          stopCatalogUpdates?.();
          if (session) await session.close().catch(() => undefined);
        }
      });
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const login = /auth|login|credential|unauthori[sz]ed|api key|signed out/i.test(message);
      return unavailable(
        this.agent,
        login ? 'unauthenticated' : 'error',
        login ? `Run ${PROVIDER_SIGN_IN_COMMANDS[this.agent.kind]} to sign in.` : message,
        version,
      );
    }
  }

  private async withExecutableFallback<T>(start: (executable: string) => Promise<T>): Promise<T> {
    const candidates = acpExecutableCandidates(this.agent).filter((path) =>
      isRunnableAcpExecutable(this.agent, path),
    );
    if (candidates.length === 0) throw new Error(this.agent.installHint);
    let failure: Error | undefined;
    for (const executable of candidates) {
      try {
        return await start(executable);
      } catch (error) {
        if (!(error instanceof AcpLaunchError)) throw error;
        failure ??= error;
      }
    }
    throw failure ?? new Error(this.agent.installHint);
  }
}

async function checkAuthenticationProbe(
  agent: AcpHarness,
  executable: string,
  signal: AbortSignal,
): Promise<void> {
  const probe = agent.authenticationProbe;
  if (!probe) return;
  const companion = resolveAcpCompanion(executable, probe.executableName);
  if (!companion)
    throw new Error(`${PROVIDER_LABELS[agent.kind]} requires ${probe.executableName} on PATH.`);
  const result = await execAcp(companion, [...probe.args], {
    env: childEnv(),
    signal,
    timeout: 15_000,
  });
  if (result.stdout.trim() === probe.signedOutOutput) throw new Error('Authentication required');
}

async function execAcp(
  executable: string,
  args: string[],
  options: AcpCommandOptions,
): Promise<{ stdout: string; stderr: string }> {
  try {
    const invocation = wrapAcpInvocation(executable, args, options.env);
    return await exec(invocation.execPath, invocation.execArgs, {
      ...options,
      env: invocation.env,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
  } catch (error) {
    if (options.signal.aborted) throw error;
    throw new AcpLaunchError(error instanceof Error ? error : new Error(String(error)));
  }
}

function versionAtLeast(raw: string | undefined, minimum: string): boolean {
  const parse = (value: string | undefined) => {
    const match = value ? /^(\d+)\.(\d+)\.(\d+)/.exec(value) : null;
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
  };
  const version = parse(raw);
  const required = parse(minimum);
  if (!version || !required) return false;
  for (let index = 0; index < 3; index += 1) {
    if (version[index] !== required[index]) return version[index] > required[index];
  }
  return true;
}

// Choosing each advertised model once is the only authoritative way ACP reveals
// that model's own effort selector. The probe session is disposable and sends no prompt.
async function scanEffortMetadata(
  session: AcpSession,
  model: AcpSession['configOptions'][number] | undefined,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, AcpEffortMetadata>> {
  const scanned = new Map<string, AcpEffortMetadata>();
  const closeOnAbort = () => {
    void session.close().catch(() => undefined);
  };
  signal.addEventListener('abort', closeOnAbort, { once: true });
  let firstFailure: Error | undefined;
  const originalModelId = typeof model?.currentValue === 'string' ? model.currentValue : undefined;
  const originalEffort = effortMetadata(
    acpConfigOption(session.configOptions, 'effort'),
  ).defaultReasoningEffort;
  const values = selectValues(model);
  // Agents such as Pi can persist selections outside the probe session. Ending
  // on the current model and effort leaves those user-owned preferences unchanged.
  const scanOrder =
    originalModelId && values.includes(originalModelId)
      ? [...values.filter((modelId) => modelId !== originalModelId), originalModelId]
      : values;
  try {
    for (const modelId of scanOrder) {
      signal.throwIfAborted();
      try {
        await session.setModel({ modelId });
        scanned.set(modelId, effortMetadata(acpConfigOption(session.configOptions, 'effort')));
      } catch (error) {
        if (signal.aborted || session.isClosed || modelId === originalModelId) throw error;
        // A row that refuses selection remains in the ACP catalog without reasoning metadata.
        firstFailure ??= error instanceof Error ? error : new Error(String(error));
      }
    }
    if (
      originalModelId &&
      originalEffort &&
      scanned.get(originalModelId)?.supportedReasoningEfforts.includes(originalEffort)
    ) {
      const effort = acpConfigOption(session.configOptions, 'effort');
      if (effort?.currentValue !== originalEffort) {
        await session.setModel({ reasoningEffort: originalEffort });
        scanned.set(
          originalModelId,
          effortMetadata(acpConfigOption(session.configOptions, 'effort')),
        );
      }
    }
  } finally {
    signal.removeEventListener('abort', closeOnAbort);
  }
  if (scanned.size === 0 && firstFailure !== undefined) throw firstFailure;
  return scanned;
}

function probeSession(agent: AcpHarness, executable: string): AcpSession {
  return new AcpSession(
    agent,
    executable,
    {
      cwd: homedir(),
      autonomy: 'off',
      interactionMode: 'auto',
      mcpServers: [],
      interactions: {
        isActive: () => false,
        cancelPending: () => undefined,
        requestApproval: () => Promise.resolve('cancel'),
        requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
      },
    },
    { ...process.env, NO_BROWSER: 'true' },
  );
}

function unavailable(
  agent: AcpHarness,
  readiness: ProviderStatus['readiness'],
  message: string,
  version?: string,
): ProviderStatus {
  return {
    provider: agent.kind,
    readiness,
    message,
    models: [],
    ...(version ? { version } : {}),
  };
}
