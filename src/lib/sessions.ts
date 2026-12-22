import type { ChildSessionSummary, SessionSummary } from '@droidex/protocol';
import { childSessionIsLive } from './childSessions';

// Runtime-only create/fork arrivals that no session list has vouched for yet.
// The reducer only compares or deletes ids, so repeated StrictMode reducer
// invocation is idempotent and the set never needs to be rendered or persisted.
export const localSessionsAwaitingCatalog = new Set<string>();

// Phases where the session is waiting on the user (or finished) — never "working".
const INACTIVE = ['paused', 'completed', 'failed', 'awaiting_plan_approval', 'awaiting_run_start'];
// Phases that unambiguously mean a turn is in flight, used only as a fallback
// for summaries that predate or omit the `streaming` flag.
const CLEARLY_ACTIVE = ['planning', 'initializing', 'orchestrator_turn'];

// Whether a session is actively generating. Pure counterpart of the
// useSessionLive hook so non-React code can reuse the same rule.
/** A chat of its own, not a Project's lead or worker. */
export function isNormalChat(
  sessions: Readonly<Record<string, SessionSummary | undefined>>,
  appSessionId: string,
): boolean {
  const session = Object.hasOwn(sessions, appSessionId) ? sessions[appSessionId] : undefined;
  return !!session && !session.projectTools;
}

export function sessionIsLive(session: Pick<SessionSummary, 'phase' | 'streaming'>): boolean {
  if (INACTIVE.includes(session.phase)) return false;
  if (session.streaming) return true;
  // An explicit streaming=false is authoritative: the turn settled. Nothing
  // moves phase out of an in-flight phase ('planning' for mission turns) at
  // settle time, so trusting the phase here would pin settled sessions as
  // live forever — and the composer's queue drain would never fire.
  if (session.streaming === false) return false;
  return CLEARLY_ACTIVE.includes(session.phase);
}

// Per-reading token and context telemetry rewrites a session object several
// times a second across a parallel fleet, and none of it is chrome. Subscribers
// that need the session for display compare it with this instead of identity:
// anything not listed here is display-relevant and still compares.
const SESSION_TELEMETRY_FIELDS: ReadonlySet<string> = new Set([
  'tokensIn',
  'tokensOut',
  'contextTokens',
  'contextRemainingTokens',
  'contextAccuracy',
  'contextUpdatedAt',
  'maxContextTokens',
]);

// Sessions arrive as fresh JSON graphs on every wire event, so even an
// unchanged `features` array is a new array of new objects. Identity comparison
// is meaningless past the boundary; these wire structures are shallow (arrays
// of flat objects), so compare them structurally with a depth cap. Anything
// deeper falls back to identity, which fails safe — a spurious re-render, never
// a stale one.
function sameWireArray(a: readonly unknown[], b: readonly unknown[], depth: number): boolean {
  for (let index = 0; index < a.length; index += 1) {
    if (!sameWireValue(a[index], b[index], depth - 1)) return false;
  }
  return true;
}

function sameWireObject(a: object, b: object, depth: number): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  for (const key of keysA) {
    if (!(key in recordB) || !sameWireValue(recordA[key], recordB[key], depth - 1)) return false;
  }
  return true;
}

function sameWireValue(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) return true;
  if (depth <= 0 || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return sameWireArray(a, b, depth);
  }
  return sameWireObject(a, b, depth);
}

export function sameSessionExceptTelemetry(
  previous: SessionSummary | null | undefined,
  next: SessionSummary | null | undefined,
): boolean {
  if (previous === next) return true;
  if (!previous || !next) return false;
  for (const key of Object.keys(previous)) {
    if (SESSION_TELEMETRY_FIELDS.has(key)) continue;
    const field = key as keyof SessionSummary;
    if (!sameWireValue(previous[field], next[field], 4)) return false;
  }
  for (const key of Object.keys(next)) {
    if (Object.hasOwn(previous, key) || SESSION_TELEMETRY_FIELDS.has(key)) continue;
    const field = key as keyof SessionSummary;
    if (!sameWireValue(previous[field], next[field], 4)) return false;
  }
  return true;
}

type SessionsById = Readonly<Record<string, SessionSummary | null | undefined>>;

const sessionsComparisonCache = new WeakMap<SessionsById, WeakMap<SessionsById, boolean>>();

// Usage/context telemetry rewrites session objects on streaming frames without
// changing anything a session list shows, so comparators that feed snapshot
// scheduling and sidebar rendering ignore those fields per session. Store
// snapshots are immutable; WeakMap keys keep replaced maps out of the cache.
export function sameSessionsExceptTelemetry(previous: SessionsById, next: SessionsById): boolean {
  if (Object.is(previous, next)) return true;
  const cached = sessionsComparisonCache.get(previous)?.get(next);
  if (cached !== undefined) return cached;

  const previousIds = Object.keys(previous);
  let result = previousIds.length === Object.keys(next).length;
  if (result) {
    for (const id of previousIds) {
      if (!Object.hasOwn(next, id) || !sameSessionExceptTelemetry(previous[id], next[id])) {
        result = false;
        break;
      }
    }
  }

  let comparisons = sessionsComparisonCache.get(previous);
  if (!comparisons) {
    comparisons = new WeakMap();
    sessionsComparisonCache.set(previous, comparisons);
  }
  comparisons.set(next, result);
  return result;
}

interface SessionActivity {
  sessions: Record<string, Pick<SessionSummary, 'phase' | 'streaming'>>;
  childSessions: Record<string, Record<string, Pick<ChildSessionSummary, 'status'>>>;
  childRuntime: Partial<Record<string, Record<string, { available: boolean }>>>;
}

let activeWorkCache: (SessionActivity & { result: boolean }) | undefined;

export function hasActiveSessionWork({
  sessions,
  childSessions,
  childRuntime,
}: SessionActivity): boolean {
  // Transcript-only revisions reuse these immutable maps. Retain just their
  // references, not the store snapshot and its older transcript windows.
  if (
    activeWorkCache?.sessions === sessions &&
    activeWorkCache.childSessions === childSessions &&
    activeWorkCache.childRuntime === childRuntime
  )
    return activeWorkCache.result;
  const result =
    Object.values(sessions).some(sessionIsLive) ||
    Object.entries(childSessions).some(([appSessionId, children]) =>
      Object.entries(children).some(([childSessionId, childSession]) =>
        childSessionIsLive(childSession, childRuntime[appSessionId]?.[childSessionId]),
      ),
    );
  activeWorkCache = { sessions, childSessions, childRuntime, result };
  return result;
}

// Whether a session reads as unread in the sidebar: the model finished newer
// activity than the last time the user opened the session. The active session
// is always considered read, and a session with a turn in flight shows its
// working indicator instead — unread only appears once the model responded.
export function sessionIsUnread(
  session: Pick<SessionSummary, 'appSessionId' | 'updatedAt' | 'phase' | 'streaming'>,
  activeAppSessionId: string | null,
  lastSeenAt: number | undefined,
  /** When a pull request the chat follows last had news, for lists that show that as unread too. */
  prNewsAt = 0,
): boolean {
  if (session.appSessionId === activeAppSessionId) return false;
  if (sessionIsLive(session)) return false;
  return Math.max(session.updatedAt, prNewsAt) > (lastSeenAt ?? session.updatedAt);
}

// The cwds of sessions that genuinely occupy a directory right now: the open
// draft, every selected chat (its runtime stays up while shown), any session
// with a live turn, and any session with a still-running child (children run in
// the parent session's cwd, so they pin it even when the primary session is
// idle). Historical/idle chats are excluded so cleaning up their old worktrees
// stays possible.
export function activeSessionCwds(opts: {
  sessions: SessionSummary[];
  selectedAppSessionIds: readonly string[];
  draftCwd?: string | null;
  childSessions?: Record<string, Record<string, Pick<ChildSessionSummary, 'status'>>>;
  childRuntime?: Record<string, Record<string, { available: boolean }>>;
  pinnedCwds?: Iterable<string>;
}): string[] {
  const cwds: string[] = [];
  if (opts.draftCwd) cwds.push(opts.draftCwd);
  if (opts.pinnedCwds) {
    for (const cwd of opts.pinnedCwds) if (cwd) cwds.push(cwd);
  }
  for (const m of opts.sessions) {
    if (!m.cwd) continue;
    const hasRunningChildSession = Object.entries(opts.childSessions?.[m.appSessionId] ?? {}).some(
      ([childSessionId, childSession]) =>
        childSessionIsLive(childSession, opts.childRuntime?.[m.appSessionId]?.[childSessionId]),
    );
    if (
      opts.selectedAppSessionIds.includes(m.appSessionId) ||
      sessionIsLive(m) ||
      hasRunningChildSession
    ) {
      cwds.push(m.cwd);
    }
  }
  return cwds;
}
