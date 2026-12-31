import type { TranscriptEvent } from '@droidex/protocol';
import {
  isSpawnCall,
  isTeammateSaveCall,
  savedTeammate,
  spawnedChat,
  toolArgString,
} from '../../lib/tools';
import { correlateResults } from './rows';

export interface Spawn {
  call: TranscriptEvent;
  result?: TranscriptEvent | undefined;
}

export interface SpawnsProps {
  spawns: readonly Spawn[];
  /** Whether the conversation that started them is still running. */
  sessionLive: boolean;
}

export function stringArg(call: TranscriptEvent, key: string): string | undefined {
  const value = toolArgString(call.toolArgs, key)?.trim();
  return value === '' ? undefined : value;
}

/* A started chat reads as the chat itself, not as a tool call, and a message to
   a teammate as the teammate at work on it. One that was refused started
   nothing, so it stays an ordinary failed tool row. A teammate that was
   proposed or changed says so itself. */
export function splitSpawns(events: TranscriptEvent[]): {
  spawns: Spawn[];
  remaining: TranscriptEvent[];
} {
  const spawns = splitCalls(
    events,
    (event) => isSpawnCall(event, events) || isTeammateSaveCall(event),
  ).pairs.filter(({ call, result }) =>
    isTeammateSaveCall(call) ? savedTeammate(result?.text) : !result || spawnedChat(result.text),
  );
  const shown = new Set(spawns.flatMap(eventsOf));
  return { spawns, remaining: events.filter((event) => !shown.has(event)) };
}

export const eventsOf = ({ call, result }: Spawn) => (result ? [call, result] : [call]);

export function splitCalls(
  events: TranscriptEvent[],
  matches: (event: TranscriptEvent) => boolean,
): { pairs: Spawn[]; remaining: TranscriptEvent[] } {
  const calls = events.filter(matches);
  if (calls.length === 0) return { pairs: [], remaining: events };
  const { resultByCall } = correlateResults(events);
  const shown = new Set<TranscriptEvent>();
  const pairs = calls.map((call) => {
    const result = resultByCall.get(call);
    shown.add(call);
    if (result) shown.add(result);
    return { call, result };
  });
  return { pairs, remaining: events.filter((event) => !shown.has(event)) };
}
