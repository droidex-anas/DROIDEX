import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptMutation } from '../lib/transcriptMutation';
import { transcriptEventIsVisible } from '../lib/childSessions';
import type { TranscriptEvent } from '@droidex/protocol';
import { feedRowId } from '../hooks/conversationViewportAnchor';
import { buildGroupedFeed, type GroupedFeedOptions } from './chatFeedTurns';
import {
  CHAT_FEED_WARM_CACHE_MAX_RETAINED_COST,
  CHAT_FEED_WARM_CACHE_MAX_VISIBLE_EVENTS,
  CHAT_FEED_WARM_CACHE_TOTAL_RETAINED_COST,
  createChatFeedProjector,
  type ChatFeedProjection,
  type ChatFeedProjectorInput,
} from './chatFeedProjector';

const PRIMARY_OPTIONS: GroupedFeedOptions = {
  childSessionCards: true,
  changes: true,
  groupChildSessions: true,
};

function event(id: string, overrides: Partial<TranscriptEvent> = {}): TranscriptEvent {
  return {
    id,
    appSessionId: 'session-a',
    sourceSessionId: 'primary',
    role: 'primary',
    kind: 'text',
    author: 'assistant',
    text: id,
    ts: 1,
    ...overrides,
  };
}

function user(id: string, ts: number): TranscriptEvent {
  return event(id, { sourceSessionId: 'user', author: 'user', text: id, ts });
}

function toolCall(
  id: string,
  toolUseId: string,
  toolName: string,
  toolArgs: Record<string, unknown> = {},
  ts = 1,
): TranscriptEvent {
  return event(id, {
    kind: 'tool_call',
    author: undefined,
    text: undefined,
    toolUseId,
    toolName,
    toolArgs,
    ts,
  });
}

function toolResult(id: string, toolUseId: string, text = id, ts = 1): TranscriptEvent {
  return event(id, { kind: 'tool_result', author: undefined, toolUseId, text, ts });
}

function appendMutation(
  revision: number,
  previousLength: number,
  firstChangedIndex: number,
): TranscriptMutation {
  return {
    revision,
    baseRevision: revision - 1,
    kind: 'append',
    previousLength,
    firstChangedIndex,
  };
}

function prependMutation(
  revision: number,
  previousLength: number,
  insertedCount: number,
  firstChangedIndex = 0,
): TranscriptMutation {
  return {
    revision,
    baseRevision: revision - 1,
    kind: 'prepend',
    previousLength,
    firstChangedIndex,
    insertedCount,
  };
}

function input(
  allTranscript: TranscriptEvent[],
  transcriptMutation: TranscriptMutation | undefined,
  overrides: Partial<ChatFeedProjectorInput> = {},
): ChatFeedProjectorInput {
  return {
    conversationKey: 'session-a:primary',
    allTranscript,
    transcriptMutation,
    childSessionId: null,
    pending: true,
    options: PRIMARY_OPTIONS,
    retainedCost: 0,
    ...overrides,
  };
}

function assertMatchesFullBuild(
  projection: ChatFeedProjection,
  projectorInput: ChatFeedProjectorInput,
): void {
  const visible = projectorInput.allTranscript.filter(
    (event) =>
      transcriptEventIsVisible(event, projectorInput.childSessionId) &&
      !projectorInput.hideEvent?.(event),
  );
  const feed = buildGroupedFeed(visible, projectorInput.pending, projectorInput.options);
  assert.deepEqual(projection.visibleTranscript, visible);
  assert.deepEqual(projection.feedItems, feed);
  assert.deepEqual(
    projection.feedItems.map((item) => item.key),
    feed.map((item) => item.key),
  );
  assert.deepEqual(projection.feedItems.map(feedRowId), feed.map(feedRowId));
}

test('incremental projection rebuilds one safe turn and preserves completed prefix items', () => {
  const project = createChatFeedProjector();
  const firstTurn = [user('user-1', 1), event('answer-1', { ts: 2 })];
  const readCall = toolCall('tool-call', 'tool-use-1', 'Read', { path: '/tmp/file' }, 4);
  const initialEvents = [...firstTurn, user('user-2', 3), readCall];
  const initialInput = input(initialEvents, undefined);
  const initial = project(initialInput);
  assert.equal(initial.mode, 'full');
  assertMatchesFullBuild(initial, initialInput);

  const result = toolResult('tool-result', 'tool-use-1', 'contents', 5);
  const resultEvents = [...initialEvents, result];
  const resultInput = input(resultEvents, appendMutation(1, initialEvents.length, 4));
  const withResult = project(resultInput);

  assert.equal(withResult.mode, 'incremental');
  assert.equal(withResult.rebuiltFromVisibleIndex, 2);
  assert.equal(withResult.feedItems[0], initial.feedItems[0]);
  assert.equal(withResult.feedItems[1], initial.feedItems[1]);
  assertMatchesFullBuild(withResult, resultInput);

  const answer = event('answer-2', { text: 'A', ts: 6 });
  const answerEvents = [...resultEvents, answer];
  const answerInput = input(answerEvents, appendMutation(2, resultEvents.length, 5));
  const withAnswer = project(answerInput);
  assert.equal(withAnswer.mode, 'incremental');
  assertMatchesFullBuild(withAnswer, answerInput);

  const mergedAnswer = { ...answer, text: 'AB', endTs: 7 };
  const mergedEvents = [...resultEvents, mergedAnswer];
  const mergedInput = input(mergedEvents, appendMutation(3, answerEvents.length, 5));
  const withMergedAnswer = project(mergedInput);
  assert.equal(withMergedAnswer.mode, 'incremental');
  assert.equal(withMergedAnswer.rebuiltFromVisibleIndex, 5);
  assert.equal(withMergedAnswer.feedItems.at(-2), withAnswer.feedItems.at(-2));
  assertMatchesFullBuild(withMergedAnswer, mergedInput);

  const nextPromptEvents = [...mergedEvents, user('user-3', 8)];
  const nextPromptInput = input(
    nextPromptEvents,
    appendMutation(4, mergedEvents.length, mergedEvents.length),
  );
  const withNextPrompt = project(nextPromptInput);
  assert.equal(withNextPrompt.mode, 'incremental');
  assert.equal(withNextPrompt.rebuiltFromVisibleIndex, 2);
  assertMatchesFullBuild(withNextPrompt, nextPromptInput);
});

test('cross-turn tool results rewind to the correlated call before rebuilding', () => {
  const project = createChatFeedProjector();
  const call = toolCall('grep-call', 'grep-1', 'Grep', { pattern: 'needle' }, 2);
  const initialEvents = [
    user('user-1', 1),
    call,
    event('answer-1', { ts: 3 }),
    user('user-2', 4),
    event('answer-2', { ts: 5 }),
  ];
  project(input(initialEvents, undefined));
  const result = toolResult('grep-result', 'grep-1', 'needle:1', 6);
  const resultEvents = [...initialEvents, result];
  const resultInput = input(
    resultEvents,
    appendMutation(1, initialEvents.length, initialEvents.length),
  );

  const projection = project(resultInput);

  assert.equal(projection.mode, 'incremental');
  assert.equal(projection.rebuiltFromVisibleIndex, 0);
  assertMatchesFullBuild(projection, resultInput);
});

test('invisible child and sibling appends retain exact visible and feed references', () => {
  const primaryProject = createChatFeedProjector();
  const initial = [
    user('user-1', 1),
    event('answer-1', { ts: 2 }),
    event('child-a-1', {
      sourceSessionId: 'child-a',
      role: 'worker',
      ts: 3,
    }),
  ];
  const primaryInput = input(initial, undefined);
  const primary = primaryProject(primaryInput);
  const childAppend = event('child-a-2', {
    sourceSessionId: 'child-a',
    role: 'worker',
    ts: 4,
  });
  const nextPrimaryInput = input(
    [...initial, childAppend],
    appendMutation(1, initial.length, initial.length),
  );
  const nextPrimary = primaryProject(nextPrimaryInput);

  assert.equal(nextPrimary.mode, 'incremental');
  assert.equal(nextPrimary.visibleTranscript, primary.visibleTranscript);
  assert.equal(nextPrimary.feedItems, primary.feedItems);
  assertMatchesFullBuild(nextPrimary, nextPrimaryInput);

  const childProject = createChatFeedProjector();
  const childInput = input(initial, undefined, {
    conversationKey: 'session-a:child-a',
    childSessionId: 'child-a',
    options: { ...PRIMARY_OPTIONS, groupChildSessions: false },
  });
  const child = childProject(childInput);
  const siblingAppend = event('child-b-1', {
    sourceSessionId: 'child-b',
    role: 'validator',
    ts: 5,
  });
  const nextChildInput = input(
    [...initial, siblingAppend],
    appendMutation(1, initial.length, initial.length),
    {
      conversationKey: 'session-a:child-a',
      childSessionId: 'child-a',
      options: { ...PRIMARY_OPTIONS, groupChildSessions: false },
    },
  );
  const nextChild = childProject(nextChildInput);

  assert.equal(nextChild.visibleTranscript, child.visibleTranscript);
  assert.equal(nextChild.feedItems, child.feedItems);
  assertMatchesFullBuild(nextChild, nextChildInput);
});

test('uncertain provenance and semantic option changes use the full-build oracle', () => {
  const project = createChatFeedProjector();
  const initialEvents = [user('user-1', 1), event('answer-1', { ts: 2 })];
  const initialInput = input(initialEvents, undefined);
  project(initialInput);

  const appended = [...initialEvents, event('answer-2', { ts: 3 })];
  const missedRevisionInput = input(appended, {
    ...appendMutation(2, initialEvents.length, initialEvents.length),
    baseRevision: 1,
  });
  const missedRevision = project(missedRevisionInput);
  assert.equal(missedRevision.mode, 'full');
  assert.equal(missedRevision.rebuiltFromVisibleIndex, 0);
  assertMatchesFullBuild(missedRevision, missedRevisionInput);

  const resetEvents = [event('older', { ts: 0 }), ...appended];
  const resetInput = input(resetEvents, {
    revision: 3,
    baseRevision: 2,
    kind: 'reset',
    previousLength: appended.length,
    firstChangedIndex: 0,
  });
  const reset = project(resetInput);
  assert.equal(reset.mode, 'full');
  assertMatchesFullBuild(reset, resetInput);

  const settledInput = { ...resetInput, pending: false };
  const settled = project(settledInput);
  assert.equal(settled.mode, 'full');
  assertMatchesFullBuild(settled, settledInput);

  const specInput = {
    ...settledInput,
    options: { ...PRIMARY_OPTIONS, specContent: '# Revised specification' },
  };
  const withSpec = project(specInput);
  assert.equal(withSpec.mode, 'full');
  assertMatchesFullBuild(withSpec, specInput);
});

test('the warm cache restores recent conversations exactly and is count- and transcript-bounded', () => {
  const project = createChatFeedProjector();
  const forSession = (id: string, count = 2) =>
    input(
      Array.from({ length: count }, (_, index) =>
        event(`${id}-${String(index)}`, {
          appSessionId: id,
          author: index === 0 ? 'user' : 'assistant',
          sourceSessionId: index === 0 ? 'user' : 'primary',
          ts: index,
        }),
      ),
      undefined,
      { conversationKey: `${id}:primary` },
    );

  const sessions = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((id) =>
    forSession(`session-${id}`),
  );
  const firstA = project(sessions[0]);
  project(sessions[1]);
  const firstC = project(sessions[2]);
  for (const session of sessions.slice(3)) project(session);
  // Eight conversations stay warm beside the open one; the oldest are evicted.
  assert.notEqual(project(sessions[0]).feedItems, firstA.feedItems);
  const restoredC = project(sessions[2]);
  assert.equal(restoredC.visibleTranscript, firstC.visibleTranscript);
  assert.equal(restoredC.feedItems, firstC.feedItems);

  const large = forSession('large', CHAT_FEED_WARM_CACHE_MAX_VISIBLE_EVENTS + 1);
  const firstLarge = project(large);
  project(forSession('other'));
  const rebuiltLarge = project(large);
  assert.notEqual(rebuiltLarge.feedItems, firstLarge.feedItems);

  const interleavedSource = [
    ...Array.from({ length: CHAT_FEED_WARM_CACHE_MAX_VISIBLE_EVENTS + 1 }, (_, index) =>
      event(`primary-${String(index)}`, { ts: index }),
    ),
    event('only-child-row', {
      sourceSessionId: 'small-child',
      role: 'worker',
      ts: CHAT_FEED_WARM_CACHE_MAX_VISIBLE_EVENTS + 1,
    }),
  ];
  const childOverLargeParent = input(interleavedSource, undefined, {
    conversationKey: 'large-parent:small-child',
    childSessionId: 'small-child',
    options: { ...PRIMARY_OPTIONS, groupChildSessions: false },
  });
  const firstChild = project(childOverLargeParent);
  project(forSession('after-child'));
  const rebuiltChild = project(childOverLargeParent);
  assert.notEqual(rebuiltChild.feedItems, firstChild.feedItems);

  const oversizedPayload = input([user('payload-user', 1)], undefined, {
    conversationKey: 'oversized-payload:primary',
    retainedCost: CHAT_FEED_WARM_CACHE_MAX_RETAINED_COST + 1,
  });
  const firstPayload = project(oversizedPayload);
  project(forSession('after-payload'));
  const rebuiltPayload = project(oversizedPayload);
  assert.notEqual(rebuiltPayload.feedItems, firstPayload.feedItems);

  const costProjector = createChatFeedProjector();
  const heavyCost = Math.floor(CHAT_FEED_WARM_CACHE_TOTAL_RETAINED_COST / 4) + 1;
  const costlyInputs = Object.fromEntries(
    ['cost-a', 'cost-b', 'cost-c', 'cost-d', 'cost-e'].map((id) => [
      id,
      input([user(`${id}-user`, 1)], undefined, {
        conversationKey: `${id}:primary`,
        retainedCost: heavyCost,
      }),
    ]),
  );
  const firstCostlyA = costProjector(costlyInputs['cost-a']);
  costProjector(costlyInputs['cost-b']);
  costProjector(costlyInputs['cost-c']);
  const firstCostlyD = costProjector(costlyInputs['cost-d']);
  costProjector(costlyInputs['cost-e']);
  assert.notEqual(costProjector(costlyInputs['cost-a']).feedItems, firstCostlyA.feedItems);
  assert.strictEqual(costProjector(costlyInputs['cost-d']).feedItems, firstCostlyD.feedItems);
});

test('long-history appends rebuild only the final turn', () => {
  const project = createChatFeedProjector();
  const turnCount = 5_000;
  let eventIdReads = 0;
  const tracked = (item: TranscriptEvent): TranscriptEvent => {
    const id = item.id;
    Object.defineProperty(item, 'id', {
      configurable: true,
      enumerable: true,
      get: () => {
        eventIdReads += 1;
        return id;
      },
    });
    return item;
  };
  const history = Array.from({ length: turnCount }, (_, turn) => [
    tracked(user(`user-${String(turn)}`, turn * 2)),
    tracked(event(`answer-${String(turn)}`, { ts: turn * 2 + 1 })),
  ]).flat();
  const initial = project(input(history, undefined, { pending: false }));
  eventIdReads = 0;
  const appended = event('tail-status', {
    kind: 'status',
    author: undefined,
    text: 'Finishing',
    ts: history.length,
  });
  const nextInput = input(
    [...history, appended],
    appendMutation(1, history.length, history.length),
    { pending: false },
  );

  const next = project(nextInput);

  assert.equal(next.mode, 'incremental');
  assert.equal(next.updateKind, 'append');
  assert.equal(next.rebuiltFromVisibleIndex, history.length - 2);
  assert.ok(eventIdReads < 20, `expected a tail lookup, observed ${String(eventIdReads)} ID reads`);
  assert.equal(next.feedItems[0], initial.feedItems[0]);
  assert.equal(next.feedItems[initial.feedItems.length - 3], initial.feedItems.at(-3));
  assertMatchesFullBuild(next, nextInput);
});

test('a prepend reuses the suffix only across a safe user-turn boundary', () => {
  const cases = [
    {
      name: 'no user-turn boundary',
      existing: [toolCall('tool-call', 'read-1', 'Read'), toolResult('tool-result', 'read-1')],
      older: [event('older-status', { kind: 'status', author: undefined })],
      mode: 'full',
    },
    {
      name: 'tool correlation across the reuse boundary',
      existing: [
        user('recent-user', 3),
        toolResult('read-result', 'cross-page-read', 'read-result', 4),
        event('recent-answer', { ts: 5 }),
      ],
      older: [user('older-user', 1), toolCall('read-call', 'cross-page-read', 'Read', {}, 2)],
      mode: 'full',
    },
    {
      // Lookahead keeps the thinking duration at the retained user boundary.
      name: 'thinking before the retained boundary',
      existing: [user('recent-user', 10), event('recent-answer', { ts: 11 })],
      older: [
        user('older-user', 1),
        event('older-thinking', { kind: 'thinking', author: undefined, ts: 4 }),
      ],
      mode: 'incremental',
    },
  ];
  for (const { name, existing, older, mode } of cases) {
    const project = createChatFeedProjector();
    project(input(existing, undefined, { pending: false }));
    const nextInput = input(
      [...older, ...existing],
      prependMutation(1, existing.length, older.length),
      { pending: false },
    );

    const next = project(nextInput);

    assert.equal(next.mode, mode, name);
    assertMatchesFullBuild(next, nextInput);
  }
});

test('text-tail eligibility never bypasses structural grouping changes', () => {
  const answer = event('answer', { text: 'Request', ts: 3 });
  const cases: {
    before?: Partial<TranscriptEvent>;
    after: Partial<TranscriptEvent>;
    pending?: boolean;
  }[] = [
    { after: { text: 'Request interrupted by user' } },
    { after: { text: 'Replacement' } },
    { after: { kind: 'thinking', text: 'Request more' } },
    { after: { author: 'user', text: 'Request more' } },
    { after: { sourceSessionId: 'child', role: 'worker', text: 'Request more' } },
    { after: { ts: 100, text: 'Request more' } },
    { after: { toolUseId: 'read', text: 'Request more' } },
    { before: { isError: true }, after: { text: 'Request cancelled by user' } },
    { after: { text: 'Request more' }, pending: false },
  ];
  for (const fixture of cases) {
    const project = createChatFeedProjector();
    const tail = { ...answer, ...fixture.before };
    const events = [user('prompt', 0), event('thinking', { kind: 'thinking', ts: 1 }), tail];
    const overrides = { pending: fixture.pending ?? true };
    project(input(events, undefined, overrides));
    const nextInput = input(
      [...events.slice(0, -1), { ...tail, ...fixture.after }],
      appendMutation(1, events.length, events.length - 1),
      overrides,
    );
    const next = project(nextInput);
    assertMatchesFullBuild(next, nextInput);
    assert.equal(next.rebuiltFromVisibleIndex, 0);
  }
});
