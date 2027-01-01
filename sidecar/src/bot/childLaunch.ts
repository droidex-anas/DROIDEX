import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  canonicalPrUrl,
  DROID_PROFILES,
  type Autonomy,
  type BotChildKind,
  type BotDepth,
  type BotHomeSettings,
  type BotLogin,
  type DroidProfile,
  type ProviderKind,
  type ProviderReadiness,
} from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { errMsg } from '../errors.js';
import { canonicalPath } from '../filesystemPaths.js';
import {
  hasThreadWorkspace,
  openThreadWorkspace,
  threadWorkspaceTarget,
} from '../projects/threadWorkspace.js';
import { repositoryHome } from '../repositoryHome.js';
import type { BotHomeHost } from './BotRuntime.js';
import { botToolSet } from './botMcpServer.js';
import {
  admitRouteCandidate,
  atWork,
  checkCandidatePolicy,
  explainAdmissionRefusal,
  refusalText,
  routeWork,
  type BotLoginAvailability,
  type BotRouteInput,
} from './botRouter.js';
import { loginKey, UserStopError, writerOnFilesOf, type BotService } from './BotService.js';
import { autonomyRefusal, childRole, isLoginEnabled, sameLogin } from './botRoles.js';
import {
  activeChild,
  hasWorked,
  isActiveChildIntent,
  takesChildren,
  watchedPr,
  type BotChildLaunch,
  type BotIntent,
  type BotPrWatch,
  type BotRecord,
  helpersOf,
} from './botStore.js';
import { childBrief } from './botGuidance.js';
import { branchBase, branchOf, continuedBranch, namesPr, prBase, pushBranch } from './childBase.js';
import { folderKind, FolderGrantError, isNamedByUser, isScratchFolder } from './childFolder.js';
import { requireChildDispatch, requireChildScope } from './childScope.js';
import { unreleasedUserStop } from './commitments.js';
import { TAKEN, issueTaken, linkedIssues } from './linkedIssues.js';
import type { BotWatches } from './watches.js';

export interface ChildStartInput {
  commitmentId: string;
  /** The agent it helps, when that one starts it. */
  owner?: string;
  /** What this child does, when that is not the whole of the commitment. */
  title?: string;
  brief: string;
  doneWhen: string;
  /** The folder it works in, or whose repository it gets a worktree of. */
  workspace: string;
  /** A branch or pull request to start from, instead of what the checkout is on. */
  from?: string;
  /** Whether a writer adds to `from` rather than starting a branch of its own. */
  continue?: boolean;
  kind: BotChildKind;
  depth: BotDepth;
  route: 'auto' | BotHomeSettings;
  /** Why a writer starts on an issue that someone else already fixes. */
  alongside?: string;
  /** How far a writer goes by itself. A reader only reads, so it has none to choose. */
  autonomy?: Autonomy;
}

type LaunchKey = Pick<BotIntent, 'actionId' | 'fingerprint'>;
type Workplace = Pick<BotChildLaunch, 'workspace' | 'base' | 'continues'>;
type Started = ReturnType<typeof result> & { note?: string };

export async function checkChildWorkspace(child: BotChildLaunch): Promise<void> {
  await checkWorkspaceGrant(child);
  const { workspace } = child;
  if ('branch' in workspace && !(await hasThreadWorkspace(workspace))) {
    throw new Error(
      `Restore the reserved worktree on ${workspace.branch} before opening the child.`,
    );
  }
}

async function checkWorkspaceGrant({ workspaceGrant, workspace }: BotChildLaunch): Promise<void> {
  if ((await realpath(workspaceGrant).catch(() => undefined)) !== workspace.root)
    throw new Error(`${workspaceGrant} is not where it was. Restore it before opening the child.`);
}

/** Outside Git a child works in the folder itself, and there is nothing else to start from. */
function workInPlace({ workspace: root, from, ...input }: ChildStartInput): Workplace {
  if (from !== undefined || input.continue)
    throw new Error(`${root} is not in Git, so leave out from and continue.`);
  return { workspace: { root, cwd: root }, base: { name: 'the folder as it is' } };
}

function result(child: BotChildLaunch, delivery: BotIntent['state']) {
  const {
    appSessionId: chat,
    settings: { login, modelId, reasoningEffort },
    kind,
  } = child;
  return {
    chat,
    harness: login.provider,
    login,
    model: modelId,
    effort: reasoningEffort,
    role: childRole(kind),
    branch: pushBranch(child),
    startsAt: child.base.name,
    delivery,
  };
}

/** The pull request the work is on, for a child whose findings or fixes have to name it. */
function pullRequestOf(
  { intents, watches }: Readonly<BotRecord>,
  { from, workspace: { root } }: Pick<BotChildLaunch, 'from'> & { workspace: { root: string } },
): string | undefined {
  if (from === undefined) return undefined;
  if (namesPr(from)) return canonicalPrUrl(from);
  const isHere = (chat: string) =>
    intents.some(({ child }) => child?.appSessionId === chat && child.workspace.root === root);
  const open = watches.filter(
    (item): item is BotPrWatch =>
      item.kind === 'pr' &&
      item.branch === from &&
      item.endedReason !== 'merged' &&
      item.endedReason !== 'closed' &&
      isHere(item.chat),
  );
  const active = open.filter(({ state }) => state === 'active');
  const [pr, ...others] = new Set((active.length > 0 ? active : open).map((watch) => watch.pr));
  return others.length === 0 ? pr : undefined;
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

/** Names a piece of work, so that asking for it again finds the child that has it. */
function workKey({ autonomy, route, ...input }: ChildStartInput): string {
  return digest([
    input.commitmentId,
    ...(input.owner === undefined ? [] : [input.owner]),
    input.workspace,
    input.from,
    input.continue === true,
    input.kind,
    input.depth,
    input.doneWhen,
    input.brief,
    normalizeRoute(route),
    // A helper has the level of the agent it helps, which can change before a start is tried again.
    ...(input.owner === undefined ? [autonomy ?? defaultAutonomy(input.kind)] : []),
  ]);
}

/** Whether a commitment still asks for the same work, under the same delegation. */
function isSameAssignment(
  before: Readonly<BotRecord>,
  now: Readonly<BotRecord>,
  commitmentId: string,
): boolean {
  const [was, is] = [before, now].map(({ commitments }) =>
    commitments.find((item) => item.commitmentId === commitmentId),
  );
  return (
    is !== undefined &&
    is.goal === was?.goal &&
    is.scope === was.scope &&
    isDeepStrictEqual(is.criteria, was.criteria) &&
    takesChildren(is.status) &&
    now.policyRevision === before.policyRevision
  );
}

function defaultAutonomy(kind: BotChildKind): Autonomy {
  return kind === 'implement' ? 'high' : 'off';
}

function authorOf(intents: readonly BotIntent[], commitmentId: string) {
  return intents.findLast(
    (intent) =>
      intent.child?.commitmentId === commitmentId &&
      intent.child.kind === 'implement' &&
      intent.child.owner === undefined &&
      hasWorked(intent),
  )?.child;
}

/** How many models Home is listed at once. OpenCode alone can offer hundreds. */
const LISTED_MODELS = 50;

export class BotChildLauncher {
  /** The starts under way, by the work they are for. */
  private readonly launching = new Map<string, Promise<Started>>();

  constructor(
    private readonly service: BotService,
    private readonly host: BotHomeHost,
    private readonly requireRunning: () => void,
    private readonly pullRequests: Pick<
      BotWatches,
      'readPr' | 'followPr' | 'isProtected' | 'fixOf'
    >,
  ) {}

  async route(
    input: Pick<BotRouteInput, 'commitmentId' | 'kind' | 'depth' | 'prefer' | 'requested'>,
    requireCurrent: () => void,
  ) {
    this.requireRunning();
    requireCurrent();
    const { delegation, policyRevision } = this.service.readRecord();
    const catalog = await this.host.catalog();
    requireCurrent();
    const availability: Partial<Record<ProviderKind, BotRouteInput['availability'][ProviderKind]>> =
      {};
    const pinned =
      input.requested?.login ?? delegation.pins.find(({ kind }) => kind === input.kind)?.login;
    const permitted = (login: BotLogin) =>
      (!pinned || isDeepStrictEqual(pinned, login)) && isLoginEnabled(login, delegation);
    const limits = await Promise.all(
      catalog.map(async (status) => {
        const { provider } = status;
        const ready = status.readiness === 'ready' && permitted({ provider });
        const [refusal, profileCatalogs] = await Promise.all([
          ready ? this.host.homeRefusal(provider) : undefined,
          provider === 'droid' ? this.readAltLogins(status.readiness, permitted) : undefined,
        ]);
        availability[provider] = {
          ...status,
          ...(refusal && { readiness: 'error', message: refusal }),
          profileCatalogs,
        };
        requireCurrent();
        const logins: BotLogin[] = DROID_PROFILES.filter(
          (droidProfile) => profileCatalogs?.[droidProfile]?.readiness === 'ready',
        ).map((droidProfile) => ({ provider, droidProfile }));
        if (ready && !refusal) logins.push({ provider });
        return Promise.all(
          logins.map((login) =>
            this.service.readQuota(login, provider === 'droid' ? 'both' : undefined),
          ),
        );
      }),
    );
    this.requireRunning();
    requireCurrent();
    const current = this.service.readRecord();
    if (current.policyRevision !== policyRevision)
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
      limits: limits.flat().filter((row) => row !== undefined),
      delegation,
      paused: current.paused,
      admittedAt: current.admission.admittedAt,
      activeCounts,
      continuityLogins,
      authorHarness:
        input.kind === 'review' && input.commitmentId !== undefined
          ? authorOf(current.intents, input.commitmentId)?.settings.login.provider
          : undefined,
    });
  }

  /** Home tool: what `login` offers a child, by the ids and efforts chat_start takes. */
  async models(login: BotLogin, search = '') {
    if (!this.service.peek(({ delegation }) => isLoginEnabled(login, delegation)))
      throw new Error('The user keeps Bot off this account.');
    const offered = login.droidProfile
      ? await this.host.readAltLogin(login.droidProfile)
      : (await this.host.catalog()).find(({ provider }) => provider === login.provider);
    if (offered?.readiness !== 'ready')
      throw new Error(offered?.message ?? 'This account is not ready to use.');
    const sought = search.trim().toLowerCase();
    const found = offered.models
      .filter(({ id, displayName }) => `${id} ${displayName}`.toLowerCase().includes(sought))
      .map(({ id, displayName, supportedReasoningEfforts, defaultReasoningEffort, costTier }) => ({
        ...{ id, name: displayName, efforts: supportedReasoningEfforts },
        ...{ defaultEffort: defaultReasoningEffort, cost: costTier },
        ...(id === offered.defaultModelId && { isDefault: true }),
      }));
    const more = found.length - LISTED_MODELS;
    return { models: found.slice(0, LISTED_MODELS), ...(more > 0 && { more }) };
  }

  /** The model and effort as routing would start this child on them now, or why it would not. */
  async checkSettings(
    { commitmentId, kind, depth }: BotChildLaunch,
    requested: BotHomeSettings,
    requireCurrent: () => void,
  ): Promise<BotHomeSettings | string> {
    const { login } = requested;
    const { candidates, skipped } = await this.route(
      { commitmentId, kind, depth, requested },
      requireCurrent,
    );
    const candidate = candidates.at(0);
    if (!candidate) {
      const refused = skipped.find((entry) => sameLogin(entry.login, login));
      return refused?.reason ?? 'Its login is unavailable.';
    }
    const { modelId, reasoningEffort } = candidate;
    const refusal = this.service.peek((bot) => checkCandidatePolicy(kind, candidate, bot));
    return refusal?.reason ?? { login, modelId, reasoningEffort };
  }

  /** The Alt logins this work may use. Main's sign-in says nothing about theirs. */
  private async readAltLogins(
    droid: ProviderReadiness,
    permitted: (login: BotLogin) => boolean,
  ): Promise<Partial<Record<DroidProfile, BotLoginAvailability>>> {
    const runs = droid === 'ready' || droid === 'unauthenticated';
    const read = async (droidProfile: DroidProfile): Promise<BotLoginAvailability> => {
      if (!runs) return { readiness: droid, models: [] };
      const message = await this.host.homeRefusal('droid');
      return message
        ? { readiness: 'error', models: [], message }
        : this.host.readAltLogin(droidProfile);
    };
    const logins = await Promise.all(
      DROID_PROFILES.filter((droidProfile) => permitted({ provider: 'droid', droidProfile })).map(
        async (droidProfile) => [droidProfile, await read(droidProfile)] as const,
      ),
    );
    return Object.fromEntries(logins);
  }

  start(request: ChildStartInput, requireHome: () => void): Promise<Started> {
    if (!isAbsolute(request.workspace)) throw new Error('Name the folder by its full path.');
    // Granted, kept and compared by the one path the disk gives it.
    const input = { ...request, workspace: canonicalPath(request.workspace) };
    const route = normalizeRoute(input.route);
    const { autonomy = defaultAutonomy(input.kind) } = input;
    const fingerprint = workKey(input);
    return this.once(fingerprint, async () => {
      this.requireRunning();
      requireHome();
      const bot = this.service.readRecord();
      const existing = bot.intents.find(
        (intent) => isActiveChildIntent(intent) && intent.fingerprint === fingerprint,
      );
      if (existing) return this.launch(existing, requireHome);

      const item = bot.commitments.find(({ commitmentId }) => commitmentId === input.commitmentId);
      if (!item || !takesChildren(item.status))
        throw new Error('Start a child from a ready or running commitment.');
      const mayRepeat =
        input.kind !== 'implement' || input.owner !== undefined || input.alongside !== undefined;
      const requireAssignment = () => {
        this.requireRunning();
        requireHome();
        this.service.peek((record) => {
          if (!isSameAssignment(bot, record, item.commitmentId))
            throw new Error(
              'The assignment or delegation changed. Re-read the commitment before starting a child.',
            );
          const stopped = unreleasedUserStop(record, {
            ...input,
            title: input.title ?? item.title,
            workspaceGrant: input.workspace,
          });
          if (stopped) throw new UserStopError(stopped);
          const taken = mayRepeat ? undefined : issueTaken(record, item);
          if (taken) throw new Error(taken);
        });
      };
      requireAssignment();
      const folder = await this.enterFolder(input.workspace, requireAssignment);
      requireAssignment();
      // Otherwise a job could be refused over the pull request it opened itself.
      const note =
        mayRepeat || input.continue || authorOf(bot.intents, item.commitmentId)
          ? undefined
          : await this.requireUnfixed(linkedIssues(item));
      requireAssignment();
      const appSessionId = randomUUID();
      const { title = item.title } = input;
      const owner = input.owner === undefined ? undefined : activeChild(bot, input.owner);
      const { workspace, base, continues } =
        folder === 'plain'
          ? workInPlace(input)
          : await this.planWorktree(input, appSessionId, title, requireAssignment);
      requireAssignment();
      const { from } = input;
      const child: Omit<BotChildLaunch, 'settings' | 'pool'> = {
        appSessionId,
        commitmentId: item.commitmentId,
        ...(owner && { owner: owner.appSessionId }),
        title,
        kind: input.kind,
        depth: input.depth,
        route,
        brief: input.brief,
        doneWhen: input.doneWhen,
        ...(from !== undefined && { from }),
        ...(continues !== undefined && { continues }),
        base,
        autonomy,
        settingsRevision: 0,
        workspace,
        manifest: botToolSet(childRole(input.kind)),
        policyRevision: bot.policyRevision,
        workspaceGrant: input.workspace,
        epoch: 0,
        prompt: childBrief(
          item,
          { ...input, base, workspace, continues },
          (owner && from === branchOf(owner) ? watchedPr(bot, owner.appSessionId) : undefined) ??
            pullRequestOf(bot, { from, workspace }),
        ),
      };
      const before = this.service.peek((record) => {
        const writer = writerOnFilesOf(record, child)?.appSessionId;
        return writer === undefined
          ? []
          : [writer, ...helpersOf(record, writer).map((helper) => helper.child.appSessionId)];
      });
      const reserved = await this.reserveRoute(
        { actionId: `chat_start:${appSessionId}`, fingerprint },
        child,
        requireAssignment,
      );
      // It took the files over from one that is done with them.
      const ended = before.filter((chat) => !this.service.peek((bot) => activeChild(bot, chat)));
      await Promise.all(ended.map((chat) => this.host.stop(chat)));
      const started = await this.launch(reserved, requireHome, appSessionId);
      return { ...started, ...(note && { note }) };
    });
  }

  /** Throws when a pull request already closes one of these issues. Says which ones it could not check. */
  private async requireUnfixed(issues: readonly string[]): Promise<string | undefined> {
    const reads = await Promise.allSettled(issues.map((issue) => this.pullRequests.fixOf(issue)));
    const unread = issues.filter((issue, index) => {
      const read = reads[index];
      if (read.status === 'fulfilled' && read.value)
        throw new Error(`${read.value} already closes ${issue}. ${TAKEN}`);
      return read.status === 'rejected';
    });
    return unread.length === 0
      ? undefined
      : `Could not check whether a pull request already closes ${unread.join(' or ')}.`;
  }

  /** What the folder is, once Bot may work there. Throws when that is still the user's to say. */
  async enterFolder(folder: string, requireCurrent: () => void) {
    const isScratch = isScratchFolder(folder);
    // Home may name a new one, since none of the user's files are there.
    if (isScratch) await mkdir(folder, { recursive: true });
    const kind = await folderKind(folder);
    const bot = this.service.peek((record) => record);
    const { delegation, removedWorkspaces } = bot;
    if (delegation.workspaces.includes(folder)) return kind;
    // A worktree is a way back into a repository the user took from Bot.
    const isRemoved = [folder, canonicalPath(repositoryHome(folder))].some((path) =>
      removedWorkspaces.includes(path),
    );
    const mayEnter =
      !isRemoved &&
      (isScratch ||
        delegation.anyFolder === true ||
        isNamedByUser(bot, folder) ||
        (await this.host.knownFolders()).some((path) => canonicalPath(path) === folder));
    if (!mayEnter) throw new FolderGrantError(folder);
    await this.service.allowFolder(folder, requireCurrent);
    return kind;
  }

  /** The child's own worktree of the checkout, at the branch or pull request it starts from. */
  private async planWorktree(
    input: ChildStartInput,
    appSessionId: string,
    title: string,
    requireCurrent: () => void,
  ): Promise<Workplace> {
    const { workspace: root, from } = input;
    const { commit, branch, ...base } =
      from !== undefined && namesPr(from)
        ? await prBase(
            root,
            async () => (await this.pullRequests.readPr(from, requireCurrent, root)).snapshot,
          )
        : await branchBase(
            root,
            from,
            this.service.readRecord().intents.flatMap(({ child }) => child ?? []),
          );
    const continues = input.continue ? await continuedBranch(root, input, branch) : undefined;
    if (continues !== undefined && (await this.pullRequests.isProtected(root, continues)))
      throw new Error(
        `${continues} is protected, so it takes changes only through a pull request. Start from it without continue.`,
      );
    const left = continues === undefined ? undefined : await this.worktreeOf(root, continues);
    return {
      workspace: left ?? threadWorkspaceTarget(root, appSessionId, title, commit),
      base,
      continues,
    };
  }

  /** Where the last writer on `branch` worked, so that the next one goes on with what it did not commit. */
  private async worktreeOf(root: string, branch: string) {
    const last = this.service.peek(({ intents }) =>
      intents.findLast(
        ({ child }) =>
          child?.kind === 'implement' &&
          child.workspace.root === root &&
          pushBranch(child) === branch,
      ),
    );
    if (!last?.child || !('branch' in last.child.workspace)) return undefined;
    const { appSessionId: chat, workspace } = last.child;
    const isThere = await hasThreadWorkspace(workspace).catch((error: unknown) => {
      throw new Error(
        `${chat} left ${workspace.cwd} in a state nobody can go on in: ${errMsg(error)} What it did not commit is still there. Put that right, or leave continue out to start from ${branch} alone.`,
        { cause: error },
      );
    });
    if (!isThere) return undefined;
    // One that Bot stopped may still be closing. One in use is refused or stopped when this child is reserved.
    if (!isActiveChildIntent(last) && this.host.isLive(chat)) await this.host.stop(chat);
    return workspace;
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
    // The router checks the model, since it knows it by its shown name too.
    if (requested && !matchesPin(requested, { ...pin, modelId: undefined }))
      throw new Error('This route conflicts with the user’s delegation pins.');
    const ranked = await this.route({ commitmentId, kind, depth, requested }, requireCurrent);
    const refused: string[] = [];
    for (const candidate of ranked.candidates) {
      const { login, modelId, reasoningEffort, pool } = candidate;
      const refusal = autonomyRefusal(kind, login.provider, child.autonomy);
      if (refusal) {
        refused.push(`${candidate.label}: ${refusal}`);
        continue;
      }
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
      refused.push(`${candidate.label}: ${refusalText(admission)}`);
    }
    const skipped = ranked.skipped
      .filter(({ blockReason }) => blockReason !== 'not-pinned')
      .map((login) => `${login.label}: ${refusalText(login)}`);
    const reasons = [...refused, ...skipped].join(' ');
    throw new Error(`No child route is available. ${reasons || 'No eligible harness is ready.'}`);
  }

  /** Ends a child and its helpers, for Home or for the agent it helps. */
  async stop(chat: string, requireCurrent: () => void, by?: 'owner') {
    this.requireRunning();
    requireCurrent();
    const requireBoth = () => {
      this.requireRunning();
      requireCurrent();
    };
    const { delivery, chats } = await this.service.cancelChild(chat, requireBoth, by);
    // One already stopped may still be closing.
    await Promise.all([...new Set([chat, ...chats])].map((ended) => this.host.stop(ended)));
    return { chat, delivery, stopped: delivery === 'cancelled' };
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
      try {
        await this.once(intent.fingerprint, () => this.launch(intent));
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

  private once(fingerprint: string, run: () => Promise<Started>): Promise<Started> {
    const active = this.launching.get(fingerprint);
    if (active) return active;
    const outcome = Promise.resolve()
      .then(run)
      .finally(() => this.launching.delete(fingerprint));
    this.launching.set(fingerprint, outcome);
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
    const at = Date.now();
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
      if (state === 'delivered' && child.continues !== undefined) {
        const pr = this.service.peek((bot) => pullRequestOf(bot, child));
        if (pr !== undefined) await this.pullRequests.followPr(child, pr);
        this.requireRunning();
      }
      const { commitmentId } = child;
      const text = atWork(child);
      const event = { commitmentId, chat: id, at, kind: 'status', text, preview: text } as const;
      await this.service.recordEffect(key, 'queued', state, undefined, event);
      return result(child, state);
    };

    const { provider } = child.settings.login;
    if (this.host.exists(id)) {
      const receipt = await this.host.reconcile(id, deliveryId, provider);
      if (receipt !== 'not-delivered') {
        const settled = await settle(receipt);
        // The turn that had the brief went with the run that started it.
        if (receipt === 'delivered' && !this.host.isWorking(id))
          await this.service.childStopped(id, key.actionId, 'restart');
        return settled;
      }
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
    const receipt = await this.dispatch(child, requireCurrent, isCurrent);
    if (receipt?.status === 'accepted') return settle('delivered');
    if (receipt?.status === 'cancelled') return settle('cancelled');
    if (receipt?.status === 'unknown') {
      const found = await this.host.reconcile(id, deliveryId, provider);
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
        `Child launch ${child.appSessionId} awaits quota admission: ${refusalText(admission)} Retry with the exact inputs from chat_read after capacity returns, or cancel it with chat_stop.`,
      );
  }

  private async dispatch(
    child: BotChildLaunch,
    requireCurrent: () => void,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt | undefined> {
    const id = child.appSessionId;
    // One cut short before its brief was sent can have a row and nothing to resume, so it is opened again.
    const resumable = this.host.isResumable(id);
    const release = this.host.reserve(id);
    try {
      if (!resumable) {
        await checkWorkspaceGrant(child);
        if ('branch' in child.workspace) await openThreadWorkspace(child.workspace, requireCurrent);
      }
      await checkChildWorkspace(child);
      requireCurrent();
      return resumable
        ? await this.host.deliver(id, child.prompt, isCurrent, id)
        : await this.create(child, id, isCurrent);
    } finally {
      release();
    }
  }

  private async create(child: BotChildLaunch, deliveryId: string, isCurrent: () => boolean) {
    const { settings, workspace, appSessionId, commitmentId } = child;
    // Set lower since it was reserved, it starts there.
    const { autonomy } =
      this.service.peek((bot) => activeChild(bot, appSessionId))?.pending ?? child;
    const first: { receipt?: Promise<AutomationDeliveryReceipt> } = {};
    const failed = (reason: string, cause?: unknown) =>
      new Error(
        `Child ${appSessionId} did not open: ${reason} It stays reserved and does no work. Retry with the exact inputs from chat_read, or give it up with chat_stop.`,
        { cause },
      );
    const opening = this.host.create(
      {
        type: 'session.create',
        clientRef: `bot-child:${appSessionId}`,
        title: child.title,
        goal: '',
        provider: settings.login.provider,
        ...(settings.login.droidProfile && { droidProfile: settings.login.droidProfile }),
        modelId: settings.modelId,
        reasoningEffort: settings.reasoningEffort,
        cwd: workspace.cwd,
        autonomy,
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
    const opened = await opening.catch((error: unknown) => {
      throw failed(errMsg(error), error);
    });
    if (!opened) throw failed('DROIDEX already runs as many chats as it takes at once.');
    return first.receipt;
  }
}

function digest(values: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
