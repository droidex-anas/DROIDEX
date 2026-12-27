import type { SecretCard } from '../SessionInteractions.js';
import type { SecretsChannel } from './secretsChannel.js';

// Below the shortest MCP tool-call limit a harness enforces (Codex, about 60 s).
const DECISION_WAIT_MS = 45_000;
export const STILL_WAITING = {
  status: 'waiting',
  message:
    'Still waiting for the user. Call this tool again with the same arguments to keep waiting.',
};

/** Where one caller's cards live: a chat, or an agent outside DROIDEX. */
export interface CardScope {
  openCard(key: string): SecretCard;
  findCard(key: string): SecretCard | undefined;
  /** Ends this call's wait without ending the card, when the caller hangs up. */
  callSignal?: AbortSignal;
}

/** Keeps a card in the sidecar and its entry in main together, whoever ends it. */
export function secretCards(channel: SecretsChannel) {
  // A cancel that fails means the desktop app is gone, and its entries with it.
  const cancel = (card: SecretCard): void => {
    void channel.request({ kind: 'cancel', requestId: card.requestId }).catch(() => undefined);
  };

  return {
    /** Opens a card, registers it in main with `register`, and checks the turn is still on. */
    async open<Opened>(
      scope: CardScope,
      key: string,
      register: (requestId: string) => Promise<Opened>,
    ): Promise<{ card: SecretCard; opened: Opened }> {
      const card = scope.openCard(key);
      card.signal.addEventListener(
        'abort',
        () => {
          cancel(card);
        },
        { once: true },
      );
      let opened;
      try {
        opened = await register(card.requestId);
      } catch (error) {
        // An open that failed here, a timeout above all, may still finish in main.
        card.close();
        cancel(card);
        throw error;
      }
      if (!card.isCurrent()) throw new Error('The turn was stopped before this finished.');
      return { card, opened };
    },

    /** The user's decision, or 'timeout' when this call should answer that it still waits. */
    decision(scope: CardScope, card: SecretCard) {
      const signal = scope.callSignal
        ? AbortSignal.any([card.signal, scope.callSignal])
        : card.signal;
      return channel.waitForDecision(card.requestId, DECISION_WAIT_MS, signal);
    },
  };
}

// What an agent wrote goes on a card as plain text: no control or format
// characters that could break the line or reorder what the user reads.
export function plainText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
}
