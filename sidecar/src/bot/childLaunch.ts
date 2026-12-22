import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  BotChildKind,
  BotDepth,
  BotHomeSettings,
  BotToolRole,
  ProviderKind,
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
import {
  admitRouteCandidate,
  botRoleForChildKind as childRole,
  explainAdmissionRefusal,
  labelForLogin,
  routeWork,
  type BotRouteInput,
} from './botRouter.js';
import { loginKey, UserStopError, type BotService } from './BotService.js';
import {
  isActiveChildIntent,
  type BotChildLaunch,
  type BotIntent,
  type BotRecord,
} from './botStore.js';
import { childBrief } from './botGuidance.js';
import { unreleasedUserStop } from './commitments.js';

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

export { childRole };

/** Only the Codex adapter currently contains writer tools; Claude Code and Droid contain readers. */
export function runsChildRole(provider: ProviderKind, role: Exclude<BotToolRole, 'home'>): boolean {
  return provider === 'codex' || (role === 'reader' && ['claude', 'droid'].includes(provider));
}

/** Whether the launcher can start this role on this account. It opens each harness's default account only. */
export function launchesChild(
  { provider, droidProfile }: BotHomeSettings['login'],
  role: Exclude<BotToolRole, 'home'>,
): boolean {
  return droidProfile === undefined && runsChildRole(provider, role);
}

/** Whether the launcher can start this role on this account and the delegation lets it. */
export function mayLaunch(
  { logins }: Pick<BotRecord['delegation'], 'logins'>,
  role: Exclude<BotToolRole, 'home'>,
  login: BotHomeSettings['login'],
): boolean {
  if (!launchesChild(login, role)) return false;
  return logins.some((grant) => grant.enabled && isDeepStrictEqual(grant.login, login));
}

/** Whether the user's delegation still covers this child: its open commitment, workspace, login and tools. */
export function childInScope(bot: Readonly<BotRecord>, child: BotChildLaunch): boolean {
  const commitment = bot.commitments.find((item) => item.commitmentId === child.commitmentId);
  return (
    commitment !== undefined &&
    !['verified', 'failed', 'cancelled'].includes(commitment.status) &&
    bot.delegation.workspaces.includes(child.workspaceGrant) &&
    mayLaunch(bot.delegation, childRole(child.kind), child.settings.login) &&
    child.manifest === botToolSet(childRole(child.kind))
  );
}

export function requireChildScope(bot: Readonly<BotRecord>, child: BotChildLaunch): void {
  if (!childInScope(bot, child))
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

function matchesPin(settings: BotHomeSettings, pin?: Partial<BotHomeSettings>): boolean {
  return (
    (!pin?.login || isDeepStrictEqual(pin.login, settings.login)) &&
    (!pin?.modelId || pin.modelId === settings.modelId) &&
    (!pin?.reasoningEffort || pin.reasoningEffort === settings.reasoningEffort)
  );
}

function normalizeRoute(route: ChildStartInput['route']): ChildStartInput['route'] {
  return route === 'auto'
    ? 'auto'
    : {
        login: {
          provider: route.login.provider,
          ...(route.login.droidProfile && { droidProfile: route.login.droidProfile }),
        },
        modelId: route.modelId,
        ...(route.reasoningEffort && { reasoningEffort: route.reasoningEffort }),
      };
}

function assignmentKey(commitmentId: string, workspace: string, kind: BotChildKind): string {
  return digest([commitmentId, workspace, kind]);
}

function implementationHarness(intents: readonly BotIntent[], commitmentId: string) {
  const author = intents.findLast(
    ({ child, state }) =>
      child?.commitmentId === commitmentId &&
      child.kind === 'implement' &&
      (state === 'delivered' ||
        state === 'unknown' ||
        // Stopping a child clears its delivery state, not its authorship.
        (state === 'cancelled' && child.epoch > 0)),
  );
  return author?.child?.settings.login.provider;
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

  async route(
    input: Pick<BotRouteInput, 'commitmentId' | 'kind' | 'depth' | 'prefer' | 'requested'>,
    requireCurrent: () => void,
  ) {
    this.requireRunning();
    requireCurrent();
    const { delegation } = this.service.readRecord();
    const catalog = await this.host.catalog();
    requireCurrent();
    const role = childRole(input.kind);
    const availability: Partial<Record<ProviderKind, BotRouteInput['availability'][ProviderKind]>> =
      {};
    const pinned =
      input.requested?.login ?? delegation.pins.find(({ kind }) => kind === input.kind)?.login;
    const limits = await Promise.all(
      catalog.map(async (status) => {
        const { provider } = status;
        const login = { provider };
        const ready =
          status.readiness === 'ready' &&
          (!pinned || isDeepStrictEqual(pinned, login)) &&
          mayLaunch(delegation, role, login);
        const signedIn = !ready || (await this.host.canRunHome(provider));
        availability[provider] = signedIn ? status : { ...status, readiness: 'unauthenticated' };
        requireCurrent();
        return ready && signedIn
          ? await this.service.readQuota(login, provider === 'droid' ? 'both' : undefined)
          : undefined;
      }),
    );
    this.requireRunning();
    requireCurrent();
    const current = this.service.readRecord();
    if (current.delegation.revision !== delegation.revision)
      throw new Error('Delegation changed while reading routes. Call route again.');
    const activeCounts = new Map<string, number>();
    const continuityLogins: BotHomeSettings['login'][] = [];
    for (const { child, state } of current.intents) {
      if (!child || state === 'cancelled') continue;
      const { login } = child.settings;
      if (state === 'queued' || this.host.isLive(child.appSessionId)) {
        const key = loginKey(login);
        activeCounts.set(key, (activeCounts.get(key) ?? 0) + 1);
      }
      if (child.commitmentId === input.commitmentId && state === 'delivered')
        continuityLogins.push(login);
    }
    return routeWork({
      ...input,
      availability,
      limits: limits.filter((row) => row !== undefined),
      delegation,
      paused: current.paused,
      lastAdmittedAt: current.admission.lastAdmittedAt,
      activeCounts,
      continuityLogins,
      authorHarness:
        input.kind === 'review' && input.commitmentId !== undefined
          ? implementationHarness(current.intents, input.commitmentId)
          : undefined,
      launchBlock: (login, role) => {
        const label = labelForLogin(login, true);
        if (!launchesChild(login, role))
          return {
            blockReason: 'adapter-unproven',
            reason: `${label} cannot run a Bot ${role} yet.`,
          };
        if (!mayLaunch(delegation, role, login))
          return {
            blockReason: 'login-disabled',
            reason: `${label} is not enabled in Delegation.`,
          };
      },
    });
  }

  start(input: ChildStartInput, requireHome: () => void) {
    const route = normalizeRoute(input.route);
    const assignment = assignmentKey(input.commitmentId, input.workspace, input.kind);
    const fingerprint = digest([
      input.commitmentId,
      input.workspace,
      input.kind,
      input.depth,
      input.doneWhen,
      input.brief,
      route,
    ]);
    return this.once(assignment, fingerprint, async () => {
      this.requireRunning();
      requireHome();
      const bot = this.service.readRecord();
      const existing = bot.intents.find(
        (intent) =>
          isActiveChildIntent(intent) &&
          intent.child?.commitmentId === input.commitmentId &&
          intent.child.workspaceGrant === input.workspace &&
          intent.child.kind === input.kind,
      );
      if (existing?.child) {
        if (existing.fingerprint !== fingerprint) {
          throw new Error(
            `Child ${existing.child.appSessionId} (${existing.state}) is already active for this commitment, workspace and role with a different brief, stopping condition, depth or route. Inspect it with chat_read to retry with its exact inputs, or cancel it with chat_stop before starting a replacement.`,
          );
        }
        return this.launch(existing, requireHome);
      }

      const item = bot.commitments.find(({ commitmentId }) => commitmentId === input.commitmentId);
      // A commitment waiting on the user's decision can still delegate its other work.
      if (!item || !['ready', 'running', 'needs-user'].includes(item.status))
        throw new Error('Start a child from a ready or running commitment.');
      if (!isAbsolute(input.workspace) || !bot.delegation.workspaces.includes(input.workspace))
        throw new Error(
          'Grant this repository in Bot delegation settings before starting a child.',
        );

      const requireAssignment = () => {
        this.requireRunning();
        requireHome();
        this.service.peek((record) => {
          const current = record.commitments.find(
            ({ commitmentId }) => commitmentId === item.commitmentId,
          );
          if (
            current?.goal !== item.goal ||
            current.scope !== item.scope ||
            !isDeepStrictEqual(current.criteria, item.criteria) ||
            !['ready', 'running', 'needs-user'].includes(current.status) ||
            record.delegation.revision !== bot.delegation.revision
          )
            throw new Error(
              'The assignment or delegation changed. Re-read the commitment before starting a child.',
            );
          const previous = record.intents.find(
            ({ child }) =>
              child?.stoppedByUser &&
              child.commitmentId === item.commitmentId &&
              child.workspaceGrant === input.workspace &&
              childRole(child.kind) === childRole(input.kind),
          )?.child;
          const stopped = previous && unreleasedUserStop(record, previous);
          if (stopped) throw new UserStopError(stopped);
        });
      };
      requireAssignment();
      const root = await realpath(input.workspace);
      requireAssignment();
      if ((await repositoryRoot(root)) !== root)
        throw new Error('Choose a granted Git checkout root.');
      requireAssignment();
      const base = await resolveCommit(root);
      requireAssignment();
      if (!base) throw new Error('The granted checkout has no commit to start from.');
      const appSessionId = randomUUID();
      const workspace = threadWorkspaceTarget(root, appSessionId, base);
      const child: Omit<BotChildLaunch, 'settings' | 'pool'> = {
        appSessionId,
        commitmentId: item.commitmentId,
        title: item.title,
        kind: input.kind,
        depth: input.depth,
        route,
        brief: input.brief,
        doneWhen: input.doneWhen,
        workspace,
        manifest: botToolSet(childRole(input.kind)),
        policyRevision: bot.delegation.revision,
        workspaceGrant: input.workspace,
        epoch: 0,
        prompt: childBrief(item, input, workspace),
      };
      const reserved = await this.reserveRoute(
        { actionId: `chat_start:${appSessionId}`, fingerprint },
        child,
        requireAssignment,
      );
      return this.launch(reserved, requireHome, appSessionId);
    });
  }

  private async reserveRoute(
    key: LaunchKey,
    child: Omit<BotChildLaunch, 'settings' | 'pool'>,
    requireCurrent: () => void,
  ): Promise<BotIntent> {
    const { commitmentId, kind, depth, route } = child;
    const pin = this.service.peek(({ delegation }) =>
      delegation.pins.find((pin) => pin.kind === kind),
    );
    const requested =
      route === 'auto'
        ? undefined
        : { ...route, reasoningEffort: route.reasoningEffort ?? pin?.reasoningEffort };
    if (requested && !matchesPin(requested, pin))
      throw new Error('This route conflicts with the user’s delegation pins.');
    const ranked = await this.route({ commitmentId, kind, depth, requested }, requireCurrent);
    const refused: string[] = [];
    for (const candidate of ranked.candidates) {
      const { login, modelId, reasoningEffort, pool } = candidate;
      requireCurrent();
      const reservation = await this.service.reserveChild(
        key,
        { ...child, settings: { login, modelId, reasoningEffort }, pool },
        requireCurrent,
        'admit',
      );
      if (typeof reservation !== 'string') return reservation;
      requireCurrent();
      const admission = await explainAdmissionRefusal(this.service, candidate, reservation);
      refused.push(`${candidate.label}: ${admission.reason}`);
    }
    const skipped = ranked.skipped
      .filter(({ blockReason }) => blockReason !== 'not-pinned')
      .map(({ label, reason }) => `${label}: ${reason}`);
    const reasons = [...refused, ...skipped].join(' ');
    throw new Error(`No child route is available. ${reasons || 'No eligible harness is ready.'}`);
  }

  async stop(chat: string, requireHome: () => void) {
    this.requireRunning();
    requireHome();
    const stopped = await this.service.cancelChild(chat, () => {
      this.requireRunning();
      requireHome();
    });
    await this.host.stop(chat);
    return stopped;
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
        this.requireRunning();
      } catch {
        return;
      }
      const assignment = assignmentKey(child.commitmentId, child.workspaceGrant, child.kind);
      try {
        await this.once(assignment, intent.fingerprint, () => this.launch(intent));
      } catch (error) {
        const stillQueued = this.service.peek(
          ({ intents }) =>
            intents.find(({ actionId }) => actionId === intent.actionId)?.state === 'queued',
        );
        if (!stillQueued) continue;
        try {
          await onBlocked(child, error);
        } catch (noticeError) {
          console.error(
            `Bot could not record blocked-launch notice for child ${child.appSessionId}`,
            noticeError,
          );
        }
      }
    }
  }

  private once(
    assignment: string,
    fingerprint: string,
    run: () => Promise<ReturnType<typeof result>>,
  ) {
    const active = this.launching.get(assignment);
    if (active) {
      if (active.fingerprint !== fingerprint)
        throw new Error(
          'A child launch for this commitment, workspace and role is already in flight with a different brief, stopping condition, depth or route.',
        );
      return active.outcome;
    }
    const outcome = Promise.resolve()
      .then(run)
      .finally(() => {
        if (this.launching.get(assignment)?.outcome === outcome) {
          this.launching.delete(assignment);
        }
      });
    this.launching.set(assignment, { fingerprint, outcome });
    return outcome;
  }

  private async launch(
    key: LaunchKey,
    requireHome: () => void = () => undefined,
    admittedChat?: string,
  ): Promise<ReturnType<typeof result>> {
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
        const current = bot.intents.find(({ actionId }) => actionId === key.actionId);
        if (current?.state !== 'queued' || current.child?.epoch !== child.epoch)
          throw new Error('This child launch was cancelled.');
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
    if (id !== admittedChat) {
      await this.admitReserved(child, () => {
        requireCurrent();
        requireHome();
      });
    }
    requireCurrent();
    requireHome();
    const receipt = await this.dispatch(child, exists, requireCurrent, isCurrent);
    if (receipt?.status === 'accepted') return settle('delivered');
    if (receipt?.status === 'cancelled') return settle('cancelled');
    if (receipt?.status === 'unknown') {
      const found = await this.host.reconcile(id, deliveryId);
      if (found !== 'not-delivered') return settle(found);
    }
    return result(child, 'not-delivered');
  }

  private async admitReserved(child: BotChildLaunch, requireCurrent: () => void) {
    const admission = await admitRouteCandidate({
      service: this.service,
      kind: child.kind,
      candidate: { ...child.settings, pool: child.pool },
      requireCurrent,
    });
    requireCurrent();
    if (!admission.admitted)
      throw new Error(
        `Child launch ${child.appSessionId} awaits quota admission: ${admission.reason} Retry with the exact inputs from chat_read after capacity returns, or cancel it with chat_stop.`,
      );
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
