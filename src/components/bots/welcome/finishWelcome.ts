import type { BotDelegation, BotLook } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import type { BotClientState, BotCommandOutcome } from '../../../features/bot/client';
import { allow, isOn, loginKey, type HomeSettings } from '../accounts';
import { accentOf, appearanceOf, nameOf } from '../botView';
import { attempt, run, saveDelegation, saveHome, type HomeChanges } from '../chat/act';

export interface WelcomeChoices {
  name: string;
  look: BotLook;
  delegation: Pick<BotDelegation, 'logins' | 'quotaShare'>;
  /** Null when nothing can do its thinking yet. */
  home: HomeSettings | null;
  /** Says hello for you, so the first thing it does is introduce itself. */
  hello: boolean;
}

const PATIENCE_MS = 60_000;

/** Waits until Bot's state says so, as it does soon after each change. */
function until(isSo: (state: BotClientState) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (finish: () => void) => {
      clearTimeout(timer);
      stop();
      finish();
    };
    const check = () => {
      if (isSo(bot.getState())) settle(resolve);
    };
    const timer = setTimeout(() => {
      settle(() => {
        reject(new Error('That is taking a while. Give it a moment and try again.'));
      });
    }, PATIENCE_MS);
    const stop = bot.subscribe(check);
    check();
  });
}

/** Does it and waits for the change to be in, so the next one builds on it. */
async function change<T extends { seq: number }>(command: Promise<BotCommandOutcome<T>>) {
  const done = await run(command);
  if (!done.ok) throw new Error(done.message);
  await until(({ snapshot }) => snapshot !== null && snapshot.seq >= done.seq);
}

function homeChanges({ login, modelId, reasoningEffort }: HomeSettings): HomeChanges | null {
  const current = bot.getState().snapshot?.home.settings;
  // Another account starts on its own model, and another model on its own effort,
  // so what you picked goes along even when it is what the last one had.
  const moves = !current || loginKey(current.login) !== loginKey(login);
  const switches = moves || modelId !== current.modelId;
  const changes = {
    ...(moves && { login }),
    ...(modelId && switches && { modelId }),
    ...(reasoningEffort &&
      (switches || reasoningEffort !== current.reasoningEffort) && { reasoningEffort }),
  };
  return Object.keys(changes).length > 0 ? changes : null;
}

async function moveHome(settings: HomeSettings): Promise<void> {
  const changes = homeChanges(settings);
  if (!changes) return;
  const receipt = await run(saveHome(changes));
  if (!receipt.ok) throw new Error(receipt.message);
  const { requestId } = receipt;
  const fields = ({ snapshot }: BotClientState) =>
    snapshot?.home.request?.requestId === requestId
      ? Object.values(snapshot.home.request.fields)
      : Object.values(receipt.fields);
  await until((state) => fields(state).every(({ state: field }) => field !== 'pending'));
  const refused = fields(bot.getState()).find((field) => field.state === 'rejected');
  if (refused) throw new Error(refused.reason);
}

/**
 * Makes your choices real, one after another. Saving its look comes last: that
 * is what tells every window you have met.
 */
export async function finishWelcome(choices: WelcomeChoices): Promise<void> {
  const { snapshot, homeMessages } = bot.getState();
  if (!snapshot) throw new Error('Bot has not loaded yet.');
  const { logins, quotaShare } = choices.delegation;
  // It cannot give up the account it runs on until it has moved to another.
  const from = snapshot.home.settings?.login;
  const leaving = from !== undefined && !isOn(logins, from);
  await change(
    saveDelegation({ logins: leaving ? allow(logins, [from], true) : logins, quotaShare }),
  );
  if (choices.home) {
    await moveHome(choices.home);
    if (leaving) await change(saveDelegation({ logins }));
  }
  await change(
    bot.updateProfile({
      expectedRevision: snapshot.profile.revision,
      changes: {
        appearance: appearanceOf(choices.look, accentOf(snapshot)),
        ...(choices.name !== nameOf(snapshot) && { name: choices.name }),
      },
    }),
  );
  if (!choices.hello || homeMessages.some(({ kind }) => kind === 'user')) return;
  // You have met by now, so a hello that does not go out must not hold you here.
  await attempt(bot.sendHomeMessage(`Hi ${choices.name}!`));
}
