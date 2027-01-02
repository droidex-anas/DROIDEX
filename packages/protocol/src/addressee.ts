import type { BotHomeMessage } from './bot.js';
import { TEAMMATE_TAG } from './teammates.js';

// What a reply quotes stands before the leading tags.
const QUOTE = /^(?:> .+\n\n)?/;
const FIRST = new RegExp(`^${TEAMMATE_TAG}`, 'u');
const NEXT = new RegExp(
  `^(?:[ \\t]*,[ \\t]*(?:and[ \\t]+|&[ \\t]*)?|[ \\t]*&[ \\t]*|[ \\t]+(?:and[ \\t]+)?)${TEAMMATE_TAG}`,
  'iu',
);

/** The saved teammates a message in Bot's chat goes to instead of to Bot: its leading @name group, each once. */
export function addressees<T extends { name: string }>(
  message: string,
  teammates: readonly T[],
): T[] {
  const picked: T[] = [];
  let rest = message.slice(QUOTE.exec(message)?.[0].length ?? 0);
  for (let match = FIRST.exec(rest); match; match = NEXT.exec(rest)) {
    const name = match[1].toLowerCase();
    const teammate = teammates.find((one) => one.name.toLowerCase() === name);
    if (!teammate) break;
    if (!picked.includes(teammate)) picked.push(teammate);
    rest = rest.slice(match[0].length);
  }
  return picked;
}

/** What the user wrote Bot. What they wrote teammates in the same chat tells Bot nothing and allows it nothing. */
export const isToBot = (
  message: BotHomeMessage,
): message is Extract<BotHomeMessage, { kind: 'user' }> =>
  message.kind === 'user' && message.to === undefined;
