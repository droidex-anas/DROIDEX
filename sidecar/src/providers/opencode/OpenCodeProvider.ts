import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { childEnv } from '../../childEnv.js';
import { isExecutable } from '../../Environment.js';
import type { ProviderStatus } from '@droidex/protocol';
import type {
  ProviderForkHandle,
  ProviderForkSource,
  ProviderOpenInput,
  ProviderResumeInput,
  ProbedProvider,
  UsageReading,
} from '../session.js';
import {
  openCodeExecutableCandidates,
  parseOpenCodeVersion,
  wrapOpenCodeInvocation,
} from './opencodeExecutable.js';
import { readOpenCodeForkSeed, saveOpenCodeForkSeed } from './opencodeForkSeed.js';
import { OpenCodeSession } from './opencodeSession.js';
import {
  OpenCodeClient,
  OpenCodeLaunchError,
  openCodeAuthRequiredError,
} from './opencodeClient.js';
import { configModelCatalog, parseOpenCodeModelListing } from './opencodeModels.js';
import { OPENCODE_KIND } from './opencodeKind.js';

const exec = promisify(execFile);
const INSTALL_HINT = 'Install OpenCode, then run opencode auth login.';

interface OpenCodeCommandOptions {
  env: Record<string, string>;
  signal: AbortSignal;
  timeout: number;
}

export class OpenCodeProvider implements ProbedProvider {
  readonly kind = OPENCODE_KIND;

  async create(input: ProviderOpenInput): Promise<OpenCodeSession> {
    return this.withExecutableFallback(async (executable) => {
      const session = new OpenCodeSession(executable, input);
      await session.open();
      return session;
    });
  }

  async resume(providerSessionId: string, input: ProviderResumeInput): Promise<OpenCodeSession> {
    return this.withExecutableFallback(async (executable) => {
      const session = new OpenCodeSession(executable, input);
      await session.open(providerSessionId);
      return session;
    });
  }

  async fork(source: ProviderForkSource): Promise<ProviderForkHandle> {
    return this.withExecutableFallback(async (executable) => {
      const cwd = source.cwd ?? homedir();
      const client = new OpenCodeClient(executable, cwd, {
        update: () => undefined,
        permission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
        elicitation: () => Promise.resolve({ action: 'cancel' }),
      });
      try {
        const signal = AbortSignal.timeout(30_000);
        const initialized = await client.initialize(signal);
        // Transcript turn points are not ACP cursors. A source holding an unsent
        // seed has backend history that is missing that seed, so cloning it
        // natively would clone incomplete context.
        const native =
          initialized.agentCapabilities?.sessionCapabilities?.fork != null &&
          !source.forkPointId &&
          (await readOpenCodeForkSeed(source.providerSessionId)) === undefined;
        if (!native && !source.transcriptSeed?.trim())
          throw new Error(
            'Cannot fork OpenCode: the app-owned transcript is unavailable or empty.',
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
          await saveOpenCodeForkSeed(copy.sessionId, source.transcriptSeed);
        return { providerSessionId: copy.sessionId };
      } catch (error) {
        throw openCodeAuthRequiredError(error) ?? error;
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
    publishItems?: Parameters<ProbedProvider['probe']>[1],
    publishModels?: Parameters<ProbedProvider['probe']>[2],
  ): Promise<ProviderStatus> {
    if (!openCodeExecutableCandidates().some(isExecutable))
      return unavailable('missing', INSTALL_HINT);
    const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let version: string | undefined;
    try {
      return await this.withExecutableFallback(async (executable) => {
        version = undefined;
        let session: OpenCodeSession | undefined;
        let stopCatalogUpdates: (() => void) | undefined;
        try {
          const reported = await execOpenCode(executable, ['--version'], {
            env: childEnv(),
            signal: abort,
            timeout: 15_000,
          });
          version = parseOpenCodeVersion(reported.stdout);
          session = probeSession(executable);
          if (publishItems)
            stopCatalogUpdates = session.onCatalogUpdated((items) => {
              if (!signal.aborted) publishItems(items);
            });
          await session.open(undefined, abort);
          abort.throwIfAborted();
          const model = session.configOptions.find((option) => option.id === 'model');
          const effort = session.configOptions.find((option) => option.id === 'effort');
          const listing = await readOpenCodeModelListing(executable, {
            env: childEnv(),
            signal: abort,
            timeout: 15_000,
          });
          abort.throwIfAborted();
          const catalog = configModelCatalog(model, effort, listing);
          if (catalog.models.length > 0) publishModels?.(catalog.models);
          return {
            provider: OPENCODE_KIND,
            readiness: 'ready',
            models: catalog.models,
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
      const login = /auth|login|credential|unauthori[sz]ed|api key/i.test(message);
      return unavailable(
        login ? 'unauthenticated' : 'error',
        login ? 'Run opencode auth login to sign in.' : message,
        version,
      );
    }
  }

  validateModelSettings(): void {
    // ACP rejects an unknown option value when it is applied.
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

async function readOpenCodeModelListing(
  executable: string,
  options: OpenCodeCommandOptions,
): Promise<ReturnType<typeof parseOpenCodeModelListing>> {
  try {
    const listed = await execOpenCode(executable, ['models', '--verbose'], options);
    return parseOpenCodeModelListing(listed.stdout);
  } catch {
    // Cost, context and variant metadata enrich the picker; an older or
    // signed-out CLI still has a usable ACP catalog without it.
    return undefined;
  }
}

function probeSession(executable: string): OpenCodeSession {
  return new OpenCodeSession(executable, {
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
  });
}

function unavailable(
  readiness: ProviderStatus['readiness'],
  message: string,
  version?: string,
): ProviderStatus {
  return {
    provider: OPENCODE_KIND,
    readiness,
    message,
    models: [],
    ...(version ? { version } : {}),
  };
}
