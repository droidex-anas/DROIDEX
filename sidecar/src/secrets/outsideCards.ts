import { randomUUID } from 'node:crypto';

import type { OutsideAgent, OutsideSecretCard, ServerEvent } from '@droidex/protocol';
import type { SecretCard } from '../SessionInteractions.js';
import type { SecretOwner } from './secretsChannel.js';
import type { SecretScope } from './secretTools.js';

// Cards of agents outside DROIDEX, and of Bot, whose own chat no window lists. A
// chat's card ends with its turn; one of these ends when the user answers, when
// the agent is disconnected, or when no call has asked about it for a while: the
// terminal closed, or the agent gave up. Each call that takes a card up again
// shows it again, so a window that reloaded draws it within one wait.

const IDLE_MS = 2 * 60_000;
const SWEEP_MS = 30_000;
const MAX_OPEN_PER_AGENT = 3;

interface OpenCard {
  agentId: string;
  key: string;
  controller: AbortController;
  running: boolean;
  touchedAt: number;
  shown?: OutsideSecretCard;
}

export class OutsideCards {
  private readonly cards = new Map<string, OpenCard>();
  private sweeper: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly emit: (event: ServerEvent) => void,
    private readonly now: () => number = Date.now,
  ) {}

  open(agent: Pick<OutsideAgent, 'id'>, key: string): SecretCard {
    const open = [...this.cards.values()].filter((card) => card.agentId === agent.id);
    if (open.length >= MAX_OPEN_PER_AGENT)
      throw new Error(
        'Too many of your requests are still open, waiting on the user or running. Wait for those first.',
      );
    const requestId = randomUUID();
    const card: OpenCard = {
      agentId: agent.id,
      key,
      controller: new AbortController(),
      running: false,
      touchedAt: this.now(),
    };
    this.cards.set(requestId, card);
    this.sweeper ??= setInterval(() => {
      this.sweep();
    }, SWEEP_MS);
    this.sweeper.unref();
    return this.handle(requestId, card);
  }

  /** The open card asking for exactly this, so a repeated call waits on it again. */
  find(agent: Pick<OutsideAgent, 'id'>, key: string): SecretCard | undefined {
    for (const [requestId, card] of this.cards) {
      if (card.agentId === agent.id && card.key === key && !card.running) {
        card.touchedAt = this.now();
        if (card.shown) this.emit({ type: 'secret.outside_opened', card: card.shown });
        return this.handle(requestId, card);
      }
    }
    return undefined;
  }

  show(shown: OutsideSecretCard): void {
    const card = this.cards.get(shown.requestId);
    if (!card) return;
    card.shown = shown;
    this.emit({ type: 'secret.outside_opened', card: shown });
  }

  /** Ends every card of a disconnected agent or a stopped Bot chat, and any run it has going. */
  revoke(agentId: string, reason = 'This agent was disconnected from DROIDEX.'): void {
    for (const [requestId, card] of [...this.cards]) {
      if (card.agentId === agentId) this.end(requestId, card, new Error(reason));
    }
  }

  /** Ends every card, when the endpoint stops listening. */
  closeAll(): void {
    for (const [requestId, card] of [...this.cards]) {
      this.end(requestId, card, new Error('DROIDEX stopped serving agents outside the app.'));
    }
  }

  sweep(): void {
    const now = this.now();
    for (const [requestId, card] of [...this.cards]) {
      if (!card.running && now - card.touchedAt > IDLE_MS)
        this.end(requestId, card, new Error('Nobody asked about this request for a while.'));
    }
  }

  /** How the secret tools serve this agent. It names the folder of each run in full. */
  scopeFor(agent: OutsideAgent, owner: SecretOwner, callSignal?: AbortSignal): SecretScope {
    // What the user approved for one Bot chat is not for the next.
    const holder = { id: 'clientId' in owner ? owner.clientId : owner.appSessionId };
    return {
      owner,
      openCard: (key) => this.open(holder, key),
      findCard: (key) => this.find(holder, key),
      runFolder: (input) => input.cwd ?? '',
      showRequest: (request) => {
        this.show({ kind: 'request', agent, ...request });
      },
      showRun: (run) => {
        this.show({ kind: 'run', agent, ...run });
      },
      showConnection: (connection) => {
        this.show({ kind: 'connection', agent, ...connection });
      },
      callSignal,
    };
  }

  private end(requestId: string, card: OpenCard, reason?: Error): void {
    if (this.cards.get(requestId) !== card) return;
    this.cards.delete(requestId);
    if (reason) card.controller.abort(reason);
    if (!card.running) this.emit({ type: 'secret.outside_closed', requestId });
    if (this.cards.size === 0) {
      clearInterval(this.sweeper);
      this.sweeper = undefined;
    }
  }

  private handle(requestId: string, card: OpenCard): SecretCard {
    return {
      requestId,
      signal: card.controller.signal,
      isCurrent: () => this.cards.get(requestId) === card,
      // The card leaves the sheet once the run starts; it stays here until
      // close, so a disconnect still stops the run.
      setRunning: () => {
        if (this.cards.get(requestId) !== card || card.running) return;
        card.running = true;
        this.emit({ type: 'secret.outside_closed', requestId });
      },
      close: () => {
        this.end(requestId, card);
      },
    };
  }
}
