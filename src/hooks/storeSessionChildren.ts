import type { ChildSessionSummary } from '@droidex/protocol';
import {
  aggregateTranscriptMutationBatch,
  observeTranscriptMutationChanges,
  type TranscriptMutation,
} from '../lib/transcriptMutation';
import { isWorkingAgent } from '../lib/childSessions';
import { withoutKey } from '../lib/records';
import {
  isChildSelected,
  releaseInactiveChildTranscript,
  type ChildSessionStore,
} from './storeChildSession';
import { lookupChild, lookupRecord } from './storeLookup';

interface ChildUpdate {
  child: ChildSessionSummary;
  runtimeAvailable: boolean;
  runtimeGeneration: number;
}

interface ChildBatchContext<S extends ChildSessionStore> {
  original: S;
  mutations: Map<string, TranscriptMutation[]>;
  workingParents: Set<string>;
}

// Copies are owned by this synchronous run and never escape before it returns.
function writableParent<T>(
  original: Record<string, Record<string, T>>,
  current: Record<string, Record<string, T>>,
  parentId: string,
): Record<string, Record<string, T>> {
  const next = current === original ? { ...current } : current;
  if (next[parentId] === original[parentId]) next[parentId] = { ...next[parentId] };
  return next;
}

function clearChildContextIfNeeded<S extends ChildSessionStore>(
  original: S,
  next: S,
  parentId: string,
  childId: string,
): void {
  if (lookupChild(next.contextStats.child, parentId, childId) === undefined) return;
  if (next.contextStats === original.contextStats) next.contextStats = { ...next.contextStats };
  next.contextStats.child = writableParent(
    original.contextStats.child,
    next.contextStats.child,
    parentId,
  );
  next.contextStats.child[parentId] = withoutKey(next.contextStats.child[parentId], childId);
}

function reconcileChildRuntimeUpdate<S extends ChildSessionStore>(
  original: S,
  next: S,
  update: ChildUpdate,
  previousRuntime: { available: boolean; runtimeGeneration: number } | undefined,
): void {
  const { child, runtimeAvailable, runtimeGeneration } = update;
  const { parentAppSessionId: parentId, childSessionId: childId } = child;
  const clearContext =
    !runtimeAvailable ||
    (previousRuntime !== undefined && runtimeGeneration > previousRuntime.runtimeGeneration);
  if (clearContext) clearChildContextIfNeeded(original, next, parentId, childId);
  if (
    previousRuntime?.runtimeGeneration !== runtimeGeneration ||
    previousRuntime.available !== runtimeAvailable
  ) {
    syncChildRuntimeAndAccess(original, next, update);
  }
}

function syncChildRuntimeAndAccess<S extends ChildSessionStore>(
  original: S,
  next: S,
  update: ChildUpdate,
): void {
  const { child, runtimeAvailable, runtimeGeneration } = update;
  const { parentAppSessionId: parentId, childSessionId: childId } = child;
  next.childRuntime = writableParent(original.childRuntime, next.childRuntime, parentId);
  next.childRuntime[parentId][childId] = { available: runtimeAvailable, runtimeGeneration };
  const access = lookupChild(next.childAccess, parentId, childId);
  // Queued is waiting for a slot, not a finished open.
  if (
    !runtimeAvailable &&
    !child.queued &&
    (access?.state === 'opening' || access?.state === 'ready')
  ) {
    next.childAccess = writableParent(original.childAccess, next.childAccess, parentId);
    next.childAccess[parentId][childId] = { state: 'closed', requestId: null };
  } else if (runtimeAvailable && access?.state === 'ready') {
    next.childAccess = writableParent(original.childAccess, next.childAccess, parentId);
    next.childAccess[parentId][childId] = { ...access, runtimeGeneration };
  }
}

function isSettledWhileInactive(
  state: ChildSessionStore,
  update: ChildUpdate,
  previousStatus: ChildSessionSummary['status'] | undefined,
  previousAvailable: boolean,
): boolean {
  const { child, runtimeAvailable } = update;
  if (previousStatus !== 'running' || !previousAvailable) return false;
  if (child.status === 'running' && runtimeAvailable) return false;
  return (
    state.activeAppSessionId !== child.parentAppSessionId ||
    !isChildSelected(state, child.parentAppSessionId, child.childSessionId)
  );
}

function applySingleChildUpdate<S extends ChildSessionStore>(
  ctx: ChildBatchContext<S>,
  current: S,
  update: ChildUpdate,
): S {
  const { child, runtimeGeneration } = update;
  const { parentAppSessionId: parentId, childSessionId: childId } = child;
  const previousChild = lookupChild(current.childSessions, parentId, childId);
  const previousRuntime = lookupChild(current.childRuntime, parentId, childId);
  if (previousRuntime && runtimeGeneration < previousRuntime.runtimeGeneration) return current;

  const settledWhileInactive = isSettledWhileInactive(
    current,
    update,
    previousChild?.status,
    previousRuntime?.available === true,
  );

  let next = current === ctx.original ? { ...current } : current;
  next.childSessions = writableParent(ctx.original.childSessions, next.childSessions, parentId);
  next.childSessions[parentId][childId] = child;

  reconcileChildRuntimeUpdate(ctx.original, next, update, previousRuntime);

  if (settledWhileInactive) {
    const released = releaseInactiveChildTranscript(next, parentId, childId);
    observeTranscriptMutationChanges(
      ctx.mutations,
      next.transcriptMutations,
      released.transcriptMutations,
    );
    next = released;
  }

  if (!previousChild || isWorkingAgent(previousChild, false) !== isWorkingAgent(child, false)) {
    ctx.workingParents.add(parentId);
  }
  return next;
}

function reconcileWorkingParents<S extends ChildSessionStore>(
  original: S,
  next: S,
  workingParents: ReadonlySet<string>,
): void {
  for (const parentId of workingParents) {
    const children = lookupRecord(next.childSessions, parentId);
    const working =
      children !== undefined &&
      Object.values(children).some((child) => isWorkingAgent(child, false));
    if (working === (next.agentsWorkingByParent[parentId] ?? false)) continue;
    if (working) {
      if (next.agentsWorkingByParent === original.agentsWorkingByParent) {
        next.agentsWorkingByParent = { ...next.agentsWorkingByParent };
      }
      next.agentsWorkingByParent[parentId] = true;
    } else {
      next.agentsWorkingByParent = withoutKey(next.agentsWorkingByParent, parentId);
    }
  }
}

export function reduceSessionChildren<S extends ChildSessionStore>(
  state: S,
  actions: readonly ChildUpdate[],
): S {
  let next = state;
  const ctx: ChildBatchContext<S> = {
    original: state,
    mutations: new Map<string, TranscriptMutation[]>(),
    workingParents: new Set<string>(),
  };
  for (const update of actions) {
    next = applySingleChildUpdate(ctx, next, update);
  }
  reconcileWorkingParents(state, next, ctx.workingParents);
  if (ctx.mutations.size > 0) {
    next.transcriptMutations = aggregateTranscriptMutationBatch(
      state.transcriptMutations,
      next.transcriptMutations,
      ctx.mutations,
    );
  }
  return next;
}
