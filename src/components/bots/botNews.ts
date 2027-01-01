import type { BotClientState } from '../../features/bot/client';
import type { BotNewsCursor } from '../../lib/desktopContract';
import { notificationSnippet } from '../../lib/finishNotifications';
import { markdownToPlainText } from '../../lib/markdownText';
import { isOpen } from './chat/doing';

/** Something from the bot that you have not seen yet. */
export interface BotNews {
  body: string;
  /** A question of its waits for you, whether or not this is it. */
  needsYou: boolean;
}

/** What it asked, said or ran into between two states of its client. */
export function newsSince(before: BotNewsCursor, now: BotClientState): BotNews | null {
  if (!now.snapshot) return null;
  const needsYou = now.snapshot.decisions.some(isOpen);
  const asks = now.snapshot.decisions.find(
    (one) => isOpen(one) && !before.decisions.includes(one.id),
  );
  if (asks) {
    // Names no command or path: a banner can show on a lock screen.
    const question = asks.subject.kind === 'user-choice' ? snippet(asks.subject.question) : '';
    return { body: question || 'Needs your approval before it goes on.', needsYou };
  }
  const latest = now.homeMessages.at(-1);
  if (!latest || before.message === latest.id) return null;
  // A notice about a setting answers what you just asked for yourself.
  const isNews = latest.kind === 'bot' || (latest.kind === 'notice' && !latest.newSetting);
  return isNews ? { body: snippet(latest.text), needsYou } : null;
}

function snippet(text: string): string {
  return notificationSnippet(markdownToPlainText(text));
}
