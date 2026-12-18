import { execFile } from 'node:child_process';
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
import { unavailableStatus } from '../providerStatus.js';
import {
  acpExecutableCandidates,
  isRunnableAcpExecutable,
  parseAcpVersion,
  wrapAcpInvocation,
} from './acpExecutable.js';
import { acpFork, acpProbeInput } from './acpProvider.js';
import {
  AcpHarnessLaunchError,
  AcpHarnessSession,
  acpHarnessAuthRequiredError,
  authenticateAcpHarness,
  createAcpHarnessClient,
} from './acpHarnessSession.js';
import {
  acpConfigOption,
  configModelCatalog,
  effortMetadata,
  selectValues,
  type AcpEffortMetadata,
} from './acpModels.js';
import type { AcpHarness } from './acpAgents.js';

const exec = promisify(execFile);

interface AcpCommandOptions {
  env: Record<string, string>;
  signal: AbortSignal;
  timeout: number;
}

export class AcpHarnessProvider implements ProbedProvider {
  readonly kind: AcpHarness['kind'];

  constructor(private readonly agent: AcpHarness) {
    this.kind = agent.kind;
  }

  async create(input: ProviderOpenInput): Promise<AcpHarnessSession> {
    return this.withExecutableFallback(async (executable) => {
      const session = new AcpHarnessSession(this.agent, executable, input);
      await session.open();
      return session;
    });
  }

  async resume(providerSessionId: string, input: ProviderResumeInput): Promise<AcpHarnessSession> {
    return this.withExecutableFallback(async (executable) => {
      const session = new AcpHarnessSession(this.agent, executable, input);
      await session.open(providerSessionId);
      return session;
    });
  }

  fork(source: ProviderForkSource): Promise<ProviderForkHandle> {
    return this.withExecutableFallback((executable) =>
      acpFork({
        provider: this.agent.kind,
        label: PROVIDER_LABELS[this.agent.kind],
        source,
        createClient: (cwd) => ({
          client: createAcpHarnessClient(
            this.agent,
            executable,
            cwd,
            {
              update: () => undefined,
              permission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
              isClosed: () => false,
            },
            acpProbeInput().interactions,
          ),
        }),
        authenticate: (client, initialized, signal) =>
          authenticateAcpHarness(client, this.agent, initialized, signal).then(() => undefined),
        mapError: (error) =>
          acpHarnessAuthRequiredError(error, this.agent) ??
          (error instanceof Error ? error : new Error(String(error))),
      }),
    );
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
      return unavailableStatus(this.agent.kind, 'missing', this.agent.installHint);
    const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let version: string | undefined;
    try {
      return await this.withExecutableFallback(async (executable) => {
        version = undefined;
        let session: AcpHarnessSession | undefined;
        let stopCatalogUpdates: (() => void) | undefined;
        try {
          const reported = await execAcp(executable, ['--version'], {
            env: childEnv(),
            signal: abort,
            timeout: 15_000,
          });
          version = parseAcpVersion(reported.stdout);
          session = new AcpHarnessSession(this.agent, executable, acpProbeInput(), {
            ...process.env,
            NO_BROWSER: 'true',
          });
          if (publishItems)
            stopCatalogUpdates = session.onCatalogUpdated((items) => {
              if (!signal.aborted) publishItems(items);
            });
          await session.open(undefined, abort);
          abort.throwIfAborted();
          const model = acpConfigOption(session.configOptions, 'model');
          const efforts =
            this.agent.scanModelEfforts === true
              ? await scanEffortMetadata(session, model, abort)
              : new Map<string, AcpEffortMetadata>();
          abort.throwIfAborted();
          const catalog = configModelCatalog(model, efforts);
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
      return unavailableStatus(
        this.agent.kind,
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
        if (!(error instanceof AcpHarnessLaunchError)) throw error;
        failure ??= error;
      }
    }
    throw failure ?? new Error(this.agent.installHint);
  }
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
    throw new AcpHarnessLaunchError(error instanceof Error ? error : new Error(String(error)));
  }
}

// Choosing each advertised model once is the only authoritative way ACP reveals
// that model's own effort selector. The probe session is disposable and sends no prompt.
async function scanEffortMetadata(
  session: AcpHarnessSession,
  model: AcpHarnessSession['configOptions'][number] | undefined,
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
  // Agents can persist selections outside the probe session. Ending on the
  // current model and effort leaves those user-owned preferences unchanged.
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
