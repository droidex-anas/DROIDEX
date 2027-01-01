import { chatStarter, teammateOf, type SessionSummary } from '@droidex/protocol';
import type { AppState } from '../../hooks/useStore';

interface SessionIndex {
  byTeammate: Map<string, readonly SessionSummary[]>;
  byStarter: Map<string, readonly SessionSummary[]>;
}

const NONE: readonly SessionSummary[] = [];
const cache = new WeakMap<AppState['sessions'], SessionIndex>();

function push(map: Map<string, SessionSummary[]>, key: string, chat: SessionSummary): void {
  const list = map.get(key);
  if (list) list.push(chat);
  else map.set(key, [chat]);
}

function indexOf(sessions: AppState['sessions']): SessionIndex {
  const existing = cache.get(sessions);
  if (existing) return existing;
  const byTeammate = new Map<string, SessionSummary[]>();
  const byStarter = new Map<string, SessionSummary[]>();
  for (const chat of Object.values(sessions)) {
    const teammate = teammateOf(chat);
    if (teammate) push(byTeammate, teammate, chat);
    const starter = chatStarter(chat);
    if (starter) push(byStarter, starter, chat);
  }
  const built: SessionIndex = { byTeammate, byStarter };
  cache.set(sessions, built);
  return built;
}

export function chatsByTeammate(
  sessions: AppState['sessions'],
  teammateId: string,
): readonly SessionSummary[] {
  return indexOf(sessions).byTeammate.get(teammateId) ?? NONE;
}

export function helpersOf(
  sessions: AppState['sessions'],
  appSessionId: string,
): readonly SessionSummary[] {
  return indexOf(sessions).byStarter.get(appSessionId) ?? NONE;
}
