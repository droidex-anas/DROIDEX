import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  BotChildKind,
  BotDepth,
  BotHomeSettings,
  BotToolRole,
  ProviderStatus,
} from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { repositoryRoot, resolveCommit } from '../gitWorktrees.js';
import {
  hasThreadWorkspace,
  openThreadWorkspace,
  threadWorkspaceTarget,
} from '../projects/threadWorkspace.js';
import type { BotHomeHost } from './BotRuntime.js';
import { botToolSet } from './botMcpServer.js';
import type { BotService } from './BotService.js';
import type { BotChildLaunch, BotIntent, BotRecord } from './botStore.js';
import { childBrief } from './botGuidance.js';

export interface ChildStartInput {
  commitmentId: string;
  brief: string;
  doneWhen: string;
  workspace: string;
  kind: BotChildKind;
  depth: BotDepth;
  route: 'auto' | BotHomeSettings;
}

type LaunchKey = Pick<BotIntent, 'actionId' | 'fingerprint'>;

export function childRole(kind: BotChildKind): Exclude<BotToolRole, 'home'> {
  return kind === 'implement' ? 'writer' : 'reader';
}

function loginEnabled(
  bot: Readonly<BotRecord>,
  kind: BotChildKind,
  login: BotHomeSettings['login'],
) {
  const { provider } = login;
  // Only the Codex adapter currently contains writer tools.
  if (provider !== 'codex' && (provider !== 'claude' || kind === 'implement')) return false;
  return bot.delegation.logins.some(
    (grant) => grant.enabled && isDeepStrictEqual(grant.login, login),
  );
}

export function requireChildScope(bot: Readonly<BotRecord>, child: BotChildLaunch): void {
  const commitment = bot.commitments.find((item) => item.commitmentId === child.commitmentId);
  if (
    !commitment ||
    ['verified', 'failed', 'cancelled'].includes(commitment.status) ||
    !bot.delegation.workspaces.includes(child.workspaceGrant) ||
    !loginEnabled(bot, child.kind, child.settings.login) ||
    child.manifest !== botToolSet(childRole(child.kind))
  )
    throw new Error('This child no longer has an active assignment and workspace grant.');
}

export function requireChildDispatch(bot: Readonly<BotRecord>, child: BotChildLaunch): void {
  const commitment = bot.commitments.find((item) => item.commitmentId === child.commitmentId);
  if (
    bot.paused ||
    !['ready', 'running', 'needs-user'].some((status) => status === commitment?.status)
  )
    throw new Error('Resume the commitment before dispatching this child.');
}

export async function checkChildWorkspace(child: BotChildLaunch): Promise<void> {
  await checkWorkspaceGrant(child);
  if (!(await hasThreadWorkspace(child.workspace))) {
    throw new Error(
      `Restore the reserved worktree on ${child.workspace.branch} before opening the child.`,
    );
  }
}

async function checkWorkspaceGrant(child: BotChildLaunch): Promise<void> {
  if ((await realpath(child.workspaceGrant)) !== child.workspace.root)
    throw new Error('The granted checkout moved. Restore it before opening the child.');
}

function result(child: BotChildLaunch, delivery: BotIntent['state']) {
  const {
    appSessionId: chat,
    settings: { login, modelId, reasoningEffort },
    workspace,
    kind,
  } = child;
  return {
    chat,
    harness: login.provider,
    login,
    model: modelId,
    effort: reasoningEffort,
    role: childRole(kind),
    branch: workspace.branch,
    delivery,
  };
}

/** Uses the catalog until the Bot router owns candidate selection. Admission is always shared. */
async function chooseSettings(
  host: BotHomeHost,
  bot: BotRecord,
  input: ChildStartInput,
): Promise<BotHomeSettings> {
  const requested = requestedSettings(bot, input);
  const catalog = await host.catalog();
  for (const status of catalog) {
    const login = { provider: status.provider };
    if (requested?.login && !isDeepStrictEqual(login, requested.login)) continue;
    if (status.readiness !== 'ready' || !loginEnabled(bot, input.kind, login)) continue;
    const depthModel = bot.delegation.depthModels.find(
      (row) => row.depth === input.depth && isDeepStrictEqual(row.login, login),
    );
    const model = selectModel(
      status,
      requested?.modelId ?? depthModel?.modelId,
      requested?.reasoningEffort,
    );
    if (!model || !(await host.canRunHome(login.provider))) continue;
    return { login, ...model };
  }
  throw new Error(
    'No signed-in, enabled harness supports this child role and its requested settings.',
  );
}

function requestedSettings(bot: BotRecord, input: ChildStartInput) {
  const pin = bot.delegation.pins.find(({ kind }) => kind === input.kind);
  if (input.route === 'auto') return pin;
  const selection = {
    ...input.route,
    reasoningEffort: input.route.reasoningEffort ?? pin?.reasoningEffort,
  };
  if (!matchesPin(selection, pin))
    throw new Error('This route conflicts with the user’s delegation pins.');
  return selection;
}

function matchesPin(settings: BotHomeSettings, pin?: Partial<BotHomeSettings>): boolean {
  return (
    (!pin?.login || isDeepStrictEqual(pin.login, settings.login)) &&
    (!pin?.modelId || pin.modelId === settings.modelId) &&
    (!pin?.reasoningEffort || pin.reasoningEffort === settings.reasoningEffort)
  );
}

function selectModel(
  status: ProviderStatus,
  modelId: string | undefined,
  effort: BotHomeSettings['reasoningEffort'],
) {
  const model =
    status.models.find(({ id }) => id === (modelId ?? status.defaultModelId)) ??
    (modelId === undefined ? status.models.at(0) : undefined);
  if (!model) return undefined;
  if (
    effort &&
    !model.supportedReasoningEfforts?.includes(effort) &&
    effort !== model.defaultReasoningEffort
  )
    return undefined;
  const reasoningEffort = effort ?? model.defaultReasoningEffort;
  return { modelId: model.id, ...(reasoningEffort && { reasoningEffort }) };
}

export class BotChildLauncher {
  private readonly launching = new Map<
    string,
    { fingerprint: string; outcome: Promise<ReturnType<typeof result>> }
  >();

  constructor(
    private readonly service: BotService,
    private readonly host: BotHomeHost,
    private readonly requireRunning: () => void,
  ) {}

  start(input: ChildStartInput, requireHome: () => void) {
    const route =
      input.route === 'auto'
        ? 'auto'
        : {
            provider: input.route.login.provider,
            droidProfile: input.route.login.droidProfile,
            modelId: input.route.modelId,
            reasoningEffort: input.route.reasoningEffort,
          };
    const key = {
      actionId: `chat_start:${digest([input.commitmentId, input.workspace, input.kind, input.doneWhen])}`,
      fingerprint: digest([
        input.commitmentId,
        input.workspace,
        input.kind,
        input.depth,
        input.doneWhen,
        input.brief,
        route,
      ]),
    };
    return this.once(key, async () => {
      requireHome();
      const bot = this.service.readRecord();
      if (bot.intents.some(({ actionId }) => actionId === key.actionId)) return this.launch(key);

      const item = bot.commitments.find(({ commitmentId }) => commitmentId === input.commitmentId);
      if (!item || !['ready', 'running'].includes(item.status))
        throw new Error('Start a child from a ready or running commitment.');
      if (!isAbsolute(input.workspace) || !bot.delegation.workspaces.includes(input.workspace))
        throw new Error(
          'Grant this repository in Bot delegation settings before starting a child.',
        );

      const root = await realpath(input.workspace);
      requireHome();
      if ((await repositoryRoot(root)) !== root)
        throw new Error('Choose a granted Git checkout root.');
      const base = await resolveCommit(root);
      requireHome();
      if (!base) throw new Error('The granted checkout has no commit to start from.');
      const settings = await chooseSettings(this.host, bot, input);
      const appSessionId = randomUUID();
      const workspace = threadWorkspaceTarget(root, appSessionId, base);
      const title = item.title;
      const child: BotChildLaunch = {
        appSessionId,
        commitmentId: item.commitmentId,
        title,
        kind: input.kind,
        settings,
        workspace,
        manifest: botToolSet(childRole(input.kind)),
        policyRevision: bot.delegation.revision,
        workspaceGrant: input.workspace,
        epoch: 0,
        prompt: childBrief(item, input, workspace),
      };
      await this.service.reserveChild(key, child, () => {
        requireHome();
        const current = this.service.peek((record) =>
          record.commitments.find(({ commitmentId }) => commitmentId === item.commitmentId),
        );
        if (
          current?.goal !== item.goal ||
          current.scope !== item.scope ||
          !isDeepStrictEqual(current.criteria, item.criteria)
        )
          throw new Error(
            'The assignment changed. Re-read the commitment before starting a child.',
          );
      });
      return this.launch(key);
    });
  }

  /** Recovery uses the original target, settings and delivery identity, even on a different Home. */
  async recover(
    onBlocked: (child: BotChildLaunch, error: unknown) => Promise<void>,
  ): Promise<void> {
    const pending = this.service.peek(({ intents }) =>
      intents.flatMap((intent) =>
        intent.state === 'queued' && intent.child ? [{ intent, child: intent.child }] : [],
      ),
    );
    for (const { intent, child } of pending) {
      try {
        await this.once(intent, () => this.launch(intent));
      } catch (error) {
        await onBlocked(child, error);
      }
    }
  }

  private once(key: LaunchKey, run: () => Promise<ReturnType<typeof result>>) {
    const active = this.launching.get(key.actionId);
    if (active) {
      if (active.fingerprint !== key.fingerprint)
        throw new Error('That child launch already has a different brief or route.');
      return active.outcome;
    }
    const outcome = Promise.resolve()
      .then(run)
      .finally(() => {
        this.launching.delete(key.actionId);
      });
    this.launching.set(key.actionId, { fingerprint: key.fingerprint, outcome });
    return outcome;
  }

  private async launch(key: LaunchKey): Promise<ReturnType<typeof result>> {
    this.requireRunning();
    const intent = this.service.peek(({ intents }) =>
      intents.find(({ actionId }) => actionId === key.actionId),
    );
    const child = intent?.child;
    if (!child || key.fingerprint !== intent.fingerprint)
      throw new Error('That child launch already has a different brief or route.');
    if (intent.state !== 'queued') return result(child, intent.state);
    const id = child.appSessionId;
    const deliveryId = id;
    const requireCurrent = () => {
      this.requireRunning();
      this.service.peek((bot) => {
        requireChildScope(bot, child);
        requireChildDispatch(bot, child);
        const pin = bot.delegation.pins.find(({ kind }) => kind === child.kind);
        if (!matchesPin(child.settings, pin))
          throw new Error('The reserved route no longer matches the user’s delegation pins.');
      });
    };
    const isCurrent = () => {
      try {
        requireCurrent();
        return true;
      } catch {
        return false;
      }
    };
    const settle = async (state: 'delivered' | 'unknown' | 'cancelled') => {
      this.requireRunning();
      await this.service.recordEffect(key, 'queued', state);
      return result(child, state);
    };

    const exists = this.host.exists(id);
    if (exists) {
      const receipt = await this.host.reconcile(id, deliveryId);
      if (receipt !== 'not-delivered') return settle(receipt);
    }
    requireCurrent();
    const admission = await this.service.admit(child.settings.login, undefined, requireCurrent);
    requireCurrent();
    if (admission !== 'admitted')
      throw new Error(
        `Child launch awaits quota admission (${admission}); retry the same assignment after capacity returns.`,
      );
    const receipt = await this.dispatch(child, exists, requireCurrent, isCurrent);
    if (receipt?.status === 'accepted') return settle('delivered');
    if (receipt?.status === 'cancelled') return settle('cancelled');
    if (receipt?.status === 'unknown') {
      const found = await this.host.reconcile(id, deliveryId);
      if (found !== 'not-delivered') return settle(found);
    }
    return result(child, 'not-delivered');
  }

  private async dispatch(
    child: BotChildLaunch,
    exists: boolean,
    requireCurrent: () => void,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt | undefined> {
    const id = child.appSessionId;
    const release = this.host.reserve(id);
    try {
      if (!exists) {
        await checkWorkspaceGrant(child);
        await openThreadWorkspace(child.workspace, requireCurrent);
      }
      await checkChildWorkspace(child);
      requireCurrent();
      return exists
        ? await this.host.deliver(id, child.prompt, isCurrent, id)
        : await this.create(child, id, isCurrent);
    } finally {
      release();
    }
  }

  private async create(child: BotChildLaunch, deliveryId: string, isCurrent: () => boolean) {
    const { settings, workspace, appSessionId, commitmentId } = child;
    const first: { receipt?: Promise<AutomationDeliveryReceipt> } = {};
    await this.host.create(
      {
        type: 'session.create',
        clientRef: `bot-child:${appSessionId}`,
        title: child.title,
        goal: '',
        provider: settings.login.provider,
        modelId: settings.modelId,
        reasoningEffort: settings.reasoningEffort,
        cwd: workspace.cwd,
        autonomy: child.kind === 'implement' ? 'medium' : 'off',
        interactionMode: 'auto',
        sessionPurpose: 'chat',
      },
      appSessionId,
      {
        startedBy: { by: 'bot', botId: this.service.peek(({ botId }) => botId), commitmentId },
        botTools: botToolSet(childRole(child.kind)),
        firstTurn: {
          prompt: () => child.prompt,
          isCurrent,
          deliveryId,
          dispatched: (receipt) => {
            first.receipt = receipt;
          },
        },
      },
    );
    return first.receipt;
  }
}

function digest(values: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
