import type { BotService } from './BotService.js';
import { activeChild } from './botStore.js';
import { awaitedDelivery } from './childDeliveries.js';

/** How long a child that owes a report may be at rest: the user may go on with it in its own chat. */
const REST_MS = 2 * 60_000;

/**
 * Looks at each child a while after its chat went quiet. Home hears at once of a
 * turn that ends by itself. This finds what no such end tells of: a Stop in the
 * child's own chat, a turn cut short, or a runtime that died.
 */
export class RestingChildren {
  private readonly looks = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly service: BotService,
    private readonly isWorking: (chat: string) => boolean,
  ) {}

  /** `chat` runs no turn now. */
  atRest(chat: string): void {
    if (this.looks.has(chat) || this.owedDelivery(chat) === undefined) return;
    const look = setTimeout(() => {
      this.looks.delete(chat);
      const delivery = this.owedDelivery(chat);
      if (delivery === undefined || this.isWorking(chat)) return;
      this.service.childStopped(chat, delivery, 'at-rest').catch((error: unknown) => {
        console.error(`Bot could not record that child ${chat} is at rest`, error);
      });
    }, REST_MS);
    look.unref();
    this.looks.set(chat, look);
  }

  stop(): void {
    for (const look of this.looks.values()) clearTimeout(look);
    this.looks.clear();
  }

  /** What Bot last handed `chat`, while no report answers it. */
  private owedDelivery(chat: string): string | undefined {
    return this.service.peek((bot) =>
      activeChild(bot, chat) ? awaitedDelivery(bot.intents, chat)?.actionId : undefined,
    );
  }
}
