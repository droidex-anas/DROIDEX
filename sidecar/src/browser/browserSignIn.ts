import type { SessionInteractions } from '../SessionInteractions.js';
import { secretCards, STILL_WAITING, type CardScope } from '../secrets/secretCards.js';
import type { SecretsChannel } from '../secrets/secretsChannel.js';
import { said } from './browserActionTools.js';
import type { BrowserSessionManager } from './BrowserSessionManager.js';

export interface SignInHost {
  channel: SecretsChannel;
  interactions: Pick<SessionInteractions, 'openSecretCard' | 'showSecretCard' | 'findSecretCard'>;
}

const CARD = 'sign-in';
const FILLED =
  'Filled the sign-in fields this page shows. Submit with browser_click or browser_press; if the site asks for the password next, call this again there.';

/**
 * Signs a chat's browser in to the site it shows. Main fills the form only when
 * the user has said yes for that site, so this asks them on a card first; what
 * they type or save there goes to main and never comes through here. Without a
 * `host` nobody watches the chat, and only a login set to "always" is used.
 */
export function browserSignIn(
  manager: Pick<BrowserSessionManager, 'fillCredentials' | 'reload'>,
  host: SignInHost | undefined,
) {
  if (!host) return (appSessionId: string) => signInUnasked(manager, appSessionId);
  const { channel, interactions } = host;
  const cards = secretCards(channel);

  return async (appSessionId: string): Promise<string> => {
    const scope: CardScope = {
      openCard: (key) => interactions.openSecretCard(appSessionId, key),
      findCard: (key) => interactions.findSecretCard(appSessionId, key),
    };
    let card = scope.findCard(CARD);
    if (!card) {
      const outcome = await manager.fillCredentials(appSessionId);
      const { signIn, state } = outcome;
      if (!signIn) return said({ done: FILLED, outcome });
      ({ card } = await cards.open(scope, CARD, (requestId) =>
        channel.request({
          kind: 'open-sign-in',
          requestId,
          browserSessionId: state.browserSessionId,
          origin: signIn.origin,
        }),
      ));
      interactions.showSecretCard(appSessionId, card.requestId, {
        type: 'secret.sign_in_requested',
        signIn: { appSessionId, requestId: card.requestId, ...signIn },
      });
    }

    const decision = await cards.decision(scope, card);
    if (decision === 'timeout') return STILL_WAITING.message;
    if (!card.isCurrent()) throw new Error('The turn was stopped before this finished.');
    card.close();
    if (decision.kind === 'approved') {
      const outcome = await manager.fillCredentials(appSessionId);
      if (outcome.signIn)
        throw new Error(
          `The page moved to ${outcome.signIn.origin} while the user answered. Call this again to ask about that site.`,
        );
      return said({ done: FILLED, outcome });
    }
    if (decision.kind !== 'signed-in')
      return 'The user chose not to sign in here. Go on without it, or ask them how to continue.';
    if (!decision.reload)
      return 'The user signed in on the page themselves. Read the page to go on.';
    return said({
      done: 'The user brought their sign-in from another browser, and the page was reloaded with it. If it still asks to sign in, call this again.',
      outcome: await manager.reload(appSessionId),
    });
  };
}

async function signInUnasked(
  manager: Pick<BrowserSessionManager, 'fillCredentials'>,
  appSessionId: string,
): Promise<string> {
  const outcome = await manager.fillCredentials(appSessionId);
  if (!outcome.signIn) return said({ done: FILLED, outcome });
  return `No login for ${outcome.signIn.origin} can be filled in here without the user. If you can ask them, ask them to sign in on the page in DROIDEX's browser, or to set its saved login to "Always" in Settings › Passwords & keys. Otherwise go on without signing in, and say in your result that the site needs it.`;
}
