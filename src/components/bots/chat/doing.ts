// What the bot is at, and what it waits for: all the app needs to know of it
// while its chat is closed, so it stands apart from what lays the chat out.

import { BOT_QUIET_REPLY, type BotDecisionView, type TranscriptEvent } from '@droidex/protocol';
import type { BotClientState } from '../../../features/bot/client';
import { browserToolOf } from '../../../lib/browserTools';
import { toolMeta, type ToolCat } from '../../../lib/tools';

/** What the bot is up to this moment, shown where its next text will come. */
export type Doing = 'thinking' | 'searching' | 'working' | 'typing';

/** Waits on you now, rather than for whenever you get to it. */
export const isOpen = (decision: BotDecisionView) =>
  decision.awaitsUser && decision.state !== 'deferred';

/** Whether a live row is words for you, and not the start of the reply that says nothing. */
function isForYou(row: TranscriptEvent): boolean {
  const text = row.kind === 'text' && row.author !== 'user' ? (row.text ?? '').trim() : '';
  return text !== '' && !BOT_QUIET_REPLY.startsWith(text) && !text.startsWith(BOT_QUIET_REPLY);
}

const LOOKS_UP = new Set<ToolCat>(['read', 'search', 'web']);

/** Whether one of the live rows is a step on a page. */
export const isOnPage = ({ homeLive }: Pick<BotClientState, 'homeLive'>) =>
  homeLive.some((row) => row.kind === 'tool_call' && browserToolOf(row.toolName));

/** A step of its own that needs your yes stops it until you answer, after "Later" too. A question does not. */
export const holdsTurn = ({ subject, commitmentId }: BotDecisionView) =>
  subject.kind === 'native-permission' && !commitmentId;

/** Steps can follow each other in a blink, so what shows it at one changes only for a step that lasts. */
export const STEADY_MS = 800;

/**
 * What it is at in the turn under way. A step shows until the next one, so what
 * happens between two of them never does.
 */
export function doingOf({
  snapshot,
  homeLive,
}: Pick<BotClientState, 'snapshot' | 'homeLive'>): Doing | null {
  if (!snapshot?.home.busy) return null;
  const row = homeLive.findLast((one) => one.kind === 'tool_call' || isForYou(one));
  if (row && row.kind !== 'tool_call') return 'typing';
  if (snapshot.decisions.some(holdsTurn)) return null;
  // It thinks over what you said. After words of its own the turn may just be ending.
  if (!row) return snapshot.home.answering ? 'thinking' : null;
  const { cat } = toolMeta(row.toolName, row.toolArgs);
  return LOOKS_UP.has(cat) || browserToolOf(row.toolName) ? 'searching' : 'working';
}
