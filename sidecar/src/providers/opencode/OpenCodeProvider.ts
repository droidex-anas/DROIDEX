import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { childEnv } from '../../childEnv.js';
import { isExecutable } from '../../Environment.js';
import type { ModelInfo, ProviderStatus, SkillInfo } from '@droidex/protocol';
import type {
  ProviderAnswer,
  ProviderForkHandle,
  ProviderForkSource,
  ProviderOpenInput,
  ProviderQuestion,
  ProviderResumeInput,
  ProbedProvider,
  UsageReading,
} from '../session.js';
import { unavailableStatus } from '../providerStatus.js';
import { configModelCatalog, effortMetadata } from '../acp/acpModels.js';
import { acpFork, acpProbeInput, scanAcpModels, scanModelIds } from '../acp/acpProvider.js';
import { inQuestionFolder } from '../questionFolder.js';
import {
  openCodeExecutableCandidates,
  parseOpenCodeVersion,
  wrapOpenCodeInvocation,
} from './opencodeExecutable.js';
import { askOpenCode } from './opencodeQuestion.js';
import {
  createOpenCodeClient,
  openCodeAuthRequiredError,
  OpenCodeLaunchError,
  OpenCodeSession,
} from './opencodeSession.js';

const exec = promisify(execFile);
const INSTALL_HINT = 'Install OpenCode, then run opencode auth login.';

interface OpenCodeCommandOptions {
  env: Record<string, string>;
  signal: AbortSignal;
  timeout: number;
}

export class OpenCodeProvider implements ProbedProvider {
  readonly kind = 'opencode';
  private readonly versions = new Map<string, string>();

  private async version(executable: string, probeSignal?: AbortSignal) {
    const cached = this.versions.get(executable);
    if (cached && !probeSignal) return cached;
    const reported = await execOpenCode(executable, ['--version'], {
      env: childEnv(),
      signal: probeSignal ?? AbortSignal.timeout(15_000),
      timeout: 15_000,
    });
    const version = parseOpenCodeVersion(reported.stdout);
    if (version) this.versions.set(executable, version);
    else this.versions.delete(executable);
    return version;
  }

  create(input: ProviderOpenInput): Promise<OpenCodeSession> {
    return this.withExecutableFallback(async (executable) => {
      const session = await this.session(executable, input);
      await session.open();
      return session;
    });
  }

  resume(providerSessionId: string, input: ProviderResumeInput): Promise<OpenCodeSession> {
    return this.withExecutableFallback(async (executable) => {
      const session = await this.session(executable, input);
      await session.open(providerSessionId);
      return session;
    });
  }

  private async session(executable: string, input: ProviderOpenInput | ProviderResumeInput) {
    const version = await this.version(executable);
    // Older ones run a checkout's plugins whatever OPENCODE_DISABLE_PROJECT_CONFIG says.
    if (input.botTools && version && /^(0|1\.[01])\./.test(version))
      throw new Error(`Bot needs OpenCode 1.2 or newer, and this is ${version}. Update OpenCode.`);
    return new OpenCodeSession(executable, input, version);
  }

  fork(source: ProviderForkSource): Promise<ProviderForkHandle> {
    return this.withExecutableFallback(async (executable) => {
      const version = await this.version(executable);
      return acpFork({
        provider: 'opencode',
        label: 'OpenCode',
        source,
        createClient: (cwd) => ({
          client: createOpenCodeClient(
            executable,
            cwd,
            {
              update: () => undefined,
              permission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
              elicitation: () => Promise.resolve({ action: 'cancel' }),
            },
            version,
          ),
        }),
        mapError: (error) =>
          openCodeAuthRequiredError(error) ??
          (error instanceof Error ? error : new Error(String(error))),
      });
    });
  }

  ask(question: ProviderQuestion, signal: AbortSignal): Promise<ProviderAnswer> {
    return this.withExecutableFallback(async (executable) => {
      const version = await this.version(executable);
      return inQuestionFolder((cwd) =>
        askOpenCode({ ...question, cwd }, executable, version, signal),
      );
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
    if (!openCodeExecutableCandidates().some(isExecutable))
      return unavailableStatus('opencode', 'missing', INSTALL_HINT);
    const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let version: string | undefined;
    try {
      return await this.withExecutableFallback(async (executable) => {
        version = undefined;
        let session: OpenCodeSession | undefined;
        let stopCatalogUpdates: (() => void) | undefined;
        try {
          version = await this.version(executable, abort);
          abort.throwIfAborted();
          session = new OpenCodeSession(executable, acpProbeInput(), version);
          if (publishItems)
            stopCatalogUpdates = session.onCatalogUpdated((items) => {
              if (!signal.aborted) publishItems(items);
            });
          await session.open(undefined, abort);
          await session.whenModelsCorrected(abort);
          const model = session.configOptions.find((option) => option.id === 'model');
          const efforts = await scanAcpModels({
            modelIds: scanModelIds(model),
            signal: abort,
            existingSession: session,
            throwOnAllFailed: true,
            readOption: (options) =>
              effortMetadata(options.find((option) => option.id === 'effort')),
          });
          abort.throwIfAborted();
          const catalog = configModelCatalog(model, efforts);
          if (catalog.models.length > 0) publishModels?.(catalog.models);
          return {
            provider: 'opencode',
            readiness: 'ready',
            models: catalog.models,
            ...(version ? { version } : {}),
            ...(catalog.defaultModelId ? { defaultModelId: catalog.defaultModelId } : {}),
          };
        } finally {
          stopCatalogUpdates?.();
          await session?.delete().catch(() => undefined);
          await session?.close().catch(() => undefined);
        }
      });
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const login = /auth|login|credential|unauthori[sz]ed|api key/i.test(message);
      return unavailableStatus(
        'opencode',
        login ? 'unauthenticated' : 'error',
        login ? 'Run opencode auth login to sign in.' : message,
        version,
      );
    }
  }

  private async withExecutableFallback<T>(start: (executable: string) => Promise<T>): Promise<T> {
    const candidates = openCodeExecutableCandidates().filter(isExecutable);
    if (candidates.length === 0) throw new Error(INSTALL_HINT);
    let failure: Error | undefined;
    for (const executable of candidates) {
      try {
        return await start(executable);
      } catch (error) {
        if (!(error instanceof OpenCodeLaunchError)) throw error;
        failure ??= error;
      }
    }
    throw failure ?? new Error(INSTALL_HINT);
  }
}

async function execOpenCode(
  executable: string,
  args: string[],
  options: OpenCodeCommandOptions,
): Promise<{ stdout: string; stderr: string }> {
  const invocation = wrapOpenCodeInvocation(executable, args);
  try {
    return await exec(invocation.execPath, invocation.execArgs, {
      ...options,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
  } catch (error) {
    if (options.signal.aborted) throw error;
    throw new OpenCodeLaunchError(error instanceof Error ? error : new Error(String(error)));
  }
}
