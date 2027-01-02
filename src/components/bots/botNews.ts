import type { SessionTeammate } from '@droidex/protocol';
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
  /** The teammate that said it in the bot's chat. */
  from?: Pick<SessionTeammate, 'name' | 'look'>;
}

/** What waits for you to look at it: its open questions, and the teammates it has ready. */
export function waitsForYou({ snapshot, homeMessages }: BotClientState): string[] {
  const open = snapshot?.decisions.filter(isOpen) ?? [];
  return [...open, ...readyCards(homeMessages)].map(({ id }) => id);
}

const readyCards = (messages: BotClientState['homeMessages']) =>
  messages.flatMap((card) => (card.kind === 'proposal' && card.step === 'ready' ? [card] : []));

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
  const isNew = latest !== undefined && before.message !== latest.id;
  // A card changes in place, so getting ready does not make it the latest message.
  const ready = readyCards(now.homeMessages).find(
    (card) => !before.decisions.includes(card.id) && !(isNew && card === latest),
  );
  if (ready)
    return { body: `${ready.teammate.name} is ready. Have a look before you add it.`, needsYou };
  if (!isNew) return null;
  if (latest.kind === 'teammate')
    return { body: snippet(latest.text), needsYou, from: latest.teammate };
  if (latest.kind === 'proposal') {
    const { name, about } = latest.teammate;
    const what =
      latest.step === 'added' ? `${name} is on your team` : `A teammate for you: ${name}`;
    return { body: snippet(`${what}. ${about}`), needsYou };
  }
  // A notice about a setting answers what you just asked for yourself.
  const isNews = latest.kind === 'bot' || (latest.kind === 'notice' && !latest.newSetting);
  return isNews ? { body: snippet(latest.text), needsYou } : null;
}

function snippet(text: string): string {
  return notificationSnippet(markdownToPlainText(text));
}
