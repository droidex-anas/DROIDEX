import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { childEnv } from '../../childEnv.js';
import { streamingInvocation } from '../../CliInstaller.js';
import { HARNESSES, type ModelInfo, type ProviderStatus, type SkillInfo } from '@droidex/protocol';
import type {
  ProviderForkHandle,
  ProviderForkSource,
  ProbedProvider,
  ProviderOpenInput,
  ProviderResumeInput,
  UsageReading,
} from '../session.js';
import { unavailableStatus } from '../providerStatus.js';
import { acpFork, acpProbeInput, scanAcpModels, scanModelIds } from '../acp/acpProvider.js';
import { resolveHarnessCli } from '../../Environment.js';
import { requireInertDevinCheckout } from './devinBotContainment.js';
import { createDevinClient, DevinSession } from './devinSession.js';
import { DevinTerminals } from './devinTerminals.js';
import { authenticateDevin, readDevinLogin } from './devinCredentials.js';
import {
  configModels,
  parseDevinModelListing,
  thoughtMetadata,
  type DevinModelCatalog,
  type DevinThoughtMetadata,
} from './devinModels.js';

const exec = promisify(execFile);
const INSTALL_HINT = 'Install Devin CLI from https://cli.devin.ai, then run devin auth login.';
export const resolveDevinPath = () => resolveHarnessCli(HARNESSES.devin.cli);

export function runDevin(executable: string, args: string[], options: DevinCommandOptions) {
  const invocation = streamingInvocation({ command: executable, args });
  return exec(invocation.command, invocation.args, {
    ...options,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  });
}

interface DevinCommandOptions {
  cwd?: string | undefined;
  env: Record<string, string>;
  signal: AbortSignal;
  timeout: number;
}

export class DevinProvider implements ProbedProvider {
  readonly kind = 'devin';
  private thoughtMetadataVersion?: string;
  private readonly thoughtMetadata = new Map<string, DevinThoughtMetadata>();
  private modelCatalog?: DevinModelCatalog;
  private thoughtScan?: {
    version?: string;
    covered: readonly string[];
    signal: AbortSignal;
    promise: Promise<ReadonlyMap<string, DevinThoughtMetadata>>;
  };

  async create(input: ProviderOpenInput): Promise<DevinSession> {
    if (input.botTools) await requireInertDevinCheckout(input.cwd);
    // A chat must remain resumable even if the sidecar stops before its first turn.
    const session = new DevinSession(this.executable(), input, true);
    await session.open();
    return session;
  }

  async resume(providerSessionId: string, input: ProviderResumeInput): Promise<DevinSession> {
    if (input.botTools) await requireInertDevinCheckout(input.cwd);
    const session = new DevinSession(this.executable(), input);
    await session.open(providerSessionId);
    return session;
  }

  fork(source: ProviderForkSource): Promise<ProviderForkHandle> {
    const executable = this.executable();
    return acpFork({
      provider: 'devin',
      label: 'Devin',
      source,
      createClient: (cwd) => {
        const terminals = new DevinTerminals(
          cwd,
          () => false,
          () => undefined,
        );
        const client = createDevinClient(executable, cwd, terminals, {
          update: () => undefined,
          permission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
        });
        return { client, cleanup: () => terminals.close() };
      },
      authenticate: (client, initialized, signal) =>
        authenticateDevin(client, initialized.authMethods, signal),
      validateFallback: (initialized) => {
        if (initialized.agentCapabilities?._meta?.['cognition.ai/persistOnCreate'] !== true)
          throw new Error(
            'This Devin CLI cannot persist an idle copy. Update Devin and try again.',
          );
      },
      fallbackMeta: { 'cognition.ai/persistOnCreate': true },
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
    const executable = resolveDevinPath();
    if (!executable) return unavailableStatus('devin', 'missing', INSTALL_HINT);
    const abort = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const catalogAbortController = new AbortController();
    const catalogAbort = AbortSignal.any([
      signal,
      AbortSignal.timeout(45_000),
      catalogAbortController.signal,
    ]);
    let session: DevinSession | undefined;
    let stopCatalogUpdates: (() => void) | undefined;
    let version: string | undefined;
    try {
      const options: DevinCommandOptions = { env: childEnv(), signal: abort, timeout: 15_000 };
      const catalogOptions: DevinCommandOptions = {
        env: childEnv(),
        signal: catalogAbort,
        timeout: 45_000,
      };
      const reported = await runDevin(executable, ['--version'], options);
      version = /devin\s+(\S+)/i.exec(reported.stdout)?.[1];
      if (!(await readDevinLogin()))
        return unavailableStatus(
          'devin',
          'unauthenticated',
          'Run devin auth login to sign in.',
          version,
        );
      abort.throwIfAborted();
      this.retainEnrichmentVersion(version);
      const listedCatalog = readDevinModelCatalog(executable, catalogOptions).then((catalog) => {
        if (catalog && this.thoughtMetadataVersion === version) this.modelCatalog = catalog;
        return catalog;
      });
      session = new DevinSession(executable, acpProbeInput());
      if (publishItems)
        stopCatalogUpdates = session.onCatalogUpdated((items) => {
          if (!signal.aborted) publishItems(items);
        });
      await session.open(undefined, abort);
      abort.throwIfAborted();
      const model = session.configOptions.find((option) => option.id === 'model');
      const thought = session.configOptions.find((option) => option.id === 'thought_level');
      const scanned = this.scanThoughts(executable, model, version, signal).catch(() => undefined);
      const models = await this.resolveProbeModels({
        model,
        thought,
        version,
        listedCatalog,
        scanned,
        signal,
        publishModels,
      });
      await session.delete();
      abort.throwIfAborted();
      return {
        provider: 'devin',
        readiness: 'ready',
        version,
        models,
        ...(model?.type === 'select' ? { defaultModelId: model.currentValue } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const rejected =
        /authentication failed|invalid api key|authentication required|not logged in/i.test(
          message,
        );
      catalogAbortController.abort();
      return unavailableStatus(
        'devin',
        rejected ? 'unauthenticated' : 'error',
        rejected
          ? 'Devin rejected the stored credential. Run devin auth login to sign in again.'
          : message,
        version,
      );
    } finally {
      stopCatalogUpdates?.();
      try {
        await session?.close();
      } catch {
        // Cleanup of a disposable probe session must not replace the probe's answer.
      }
    }
  }

  private async resolveProbeModels(params: {
    model: DevinSession['configOptions'][number] | undefined;
    thought: DevinSession['configOptions'][number] | undefined;
    version: string | undefined;
    listedCatalog: Promise<DevinModelCatalog | undefined>;
    scanned: Promise<ReadonlyMap<string, DevinThoughtMetadata> | undefined>;
    signal: AbortSignal;
    publishModels?: (models: ModelInfo[]) => void;
  }): Promise<ModelInfo[]> {
    const { model, thought, version, listedCatalog, scanned, signal, publishModels } = params;
    if (!publishModels) {
      const [catalog, metadata] = await Promise.all([listedCatalog, scanned]);
      return configModels(
        model,
        thought,
        catalog ?? this.cachedEnrichment(version).catalog,
        metadata,
      );
    }
    const cached = this.cachedEnrichment(version);
    let catalog = cached.catalog;
    let thoughts = cached.thoughts;
    let scanFinished = false;
    const publishEnriched = () => {
      if (!scanFinished || signal.aborted) return;
      publishModels(configModels(model, thought, catalog, thoughts));
    };
    void listedCatalog
      .then((listed) => {
        if (listed) catalog = listed;
        publishEnriched();
      })
      .catch(() => undefined);
    void scanned
      .then((metadata) => {
        if (metadata) thoughts = metadata;
        scanFinished = true;
        publishEnriched();
      })
      .catch(() => undefined);
    return configModels(model, thought, catalog, thoughts);
  }

  private retainEnrichmentVersion(version?: string): void {
    if (this.thoughtMetadataVersion === version) return;
    this.thoughtMetadataVersion = version;
    this.thoughtMetadata.clear();
    this.modelCatalog = undefined;
    this.thoughtScan = undefined;
  }

  private cachedEnrichment(version?: string): {
    thoughts: ReadonlyMap<string, DevinThoughtMetadata>;
    catalog?: DevinModelCatalog;
  } {
    this.retainEnrichmentVersion(version);
    return { thoughts: new Map(this.thoughtMetadata), catalog: this.modelCatalog };
  }

  private scanThoughts(
    executable: string,
    model: DevinSession['configOptions'][number] | undefined,
    version: string | undefined,
    probeSignal: AbortSignal,
  ): Promise<ReadonlyMap<string, DevinThoughtMetadata>> {
    const cached = this.cachedEnrichment(version).thoughts;
    const missing = scanModelIds(
      model,
      (modelId) => !modelId.startsWith('fusion-') && !cached.has(modelId),
    );
    if (missing.length === 0) return Promise.resolve(cached);
    const current = this.thoughtScan;
    const existing =
      current !== undefined &&
      current.version === version &&
      !current.signal.aborted &&
      missing.every((modelId) => current.covered.includes(modelId))
        ? current.promise
        : undefined;
    const scan =
      existing ??
      (async () => {
        const scanSignal = AbortSignal.any([probeSignal, AbortSignal.timeout(45_000)]);
        const promise = scanAcpModels({
          modelIds: missing,
          signal: scanSignal,
          createSession: () => new DevinSession(executable, acpProbeInput()),
          deleteSession: (session) => session.delete(),
          readOption: (options) =>
            thoughtMetadata(options.find((option) => option.id === 'thought_level')),
        });
        const currentScan = { version, covered: missing, signal: scanSignal, promise };
        this.thoughtScan = currentScan;
        try {
          const scanned = await promise;
          if (this.thoughtMetadataVersion === version)
            for (const [modelId, metadata] of scanned) this.thoughtMetadata.set(modelId, metadata);
          return scanned;
        } finally {
          if (this.thoughtScan === currentScan) this.thoughtScan = undefined;
        }
      })();
    return scan.then((scanned) => new Map([...cached, ...scanned]));
  }

  private executable(): string {
    const executable = resolveDevinPath();
    if (!executable) throw new Error(INSTALL_HINT);
    return executable;
  }
}

async function readDevinModelCatalog(
  executable: string,
  options: DevinCommandOptions,
): Promise<DevinModelCatalog | undefined> {
  try {
    const listed = await runDevin(executable, ['models', 'list', '--format', 'json'], options);
    return parseDevinModelListing(listed.stdout);
  } catch {
    return undefined;
  }
}
