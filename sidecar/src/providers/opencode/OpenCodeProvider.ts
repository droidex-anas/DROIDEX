import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { childEnv } from '../../childEnv.js';
import type { ProviderStatus } from '@droidex/protocol';
import type {
  ProviderForkHandle,
  ProviderForkSource,
  ProviderOpenInput,
  ProviderResumeInput,
  ProbedProvider,
  UsageReading,
} from '../session.js';
import { openCodeMajor, resolveOpenCodePath } from './opencodeExecutable.js';
import { OpenCodeSession } from './opencodeSession.js';
import { OpenCodeClient } from './opencodeClient.js';
import { configModelCatalog } from './opencodeModels.js';
import { OPENCODE_KIND } from './opencodeKind.js';

const exec = promisify(execFile);
const INSTALL_HINT = 'Install OpenCode 2.x, then run opencode auth login.';

export class OpenCodeProvider implements ProbedProvider {
  readonly kind = OPENCODE_KIND;

  async create(input: ProviderOpenInput): Promise<OpenCodeSession> {
    const session = new OpenCodeSession(this.executable(), input);
    await session.open();
    return session;
  }

  async resume(providerSessionId: string, input: ProviderResumeInput): Promise<OpenCodeSession> {
    const session = new OpenCodeSession(this.executable(), input);
    await session.open(providerSessionId);
    return session;
  }

  async fork(source: ProviderForkSource): Promise<ProviderForkHandle> {
    if (source.forkPointId)
      throw new Error(
        'OpenCode ACP forks whole sessions only; checkpoint-scoped forks are not exposed yet.',
      );
    const cwd = source.cwd ?? homedir();
    const client = new OpenCodeClient(this.executable(), cwd, {
      update: () => undefined,
      permission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
      elicitation: () => Promise.resolve({ action: 'cancel' }),
    });
    try {
      const signal = AbortSignal.timeout(30_000);
      const initialized = await client.initialize(signal);
      if (!initialized.agentCapabilities?.sessionCapabilities?.fork)
        throw new Error('This OpenCode CLI cannot fork sessions.');
      await client.authenticate(initialized.authMethods, signal);
      const copy = await client.connection.agent.request(
        'session/fork',
        {
          sessionId: source.providerSessionId,
          cwd,
          mcpServers: [],
        },
        { cancellationSignal: signal, stopWaitingOnCancel: true },
      );
      return { providerSessionId: copy.sessionId };
    } finally {
      await client.stop();
    }
  }

  readUsage(): Promise<UsageReading> {
    return Promise.resolve({ meters: [], unavailable: 'no_plan_limits' });
  }

  async probe(
    signal: AbortSignal,
    publishItems?: Parameters<ProbedProvider['probe']>[1],
    publishModels?: Parameters<ProbedProvider['probe']>[2],
  ): Promise<ProviderStatus> {
    const executable = resolveOpenCodePath();
    if (!executable) return unavailable('missing', INSTALL_HINT);
    const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let session: OpenCodeSession | undefined;
    let stopCatalogUpdates: (() => void) | undefined;
    try {
      const reported = await exec(executable, ['--version'], {
        env: childEnv(),
        signal: abort,
        timeout: 15_000,
      });
      const version = /opencode\s+v?(\S+)/i.exec(reported.stdout)?.[1];
      const major = openCodeMajor(version);
      if (major !== undefined && major < 2)
        return unavailable(
          'unsupported',
          'OpenCode 1.x is unsupported; install OpenCode 2.x.',
          version,
        );
      session = probeSession(executable);
      if (publishItems)
        stopCatalogUpdates = session.onCatalogUpdated((items) => {
          if (!signal.aborted) publishItems(items);
        });
      await session.open(undefined, abort);
      abort.throwIfAborted();
      const model = session.configOptions.find((option) => option.id === 'model');
      const effort = session.configOptions.find((option) => option.id === 'effort');
      const models = configModelCatalog(model, effort);
      if (models.length > 0) publishModels?.(models);
      return {
        provider: OPENCODE_KIND,
        readiness: 'ready',
        models,
        ...(version ? { version } : {}),
      };
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const login = /auth|login|credential|unauthori[sz]ed|api key/i.test(message);
      return unavailable(
        login ? 'unauthenticated' : 'error',
        login ? 'Run opencode auth login to sign in.' : message,
      );
    } finally {
      stopCatalogUpdates?.();
      if (session) await session.close().catch(() => undefined);
    }
  }

  validateModelSettings(): void {
    // ACP rejects an unknown option value when it is applied.
  }

  private executable(): string {
    const executable = resolveOpenCodePath();
    if (!executable) throw new Error(INSTALL_HINT);
    return executable;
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
