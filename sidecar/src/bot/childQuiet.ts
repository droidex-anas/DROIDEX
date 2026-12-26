import type { BotService } from './BotService.js';
import { isActiveChildIntent } from './botStore.js';
import { isWaiting } from './childSupervision.js';

const MINUTE_MS = 60_000;
/** How long a child at work may show no step and no word before Home looks at it. A long build is the common harmless case. */
const QUIET_MINUTES = 15;

/**
 * Finds a child whose turn runs on with nothing coming from it, as when a
 * command hangs. It counts minutes that passed rather than reading the clock,
 * since nothing comes from anyone while the computer sleeps.
 */
export class QuietChildren {
  private readonly minutes = new Map<string, number>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly service: BotService,
    private readonly isWorking: (chat: string) => boolean,
  ) {
    this.timer = setInterval(() => {
      this.minutePassed();
    }, MINUTE_MS);
    this.timer.unref();
  }

  /** Something came from `chat`. */
  heard(chat: string): void {
    this.minutes.delete(chat);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private minutePassed(): void {
    const working = this.service.peek((bot) =>
      bot.intents.flatMap((intent) => {
        const chat = intent.child?.appSessionId;
        const isAtWork =
          chat !== undefined &&
          isActiveChildIntent(intent) &&
          !isWaiting(bot, chat) &&
          this.isWorking(chat);
        return isAtWork ? [chat] : [];
      }),
    );
    for (const chat of this.minutes.keys()) if (!working.includes(chat)) this.minutes.delete(chat);
    for (const chat of working) {
      const minutes = (this.minutes.get(chat) ?? 0) + 1;
      this.minutes.set(chat, minutes);
      // Once: the hourly look covers one that Home left alone.
      if (minutes !== QUIET_MINUTES) continue;
      this.service.childQuiet(chat, minutes).catch((error: unknown) => {
        console.error(`Bot could not record that child ${chat} is quiet`, error);
      });
    }
  }
}
