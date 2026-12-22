import { useMemo, useRef } from 'react';
import { autoFixPrompt, canonicalPrUrl, type TranscriptEvent } from '@droidex/protocol';
import { transcriptEventIsVisible } from '../lib/childSessions';
import { droidexTool, shellCommandOf, toolArgRecord, toolArgString } from '../lib/tools';
import { startsTurn } from './chatFeed';

/** The turn that last worked on one of the chat's pull requests, and what it did to it. */
export interface PullRequestTurn {
  url: string;
  /** The prompt, or the user's model switch, that opened the turn. */
  turnId: string;
  action?: 'opened' | 'pushed';
}

/** A pull request's card in the feed. */
export interface TurnPullRequestItem extends Pick<PullRequestTurn, 'url' | 'action'> {
  type: 'pullRequest';
  key: string;
  tailEventId: string;
  appSessionId: string;
}

const OPENS = /\bgh\s+pr\s+create\b/;
const PUSHES = /\bgit\s+(?:-C\s+\S+\s+)?push\b/;
const PR_LINKS = /https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/gi;

// Only a settled turn carries cards, so while a turn runs the chat keeps the
// turns it had rather than reading its whole transcript on every streamed token.
export function usePullRequestTurns(
  conversationKey: string | null,
  events: readonly TranscriptEvent[],
  live: boolean,
  /** The chat's pull requests, with spaces between. */
  urls: string,
  /** The chat's own pull request, which its pushes go to. */
  own: string | undefined,
): readonly PullRequestTurn[] {
  const held = useRef<{ owner: string; turns: readonly PullRequestTurn[] }>({
    owner: '',
    turns: [],
  });
  const owner = `${conversationKey ?? ''} ${own ?? ''} ${urls}`;
  return useMemo(() => {
    if (live && held.current.owner === owner) return held.current.turns;
    const turns = urls ? pullRequestTurns(events, urls.split(' '), own, live) : [];
    // The feed is rebuilt only for turns that differ.
    if (JSON.stringify(turns) !== JSON.stringify(held.current.turns))
      held.current = { owner, turns };
    else held.current.owner = owner;
    return held.current.turns;
  }, [owner, urls, own, events, live]);
}

/**
 * For each pull request, the latest settled turn that worked on it: it opened
 * or pushed to it and the command did not fail, Auto-fix started it for the PR,
 * it changed the PR's watch, or its replies name the PR by its link or its
 * number. A push is to the chat's own PR, unless Auto-fix started the turn for
 * another.
 */
export function pullRequestTurns(
  events: readonly TranscriptEvent[],
  urls: readonly string[],
  own: string | undefined,
  live: boolean,
): PullRequestTurn[] {
  const found = new Map<string, PullRequestTurn>();
  // Read backwards, so a turn's steps come before the prompt that opened it,
  // and a call's result before the call.
  let running = live;
  let turn = newTurn();
  for (let index = events.length - 1; index >= 0 && found.size < urls.length; index -= 1) {
    const event = events[index];
    if (!transcriptEventIsVisible(event, null)) continue;
    if (startsTurn(event)) {
      if (!running) {
        const fixed = autoFixPrompt.exec(event.text ?? '')?.[1];
        if (fixed) turn.named.push(fixed);
        const worked = fixed ?? own;
        for (const url of urls) {
          if (found.has(url)) continue;
          const action = actionOn(url, turn, !!worked && same(url, worked));
          if (action || names(turn.named, url)) found.set(url, { url, turnId: event.id, action });
        }
      }
      running = false;
      turn = newTurn();
    } else if (event.kind === 'tool_result') {
      if (event.toolUseId) turn.results.set(event.toolUseId, event);
    } else if (event.kind === 'tool_call') {
      const result = event.toolUseId ? turn.results.get(event.toolUseId) : undefined;
      // A command that failed did nothing to the PR.
      if (result?.isError) continue;
      const command = shellCommandOf(event.toolArgs) ?? '';
      if (OPENS.test(command)) turn.opened.push(result?.text ?? '');
      if (PUSHES.test(command)) turn.pushed = true;
      if (droidexTool(event.toolName)?.tool === 'pr_watch_set') {
        const { pr } = toolArgRecord(event.toolArgs);
        if (typeof pr === 'number') turn.named.push(`#${String(pr)}`);
        // Without a PR it takes the branch's, which is the chat's own.
        else turn.named.push(toolArgString(event.toolArgs, 'pr') ?? own ?? '');
      }
    } else if (event.kind === 'text' && event.author !== 'user' && event.text) {
      turn.named.push(event.text);
    }
  }
  return urls.flatMap((url) => found.get(url) ?? []);
}

function newTurn() {
  return {
    results: new Map<string, TranscriptEvent>(),
    /** What each `gh pr create` printed: the link to its PR, unless it was cut off. */
    opened: new Array<string>(),
    pushed: false,
    /** Its replies, and whatever else names the PRs it was about. */
    named: new Array<string>(),
  };
}

// Opening the PR is the news when the same turn also pushed to it.
function actionOn(
  url: string,
  { opened, pushed }: ReturnType<typeof newTurn>,
  worked: boolean,
): PullRequestTurn['action'] {
  if (
    opened.some(
      (printed) =>
        links(printed).some((link) => same(link, url)) || (worked && links(printed).length === 0),
    )
  )
    return 'opened';
  return worked && pushed ? 'pushed' : undefined;
}

function names(texts: readonly string[], url: string): boolean {
  const number = new RegExp(`#${/\d+$/.exec(url)?.[0] ?? ''}(?!\\d)`);
  return texts.some((text) => number.test(text) || links(text).some((link) => same(link, url)));
}

function links(text: string): string[] {
  return text.match(PR_LINKS) ?? [];
}

function same(a: string, b: string): boolean {
  return canonicalPrUrl(a) === canonicalPrUrl(b);
}
