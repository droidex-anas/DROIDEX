import { homedir } from 'node:os';
import type { InitializeResponse, SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import type { ProviderForkHandle, ProviderForkSource, ProviderOpenInput } from '../session.js';
import type { AcpClient } from './acpClient.js';
import { readAcpForkSeed, saveAcpForkSeed, type AcpProviderKind } from './acpForkSeed.js';
import { selectValues } from './acpModels.js';
import type { AcpSession } from './acpSession.js';
import { copyTold } from './acpToldGuidance.js';

export function acpProbeInput(): ProviderOpenInput {
  return {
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
  };
}

interface AcpForkOptions {
  provider: AcpProviderKind;
  label: string;
  source: ProviderForkSource;
  createClient: (cwd: string) => { client: AcpClient; cleanup?: () => Promise<void> };
  authenticate?: (
    client: AcpClient,
    initialized: InitializeResponse,
    signal: AbortSignal,
  ) => Promise<void>;
  validateFallback?: (initialized: InitializeResponse) => void;
  fallbackMeta?: Record<string, unknown>;
  mapError?: (error: unknown) => Error;
}

export async function acpFork(options: AcpForkOptions): Promise<ProviderForkHandle> {
  const cwd = options.source.cwd ?? homedir();
  const { client, cleanup } = options.createClient(cwd);
  try {
    const signal = AbortSignal.timeout(30_000);
    const initialized = await client.initialize(signal);
    const native = await canUseNativeFork(options, initialized);
    if (!native) validateFallbackFork(options, initialized);
    await options.authenticate?.(client, initialized, signal);
    const copy = await requestForkSession(client, options, cwd, native, signal);
    if (native) await copyTold(options.provider, options.source.providerSessionId, copy.sessionId);
    else if (options.source.transcriptSeed !== undefined)
      await saveAcpForkSeed(options.provider, copy.sessionId, options.source.transcriptSeed);
    return { providerSessionId: copy.sessionId };
  } catch (error) {
    throw options.mapError ? options.mapError(error) : error;
  } finally {
    try {
      await client.stop();
    } finally {
      await cleanup?.();
    }
  }
}

async function canUseNativeFork(
  options: AcpForkOptions,
  initialized: InitializeResponse,
): Promise<boolean> {
  // Transcript turn points are not ACP cursors. A source holding an unsent
  // seed has backend history missing that seed, so cloning natively is incomplete.
  if (initialized.agentCapabilities?.sessionCapabilities?.fork == null) return false;
  if (options.source.forkPointId) return false;
  return (await readAcpForkSeed(options.provider, options.source.providerSessionId)) === undefined;
}

function validateFallbackFork(options: AcpForkOptions, initialized: InitializeResponse): void {
  if (!options.source.transcriptSeed?.trim())
    throw new Error(
      `Cannot fork ${options.label}: the app-owned transcript is unavailable or empty.`,
    );
  options.validateFallback?.(initialized);
}

function requestForkSession(
  client: AcpClient,
  options: AcpForkOptions,
  cwd: string,
  native: boolean,
  signal: AbortSignal,
) {
  const requestOptions = { cancellationSignal: signal, stopWaitingOnCancel: true };
  if (native)
    return client.connection.agent.request(
      'session/fork',
      { sessionId: options.source.providerSessionId, cwd, mcpServers: [] },
      requestOptions,
    );
  return client.connection.agent.request(
    'session/new',
    { cwd, mcpServers: [], ...(options.fallbackMeta ? { _meta: options.fallbackMeta } : {}) },
    requestOptions,
  );
}

interface ScanAcpModelsOptions<T, S extends AcpSession = AcpSession> {
  modelIds: readonly string[];
  signal: AbortSignal;
  existingSession?: S;
  createSession?: () => S;
  deleteSession?: (session: S) => Promise<void>;
  readOption: (configOptions: readonly SessionConfigOption[]) => T;
  throwOnAllFailed?: boolean;
}

export async function scanAcpModels<T, S extends AcpSession = AcpSession>(
  options: ScanAcpModelsOptions<T, S>,
): Promise<ReadonlyMap<string, T>> {
  const scanned = new Map<string, T>();
  if (options.modelIds.length === 0) return scanned;
  const concurrency = options.existingSession ? 1 : Math.min(4, options.modelIds.length);
  const chunks = Array.from({ length: concurrency }, (): string[] => []);
  options.modelIds.forEach((modelId, index) => chunks[index % concurrency]?.push(modelId));
  const sessions = new Set<S>();
  const closeOnAbort = () => {
    for (const session of sessions) void session.close().catch(() => undefined);
  };
  options.signal.addEventListener('abort', closeOnAbort, { once: true });
  let firstFailure: Error | undefined;
  const runChunk = async (chunk: readonly string[]) => {
    const owned = !options.existingSession;
    const session = options.existingSession ?? options.createSession?.();
    if (!session) return;
    sessions.add(session);
    try {
      if (owned) await session.open(undefined, options.signal);
      for (const modelId of chunk) {
        options.signal.throwIfAborted();
        try {
          await session.setModel({ modelId });
          scanned.set(modelId, options.readOption(session.configOptions));
        } catch (error) {
          if (options.throwOnAllFailed && (options.signal.aborted || session.isClosed)) throw error;
          firstFailure ??= error instanceof Error ? error : new Error(String(error));
        }
      }
    } catch (error) {
      if (options.throwOnAllFailed) throw error;
    } finally {
      if (owned) {
        await options.deleteSession?.(session).catch(() => undefined);
        await session.close().catch(() => undefined);
      }
      sessions.delete(session);
    }
  };
  try {
    await Promise.all(chunks.map(runChunk));
  } finally {
    options.signal.removeEventListener('abort', closeOnAbort);
  }
  if (options.throwOnAllFailed && scanned.size === 0 && firstFailure !== undefined)
    throw firstFailure;
  return scanned;
}

export function scanModelIds(
  model: SessionConfigOption | undefined,
  filter?: (modelId: string) => boolean,
): string[] {
  const ids = selectValues(model);
  return filter ? ids.filter(filter) : ids;
}
