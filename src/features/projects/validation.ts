import {
  arr,
  boundedInt,
  boundedStr,
  isBool,
  isNonNegInt,
  isPosInt,
  isRecord,
  isStr,
  isTrue,
  obj,
  oneOf,
  opt,
  isOptNonNegInt,
  tagged,
  type ThreadWait,
  type ProjectView,
} from '@droidex/protocol';
import { isDroidProfile } from '../providers/wireValidation';

const id200 = boundedStr(200);
const THREAD_STATES = [
  'working',
  'queued',
  'waiting',
  'approval',
  'rate-limited',
  'stopped',
  'failed',
  'idle',
] as const;

const isTodo = obj({
  id: id200,
  text: boundedStr(400),
  after: opt(id200),
  dueAt: isOptNonNegInt,
  due: opt(isTrue),
});

const isThreadWait = tagged<'kind', ThreadWait>('kind', {
  turn: () => true,
  start: (v) => isPosInt(v['position']),
  slot: (v) => isPosInt(v['position']),
});

const isThread = obj(
  {
    appSessionId: id200,
    title: boundedStr(120),
    droidProfile: opt(isDroidProfile),
    waiting: isBool,
    unread: opt(isTrue),
    state: oneOf(THREAD_STATES),
    resetsAt: isOptNonNegInt,
    approval: opt(obj({ requestId: id200, summary: boundedStr(600) })),
    wait: opt(isThreadWait),
    ownerAppSessionId: opt(id200),
  },
  (v) => v['state'] !== 'approval' || v['approval'] !== undefined,
);

const isProjectShape = obj({
  id: id200,
  title: boundedStr(120),
  brief: opt((v) => isStr(v) && v.length <= 2_000),
  cwd: opt(boundedStr(4_096)),
  startedAt: isOptNonNegInt,
  workedMs: isOptNonNegInt,
  workingSince: isOptNonNegInt,
  done: opt(obj({ at: isNonNegInt, outcome: boundedStr(600) })),
  paused: isBool,
  leadStopped: opt(isTrue),
  launching: isNonNegInt,
  queued: boundedInt(0, 64),
  uncertain: boundedInt(0, 64),
  error: opt(boundedStr(2_000)),
  threads: arr(isThread),
  todos: arr(isTodo, 40),
  runtimeLoad: obj({ live: isNonNegInt, limit: isPosInt }),
});

function isValidOwnerChain(
  id: string,
  parent: string | undefined,
  owners: Map<string, string | undefined>,
): boolean {
  const seen = new Set([id]);
  let owner = parent;
  while (owner !== undefined) {
    if (seen.has(owner) || !owners.has(owner)) return false;
    seen.add(owner);
    owner = owners.get(owner);
  }
  return true;
}

function validOwnership(threads: unknown[]): boolean {
  const owners = new Map<string, string | undefined>();
  for (const raw of threads) {
    if (!isRecord(raw) || !isStr(raw['appSessionId'])) return false;
    const owner = raw['ownerAppSessionId'];
    owners.set(raw['appSessionId'], isStr(owner) ? owner : undefined);
  }
  const roots = [...owners.values()].filter((o) => o === undefined).length;
  if (owners.size !== threads.length || (owners.size > 0 && roots !== 1)) return false;
  return [...owners].every(([id, parent]) => isValidOwnerChain(id, parent, owners));
}

export function isProjectView(value: unknown): value is ProjectView {
  return (
    isProjectShape(value) &&
    isRecord(value) &&
    Array.isArray(value['threads']) &&
    validOwnership(value['threads'])
  );
}

export function isProjectResult(value: Record<string, unknown>): boolean {
  if (!id200(value['requestId'])) return false;
  if (value['ok'] === false) return boundedStr(8_192)(value['error']);
  return (
    value['ok'] === true && opt(id200)(value['projectId']) && opt(id200)(value['appSessionId'])
  );
}
