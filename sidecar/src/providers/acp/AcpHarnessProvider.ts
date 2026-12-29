import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AcpRuntime,
  HarnessDefinition,
  ModelInfo,
  ProviderStatus,
  SkillInfo,
} from '@droidex/protocol';
import { resolveHarnessCli } from '../../Environment.js';
import { requireInertCheckout } from '../inertCheckout.js';
import { unavailableStatus } from '../providerStatus.js';
import { inQuestionFolder } from '../questionFolder.js';
import type {
  ProbedProvider,
  ProviderAnswer,
  ProviderForkHandle,
  ProviderForkSource,
  ProviderOpenInput,
  ProviderQuestion,
  ProviderResumeInput,
  SavedChat,
  SavedChatReplay,
  UsageReading,
} from '../session.js';
import type { AcpProviderKind } from './acpForkSeed.js';
import {
  acceptHarness,
  ASKS_NOTHING,
  createHarnessClient,
  harnessError,
  HarnessSignInError,
  HarnessUnsupportedError,
  isGated,
  isReadOnlyRole,
  startedWith,
  type AcpHarness,
  type HarnessApprovals,
  type HarnessRole,
} from './acpHarness.js';
import { AcpHarnessSession } from './acpHarnessSession.js';
import { configModelCatalog, effortMetadata } from './acpModels.js';
import { askAcpHarness, type HarnessQuestions } from './acpQuestion.js';
import { listSavedChats, replaySavedChat } from './acpSavedChats.js';
import { READ_ONLY_ENV } from './readOnlyCommand.js';
import { acpFork, acpProbeInput, scanAcpModels, scanModelIds } from './acpProvider.js';

/** Runs any harness whose definition has an ACP runtime. */
export class AcpHarnessProvider implements ProbedProvider {
  private readonly runtime: AcpRuntime;

  constructor(
    readonly kind: AcpProviderKind,
    private readonly definition: HarnessDefinition,
    private readonly approvals?: HarnessApprovals,
    private readonly readPlanLimits?: (signal: AbortSignal) => Promise<UsageReading>,
    private readonly questions?: HarnessQuestions,
  ) {
    if (definition.runtime.kind !== 'acp')
      throw new Error(`${definition.name} has no ACP runtime in its definition.`);
    this.runtime = definition.runtime;
  }

  async create(input: ProviderOpenInput): Promise<AcpHarnessSession> {
    const session = new AcpHarnessSession(await this.askingHarness(input), input);
    await session.open();
    return session;
  }

  async resume(providerSessionId: string, input: ProviderResumeInput): Promise<AcpHarnessSession> {
    const session = new AcpHarnessSession(await this.askingHarness(input), input);
    await session.open(providerSessionId);
    return session;
  }

  async fork(source: ProviderForkSource): Promise<ProviderForkHandle> {
    const harness = await this.askingHarness({ cwd: source.cwd });
    const { sessionMeta } = harness.runtime;
    return acpFork({
      provider: this.kind,
      label: this.definition.name,
      source,
      createClient: (cwd) => ({
        client: createHarnessClient(harness, { cwd }, ASKS_NOTHING),
      }),
      authenticate: (client, initialized, signal) =>
        acceptHarness(harness, client, initialized, signal),
      ...(sessionMeta ? { fallbackMeta: { ...sessionMeta } } : {}),
      mapError: (error) => harnessError(this.definition, error),
    });
  }

  /** None when the CLI is not installed, as with a harness whose files are not there. */
  async savedChats(signal: AbortSignal): Promise<SavedChat[]> {
    if (!resolveHarnessCli(this.definition.cli)) return [];
    return listSavedChats(await this.controlledHarness({}, undefined), signal);
  }

  async replaySavedChat(chat: SavedChat, signal: AbortSignal): Promise<SavedChatReplay> {
    return replaySavedChat(await this.controlledHarness({}, undefined), chat, signal);
  }

  async ask(question: ProviderQuestion, signal: AbortSignal): Promise<ProviderAnswer> {
    const { definition, questions } = this;
    if (!questions) throw new Error(`${definition.name} cannot answer outside a chat.`);
    return inQuestionFolder((cwd) =>
      askAcpHarness(this.harness(), questions, { ...question, cwd }, signal),
    );
  }

  readUsage(signal: AbortSignal): Promise<UsageReading> {
    return (
      this.readPlanLimits?.(signal) ??
      Promise.resolve({ meters: [], unavailable: 'no_plan_limits' })
    );
  }

  async probe(
    signal: AbortSignal,
    publishItems?: (items: SkillInfo[]) => void,
    publishModels?: (models: ModelInfo[]) => void,
  ): Promise<ProviderStatus> {
    const executable = resolveHarnessCli(this.definition.cli);
    if (!executable) return unavailableStatus(this.kind, 'missing', this.installHint());
    const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let session: AcpHarnessSession | undefined;
    let stopCatalogUpdates: (() => void) | undefined;
    try {
      session = new AcpHarnessSession(this.harness(executable), acpProbeInput());
      if (publishItems)
        stopCatalogUpdates = session.onCatalogUpdated((items) => {
          if (!signal.aborted) publishItems(items);
        });
      await session.open(undefined, abort);
      const { models, defaultModelId } = await this.readModels(session, abort);
      abort.throwIfAborted();
      if (models.length > 0) publishModels?.(models);
      return {
        provider: this.kind,
        readiness: 'ready',
        models,
        ...(session.agentVersion ? { version: session.agentVersion } : {}),
        ...(defaultModelId ? { defaultModelId } : {}),
      };
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof HarnessUnsupportedError)
        return unavailableStatus(this.kind, 'unsupported', message, error.version);
      return unavailableStatus(
        this.kind,
        error instanceof HarnessSignInError ? 'unauthenticated' : 'error',
        message,
        session?.agentVersion,
      );
    } finally {
      stopCatalogUpdates?.();
      await session?.close().catch(() => undefined);
    }
  }

  private async readModels(session: AcpHarnessSession, signal: AbortSignal) {
    const model = session.configOptions.find(({ category }) => category === 'model');
    const readEfforts = () =>
      effortMetadata(session.configOptions.find(({ category }) => category === 'thought_level'));
    const initialEffort = readEfforts().defaultReasoningEffort;
    const efforts = await scanAcpModels({
      modelIds: scanModelIds(model),
      signal,
      existingSession: session,
      throwOnAllFailed: true,
      readOption: readEfforts,
    });
    // A harness may remember the last model chosen, so the scan leaves the first one.
    if (typeof model?.currentValue === 'string')
      await session
        .setModel({
          modelId: model.currentValue,
          ...(initialEffort ? { reasoningEffort: initialEffort } : {}),
        })
        .catch(() => undefined);
    const { launchEffort, modelAccessMeta } = this.runtime;
    const catalog = configModelCatalog(model, efforts, modelAccessMeta);
    if (!launchEffort || !session.effortNeedsRestart(null)) return catalog;
    return {
      ...catalog,
      models: catalog.models.map((row) =>
        row.supportedReasoningEfforts?.length
          ? row
          : { ...row, supportedReasoningEfforts: [...launchEffort.levels] },
      ),
    };
  }

  private async askingHarness({
    cwd,
    disableNativeMemory,
    ...role
  }: HarnessRole & Pick<ProviderOpenInput, 'disableNativeMemory'> & { cwd?: string | undefined }) {
    const harness = await this.controlledHarness(role, cwd);
    const { memoryOff, systemPrompt } = this.runtime;
    const usesFolder = systemPrompt !== null && 'foldersEnv' in systemPrompt;
    const { cli } = harness.definition;
    return {
      ...harness,
      ...(disableNativeMemory && memoryOff
        ? {
            env: { ...harness.env, ...memoryOff.env },
            definition: {
              ...harness.definition,
              cli: { ...cli, launchArgs: [...(cli.launchArgs ?? []), ...(memoryOff.args ?? [])] },
            },
          }
        : {}),
      ...(usesFolder ? { guidanceFolder: join(tmpdir(), `droidex-guidance-${randomUUID()}`) } : {}),
    };
  }

  private async controlledHarness(role: HarnessRole, cwd: string | undefined): Promise<AcpHarness> {
    const harness = this.harness();
    const { approvals, definition } = this;
    if (!approvals) {
      if (isGated(role)) throw new Error(`${definition.name} cannot run Bot or Project work.`);
      return harness;
    }
    if (role.botTools && approvals.actsByItself)
      await requireInertCheckout(cwd, definition.name, approvals.actsByItself);
    const start = await approvals.start(role);
    return startedWith(
      harness,
      isReadOnlyRole(role) ? { ...start, env: { ...start.env, ...READ_ONLY_ENV } } : start,
    );
  }

  private harness(executable = resolveHarnessCli(this.definition.cli)): AcpHarness {
    if (!executable) throw new Error(this.installHint());
    return {
      provider: this.kind,
      definition: this.definition,
      runtime: this.runtime,
      executable,
      approvals: this.approvals,
    };
  }

  private installHint(): string {
    return `Install ${this.definition.name} in Settings, then run \`${this.definition.signIn.command}\` to sign in.`;
  }
}
