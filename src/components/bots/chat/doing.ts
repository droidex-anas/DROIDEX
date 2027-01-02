// What the bot is at, and what it waits for: all the app needs to know of it
// while its chat is closed, so it stands apart from what lays the chat out.

import { BOT_QUIET_REPLY, type BotDecisionView, type TranscriptEvent } from '@droidex/protocol';
import type { BotClientState } from '../../../features/bot/client';
import { agentScreenOf } from '../../../lib/agentScreen';
import { browserToolOf } from '../../../lib/browserTools';
import { isTeammateSaveCall, toolMeta, type ToolCat } from '../../../lib/tools';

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

/** The live rows of its steps in apps on your Mac, each call with its result. */
export function appSteps(rows: readonly TranscriptEvent[]): TranscriptEvent[] {
  const calls = new Set<string | undefined>();
  return rows.filter((row) => {
    if (row.kind === 'tool_result') return calls.has(row.toolUseId);
    if (row.kind !== 'tool_call' || agentScreenOf(row) !== 'computer') return false;
    calls.add(row.toolUseId);
    return true;
  });
}

/** An open step of its own that needs your yes stops it. A question does not, nor a step it went on without. */
const holdsTurn = ({ subject, commitmentId, state }: BotDecisionView) =>
  subject.kind === 'native-permission' && !commitmentId && state === 'open';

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
  // The offer it sets up shows that itself.
  if (!snapshot.home.answering && isTeammateSaveCall(row)) return null;
  return kindOfStep(row);
}

function kindOfStep({ toolName, toolArgs }: TranscriptEvent): Doing {
  const { cat } = toolMeta(toolName, toolArgs);
  return LOOKS_UP.has(cat) || browserToolOf(toolName) ? 'searching' : 'working';
}

/** What a chat is at in its turn under way, by its rows. */
export function stepOf(rows: readonly TranscriptEvent[]): Doing {
  const row = rows.findLast(
    ({ kind, author }) => author === 'user' || kind === 'tool_call' || kind === 'text',
  );
  if (!row || row.author === 'user') return 'thinking';
  return row.kind === 'text' ? 'typing' : kindOfStep(row);
}
