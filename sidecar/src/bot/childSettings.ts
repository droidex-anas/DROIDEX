import type { Autonomy, BotHomeSettings, ReasoningEffort } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import { isAutonomyHigher } from '../providers/sessionAutonomy.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import { isActiveChildIntent, type BotChildLaunch, type BotRecord } from './botStore.js';
import type { BotChildLauncher } from './childLaunch.js';
import { requireChildDispatch, requireChildScope } from './childScope.js';

// chat_update_settings. The chat itself says what it runs on; Bot keeps a copy
// of that and, until the chat has taken a change, what it asked for. A child
// that is open and idle takes a change at once. No harness moves a running
// turn, and a closed Droid chat takes a change only by opening outside its Bot
// folder, so any other child takes it before its next message.

export type ChildSettingsHost = Pick<
  BotHomeHost,
  'isLive' | 'summary' | 'updateSettings' | 'setAutonomy'
>;

export interface ChildSettingsInput {
  chat: string;
  expectedRevision: number;
  model?: string;
  effort?: ReasoningEffort;
  autonomy?: Autonomy;
}

interface ChildSettingsContext {
  service: BotService;
  host: ChildSettingsHost;
  children: BotChildLauncher;
  requireCurrent: () => void;
}

type Target = Pick<BotChildLaunch, 'settings' | 'autonomy'>;
type Field = (typeof FIELDS)[number];

const FIELDS = ['model', 'effort', 'autonomy'] as const;
const READ: Record<Field, (target: Target) => string | undefined> = {
  model: ({ settings }) => settings.modelId,
  effort: ({ settings }) => settings.reasoningEffort,
  autonomy: ({ autonomy }) => autonomy,
};
const STALE =
  'Its settings changed since that revision. Check them here and send the new revision.';
const WAITS =
  'It applies before the next message to this child, unless the user changes its settings or Delegation first.';

function sameModel(left: BotHomeSettings, right: BotHomeSettings): boolean {
  return left.modelId === right.modelId && left.reasoningEffort === right.reasoningEffort;
}

function sameTarget(left: Target, right: Target): boolean {
  return sameModel(left.settings, right.settings) && left.autonomy === right.autonomy;
}

/** A child whose brief was handed over. Until then its launch owns the settings it opens on. */
function startedChild(bot: Pick<BotRecord, 'intents'>, chat: string): BotChildLaunch | undefined {
  const intent = bot.intents.find(({ child }) => child?.appSessionId === chat);
  return intent && isActiveChildIntent(intent) && intent.state !== 'queued'
    ? intent.child
    : undefined;
}

/** What Home reads of a child's settings, with the revision a change has to name. */
export function childSettingsView(child: BotChildLaunch) {
  const { settings, autonomy, settingsRevision, pending } = child;
  return { settings, autonomy, settingsRevision, ...(pending && { pendingSettings: pending }) };
}

/** What the chat says it runs on. */
function reported(
  child: BotChildLaunch,
  host: Pick<ChildSettingsHost, 'summary'>,
): Target | undefined {
  const summary = host.summary(child.appSessionId);
  if (!summary?.modelId) return undefined;
  const { modelId, reasoningEffort, autonomy } = summary;
  return { settings: { login: child.settings.login, modelId, reasoningEffort }, autonomy };
}

/**
 * Brings Bot's copy in line with the chat: after a change, after a restart, and
 * when its harness chose another model, which then stands over what Bot asked
 * for. Autonomy only lowers, so a chat that a crash brought back higher is
 * asked to lower again before its next message.
 */
export async function followChildSettings(
  service: BotService,
  host: Pick<ChildSettingsHost, 'summary'>,
  chat: string,
): Promise<void> {
  const child = service.peek((bot) => startedChild(bot, chat));
  const seen = child && reported(child, host);
  if (!seen || sameTarget(child, seen)) return;
  await service.updateChildSettings(chat, (saved) => {
    // Read again, since the chat may have moved while this waited for the store.
    const now = reported(saved, host);
    if (!now) return;
    const isAsked = saved.pending && sameModel(saved.pending.settings, now.settings);
    if (!isAsked && !sameModel(saved.settings, now.settings)) {
      saved.settingsRevision += 1;
      if (saved.pending) saved.pending.settings = now.settings;
    }
    if (isAutonomyHigher(now.autonomy, saved.autonomy))
      saved.pending ??= { settings: now.settings, autonomy: saved.autonomy };
    saved.settings = now.settings;
    saved.autonomy = now.autonomy;
    if (saved.pending && sameTarget(saved, saved.pending)) delete saved.pending;
  });
}

/**
 * Moves an open, idle child to what Bot asked for. Resolves to why the chat did
 * not take it, which an open one is then not asked again.
 */
export async function applyPendingSettings(
  service: BotService,
  host: ChildSettingsHost,
  chat: string,
  isCurrent: () => boolean,
): Promise<string | undefined> {
  await followChildSettings(service, host, chat);
  const child = service.peek((bot) => startedChild(bot, chat));
  if (!child?.pending || !isCurrent()) return undefined;
  const { settings, autonomy } = child.pending;
  const { settingsRevision } = child;
  // The user's new rules, or a newer request, can take the model back while the chat takes the rest.
  const stillAsked = () =>
    isCurrent() &&
    service.peek((bot) => startedChild(bot, chat))?.settingsRevision === settingsRevision;
  let refusal: string | undefined;
  try {
    const { modelId, reasoningEffort = null } = settings;
    const isTaken =
      (autonomy === child.autonomy || (await host.setAutonomy(chat, autonomy))) &&
      (sameModel(settings, child.settings) ||
        !stillAsked() ||
        (await host.updateSettings(chat, { modelId, reasoningEffort })));
    if (!isTaken) refusal = 'The chat closed or refused the change.';
  } catch (error) {
    refusal = errMsg(error);
  }
  await followChildSettings(service, host, chat);
  // One that closed instead takes the change when it opens for its next message.
  if (refusal && host.isLive(chat))
    await service.updateChildSettings(chat, (saved) => {
      if (saved.settingsRevision === settingsRevision) delete saved.pending;
    });
  return refusal;
}

/** Each field Home asked for as it stands: refused, on the chat, or waiting for its next message. */
function outcome(
  child: BotChildLaunch,
  target: Target,
  field: Field,
  refusal: string | undefined,
): { state: 'applied' | 'pending' | 'rejected'; reason?: string } {
  const wanted = READ[field](target);
  if (refusal) return { state: 'rejected', reason: refusal };
  if (READ[field](child) === wanted) return { state: 'applied' };
  if (child.pending && READ[field](child.pending) === wanted)
    return { state: 'pending', reason: WAITS };
  return { state: 'rejected', reason: 'The settings of this chat changed meanwhile.' };
}

/** Changes a child Home owns, on the harness and login it runs on. */
export async function updateChildSettings(
  { service, host, children, requireCurrent }: ChildSettingsContext,
  { chat, expectedRevision, model, effort, autonomy }: ChildSettingsInput,
) {
  const current = () => {
    requireCurrent();
    return service.peek((bot) => {
      const child = startedChild(bot, chat);
      if (!child) throw new Error('Choose an unstopped child from chat_list that has its brief.');
      requireChildScope(bot, child);
      requireChildDispatch(bot, child);
      return child;
    });
  };
  const isCurrent = () => {
    try {
      current();
      return true;
    } catch {
      return false;
    }
  };
  const policy = () => service.peek(({ delegation }) => delegation.revision);
  const refusals: Partial<Record<Field, string>> = {};

  current();
  await followChildSettings(service, host, chat);
  const child = current();
  const from = child.pending ?? child;
  const target: Target = { settings: from.settings, autonomy: from.autonomy };
  const report = () => {
    const saved = current();
    const asked = { model, effort, autonomy };
    return {
      chat,
      ...childSettingsView(saved),
      fields: Object.fromEntries(
        FIELDS.filter((field) => asked[field] !== undefined).map((field) => [
          field,
          outcome(saved, target, field, refusals[field]),
        ]),
      ),
    };
  };
  if (child.settingsRevision !== expectedRevision) {
    for (const field of FIELDS) refusals[field] = STALE;
    return report();
  }

  const checked = policy();
  if (model !== undefined || effort !== undefined) {
    const { login, modelId: runs, reasoningEffort: runsAt } = child.settings;
    const modelId = model ?? from.settings.modelId;
    const reasoningEffort = effort ?? (modelId === runs ? runsAt : undefined);
    const wanted = { login, modelId, reasoningEffort };
    // Staying on what the chat runs on needs no route.
    const choice = sameModel(wanted, child.settings)
      ? child.settings
      : await children.checkSettings(child, wanted, current);
    if (typeof choice === 'string') refusals.model = refusals.effort = choice;
    else target.settings = choice;
  }
  if (autonomy !== undefined) {
    if (isAutonomyHigher(autonomy, from.autonomy))
      refusals.autonomy = `Autonomy only lowers, and this child is at ${from.autonomy}.`;
    else target.autonomy = autonomy;
  }
  if (!sameTarget(target, from)) {
    await service.updateChildSettings(
      chat,
      (saved) => {
        if (current().settingsRevision !== expectedRevision || policy() !== checked)
          throw new Error(
            'The child or Delegation changed meanwhile. Read the child and ask again.',
          );
        saved.settingsRevision += 1;
        if (sameTarget(target, saved)) delete saved.pending;
        else saved.pending = target;
      },
      requireCurrent,
    );
  }
  if (host.isLive(chat) && !host.summary(chat)?.streaming) {
    const refusal = await applyPendingSettings(service, host, chat, isCurrent);
    if (refusal && host.isLive(chat)) {
      const taken = current();
      for (const field of FIELDS)
        if (READ[field](target) !== READ[field](taken)) refusals[field] ??= refusal;
    }
  }
  return report();
}
