import type { SessionTeammate } from '@droidex/protocol';
import type { BotClientState } from '../../features/bot/client';
import { notificationSnippet } from '../../lib/finishNotifications';
import { markdownToPlainText } from '../../lib/markdownText';
import { isOpen } from './chat/doing';

/** Something from the bot that you have not seen yet. */
export interface BotNews {
  body: string;
  /** A question of its waits for you, whether or not this is it. */
  needsYou: boolean;
  /** The teammate that said it in the bot's chat. */
  from?: Pick<SessionTeammate, 'name' | 'look'>;
}

/** What it asked, said or ran into between two states of its client. */
export function newsSince(before: BotClientState, now: BotClientState): BotNews | null {
  if (!before.homeLoaded || !before.snapshot || !now.snapshot) return null;
  const known = new Set(before.snapshot.decisions.filter(isOpen).map(({ id }) => id));
  const needsYou = now.snapshot.decisions.some(isOpen);
  const asks = now.snapshot.decisions.find((one) => isOpen(one) && !known.has(one.id));
  if (asks) {
    // Names no command or path: a banner can show on a lock screen.
    const question = asks.subject.kind === 'user-choice' ? snippet(asks.subject.question) : '';
    return { body: question || 'Needs your approval before it goes on.', needsYou };
  }
  // A card changes in place, so it is never the latest message for it.
  for (const card of now.homeMessages) {
    if (card.kind !== 'proposal' || card.step !== 'ready') continue;
    const was = before.homeMessages.find(({ id }) => id === card.id);
    if (was?.kind === 'proposal' && was.step === 'reading')
      return { body: `${card.teammate.name} is ready. Have a look before you add it.`, needsYou };
  }
  const latest = now.homeMessages.at(-1);
  if (!latest || before.homeMessages.some(({ id }) => id === latest.id)) return null;
  if (latest.kind === 'teammate')
    return { body: snippet(latest.text), needsYou, from: latest.teammate };
  if (latest.kind === 'proposal') {
    const { name, about } = latest.teammate;
    return { body: snippet(`A teammate for you: ${name}. ${about}`), needsYou };
  }
  // A notice about a setting answers what you just asked for yourself.
  const isNews = latest.kind === 'bot' || (latest.kind === 'notice' && !latest.newSetting);
  return isNews ? { body: snippet(latest.text), needsYou } : null;
}

function snippet(text: string): string {
  return notificationSnippet(markdownToPlainText(text));
}
