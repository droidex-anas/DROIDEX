// Running what you pressed. A command can be refused, or never be answered;
// either way the reason comes back as words to show.

import type { BotDecisionChoice, BotDecisionView, BotSuggestedTask } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import {
  BotClientError,
  type BotClientErrorCode,
  type BotCommandOutcome,
  type BotStaleCurrent,
} from '../../../features/bot/client';
import { toast } from '../../../lib/toast';
import { dropSettled, keepSettled } from './botUi';

type Done<T extends object> =
  | ({ ok: true } & T)
  /** With `current` when someone changed it first. */
  | { ok: false; message: string; current?: BotStaleCurrent };

const UNANSWERED: Partial<Record<BotClientErrorCode, string>> = {
  disconnected: 'DROIDEX lost its connection. Check whether that went through before you retry.',
  timeout: 'DROIDEX took too long to answer. Check whether that went through before you retry.',
  'runtime-replaced': 'DROIDEX restarted. Check whether that went through before you retry.',
  'invalid-command': 'That is too long, or empty.',
};

export function whyNot(error: unknown): string {
  if (error instanceof BotClientError) return UNANSWERED[error.code] ?? error.message;
  return error instanceof Error ? error.message : 'That did not work.';
}

export async function run<T extends object>(
  command: Promise<BotCommandOutcome<T>>,
): Promise<Done<T>> {
  try {
    return await command;
  } catch (error) {
    return { ok: false, message: whyNot(error) };
  }
}

/** Runs it and says in a toast what stopped it, if anything did. */
export async function attempt<T extends object>(
  command: Promise<BotCommandOutcome<T>>,
): Promise<({ ok: true } & T) | null> {
  const done = await run(command);
  if (done.ok) return done;
  toast.error(done.message);
  return null;
}

type Delegation = Parameters<typeof bot.updateDelegation>[0]['delegation'];

/** Delegation is saved whole, over the revision you were looking at. */
export function saveDelegation(change: Partial<Delegation>) {
  const { snapshot } = bot.getState();
  if (!snapshot) throw new Error('Bot has not loaded yet.');
  const { revision, ...current } = snapshot.delegation;
  return bot.updateDelegation({
    expectedRevision: revision,
    delegation: { ...current, ...change },
  });
}

export type HomeChanges = Parameters<typeof bot.updateHomeSettings>[0]['changes'];

/** Asks Home to run on something else. What became of it shows in `snapshot.home`. */
export function saveHome(changes: HomeChanges) {
  const { snapshot } = bot.getState();
  if (!snapshot) throw new Error('Bot has not loaded yet.');
  const { generation, settingsRevision } = snapshot.home;
  return bot.updateHomeSettings({
    expectedGeneration: generation,
    expectedRevision: settingsRevision,
    changes,
  });
}

/** Your answer to a request, and whether it went. It stays where you gave it, also once Bot has moved on. */
export async function settle(
  decision: BotDecisionView,
  choice: BotDecisionChoice,
): Promise<boolean> {
  const { id, revision } = decision;
  const later = choice.kind === 'later';
  if (!later)
    keepSettled({
      ...decision,
      state: 'settling',
      settlement: { by: 'user', choice, at: Date.now() },
    });
  const done = await attempt(bot.settleDecision({ decisionId: id, revision, choice }));
  if (!later) {
    if (done) keepSettled(done.decision);
    else dropSettled(id);
  }
  return done !== null;
}

/** Gives Bot a task it was suggested, and says whether it went. Bot reads the brief too, so the chat shows only what you asked. */
export async function handOver({ workspace, key, title }: BotSuggestedTask): Promise<boolean> {
  return (await attempt(bot.sendHomeMessage(`Do this: ${title}`, { workspace, key }))) !== null;
}
