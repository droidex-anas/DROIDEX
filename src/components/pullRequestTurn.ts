import { useMemo, useRef } from 'react';
import { canonicalPrUrl, type TranscriptEvent } from '@droidex/protocol';
import { transcriptEventIsVisible } from '../lib/childSessions';
import { shellCommandOf } from '../lib/tools';
import { startsTurn } from './chatFeed';

/** The turn that last worked on the chat's pull request, and what it did to it. */
export interface PullRequestTurn {
  /** The prompt, or the user's model switch, that opened the turn. */
  turnId: string;
  action?: 'opened' | 'pushed';
}

const OPENS = /\bgh\s+pr\s+create\b/;
const PUSHES = /\bgit\s+(?:-C\s+\S+\s+)?push\b/;
const PR_LINKS = /https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/gi;

// Only a settled turn carries the card, so while a turn runs the chat keeps the
// turn it had rather than reading its whole transcript on every streamed token.
export function usePullRequestTurn(
  conversationKey: string | null,
  events: readonly TranscriptEvent[],
  live: boolean,
  pr: { url: string; number: number } | undefined,
): PullRequestTurn | undefined {
  const held = useRef<{ owner: string; turn: PullRequestTurn | undefined }>(undefined);
  const url = pr?.url;
  const number = pr?.number;
  const owner = conversationKey && url ? `${conversationKey} ${url}` : undefined;
  return useMemo(() => {
    if (!owner || !url || number === undefined) return undefined;
    if (live && held.current?.owner === owner) return held.current.turn;
    const turn = pullRequestTurn(events, { url, number }, live);
    held.current = { owner, turn };
    return turn;
  }, [owner, url, number, events, live]);
}

// The latest settled turn that worked on the pull request: it ran `gh pr create`
// or `git push` and the command did not fail, or its replies name the PR by its
// link or its number.
function pullRequestTurn(
  events: readonly TranscriptEvent[],
  pr: { url: string; number: number },
  live: boolean,
): PullRequestTurn | undefined {
  const url = canonicalPrUrl(pr.url);
  const number = new RegExp(`#${String(pr.number)}(?!\\d)`);
  // Read backwards, so a turn's steps come before the prompt that opened it,
  // and a call's result before the call.
  let running = live;
  let action: PullRequestTurn['action'];
  let named = false;
  const failed = new Set<string>();
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!transcriptEventIsVisible(event, null)) continue;
    if (startsTurn(event)) {
      if (!running && (action || named)) return { turnId: event.id, action };
      running = false;
      action = undefined;
      named = false;
    } else if (event.kind === 'tool_result') {
      if (event.isError && event.toolUseId) failed.add(event.toolUseId);
    } else if (event.kind === 'tool_call') {
      // A command that failed did nothing to the PR. Opening the PR is the
      // news when the same turn also pushed to it.
      if (event.toolUseId && failed.has(event.toolUseId)) continue;
      if (action !== 'opened') action = commandAction(event) ?? action;
    } else if (!named && isReply(event)) {
      const text = event.text ?? '';
      named =
        number.test(text) ||
        (text.match(PR_LINKS) ?? []).some((link) => canonicalPrUrl(link) === url);
    }
  }
  return undefined;
}

function commandAction(call: TranscriptEvent): PullRequestTurn['action'] {
  const command = shellCommandOf(call.toolArgs) ?? '';
  if (OPENS.test(command)) return 'opened';
  return PUSHES.test(command) ? 'pushed' : undefined;
}

function isReply(event: TranscriptEvent): boolean {
  return event.kind === 'text' && event.author !== 'user' && !!event.text?.trim();
}
