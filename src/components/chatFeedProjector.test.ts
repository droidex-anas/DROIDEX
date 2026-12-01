import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptMutation } from '../lib/transcriptMutation';
import { transcriptForVisibleSession } from '../lib/childSessions';
import { isSpawnEcho } from '../lib/childSessionEvents';
import { getRendererPerfSnapshot, resetRendererPerfForTest } from '../lib/rendererPerf';
import type { TranscriptEvent } from '@droidex/protocol';
import { isCopyableFinalResponse, projectFinalResponseKeys } from './messageFeedState';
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
  const visible = transcriptForVisibleSession(
    projectorInput.allTranscript,
    projectorInput.childSessionId,
  ).filter((event) => !projectorInput.hideEvent?.(event));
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

test('an appended compaction completion retires its progress line across a steer or a reply', () => {
  const steer = event('steer', { sourceSessionId: 'user', author: 'user', steered: true, ts: 3 });
  for (const between of [steer, event('reply', { ts: 3 })]) {
    const project = createChatFeedProjector();
    let events = [user('prompt', 1)];
    project(input(events, undefined));
    const appended = [
      event('compacting', {
        kind: 'status',
        author: undefined,
        text: 'Compacting conversation...',
      }),
      between,
      event('compacted', { kind: 'compaction', author: undefined, text: undefined, ts: 4 }),
    ];
    let projection: ChatFeedProjection | undefined;
    for (const [revision, next] of appended.entries()) {
      const projectorInput = input(
        [...events, next],
        appendMutation(revision + 1, events.length, events.length),
      );
      events = projectorInput.allTranscript;
      projection = project(projectorInput);
      assert.equal(projection.mode, 'incremental');
      assertMatchesFullBuild(projection, projectorInput);
    }
    assert.deepEqual(
      projection?.feedItems.map((item) => item.key),
      ['prompt', between.id, 'compacted'],
    );
  }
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

test('tool-call tail replacement and grouped orchestration stay full-build equivalent', () => {
  const project = createChatFeedProjector();
  const partialTask = toolCall('task-call', 'task-1', 'Task', { subagent_type: 'worker' }, 2);
  const firstPrompt = user('user-1', 1);
  const initialEvents = [firstPrompt, partialTask];
  project(input(initialEvents, undefined));

  const completeTask = {
    ...partialTask,
    toolArgs: { subagent_type: 'worker', description: 'Inspect the runtime' },
    endTs: 3,
  };
  let events = [firstPrompt, completeTask];
  let revision = 1;
  let projectorInput = input(events, appendMutation(revision, initialEvents.length, 1));
  let projection = project(projectorInput);
  assertMatchesFullBuild(projection, projectorInput);

  const appended = [
    toolCall('todo-call', 'todo-1', 'TodoWrite', { todos: '1. [in_progress] inspect' }, 4),
    toolCall(
      'write-call',
      'write-1',
      'Write',
      { file_path: '/tmp/result.ts', content: 'export {}' },
      5,
    ),
    toolCall(
      'task-call-2',
      'task-2',
      'Task',
      { subagent_type: 'validator', description: 'Validate the result' },
      6,
    ),
    toolResult('write-result', 'write-1', 'wrote file', 7),
    event('answer', { text: 'Done', ts: 8 }),
  ];

  for (const nextEvent of appended) {
    const previousLength = events.length;
    events = [...events, nextEvent];
    revision += 1;
    projectorInput = input(events, appendMutation(revision, previousLength, previousLength));
    projection = project(projectorInput);
    assert.equal(projection.mode, 'incremental');
    assertMatchesFullBuild(projection, projectorInput);
  }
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

test('a hidden spawn echo stays out of an incrementally growing unfolded child feed', () => {
  const project = createChatFeedProjector();
  const hideEcho = (entry: TranscriptEvent) => isSpawnEcho(entry, 'the task');
  const paneInput = (
    allTranscript: TranscriptEvent[],
    mutation: TranscriptMutation | undefined,
    overrides: Partial<ChatFeedProjectorInput> = {},
  ): ChatFeedProjectorInput =>
    input(allTranscript, mutation, {
      conversationKey: 'session-a:child-a',
      childSessionId: 'child-a',
      options: { childSessionCards: true, groupChildSessions: false, foldTurns: false },
      hideEvent: hideEcho,
      ...overrides,
    });
  const inChild = (id: string, overrides: Partial<TranscriptEvent>): TranscriptEvent =>
    event(id, { sourceSessionId: 'child-a', role: 'worker', ...overrides });
  const task = inChild('task', { author: 'user', text: 'the task', ts: 1 });
  // The echo's prompt arrives as the spawn call's args stream in, so the row is
  // visible until the completion merge makes it an exact echo of the task.
  const echoStreaming = inChild('echo', {
    kind: 'tool_call',
    author: undefined,
    text: undefined,
    toolName: 'Task',
    toolUseId: 'echo-use',
    toolArgs: {},
    ts: 2,
  });
  const read = inChild('read', {
    kind: 'tool_call',
    author: undefined,
    text: undefined,
    toolName: 'Read',
    toolUseId: 'read-use',
    toolArgs: { path: '/tmp/file' },
    ts: 3,
  });
  const initialEvents = [task, echoStreaming, read];
  const initialInput = paneInput(initialEvents, undefined);
  const initial = project(initialInput);
  assertMatchesFullBuild(initial, initialInput);
  assert.ok(initial.visibleTranscript.some((entry) => entry.id === 'echo'));

  const echoComplete = {
    ...echoStreaming,
    toolArgs: { subagent_type: 'researcher', prompt: 'the task' },
  };
  const completedEvents = [task, echoComplete, read];
  const completedInput = paneInput(completedEvents, appendMutation(1, initialEvents.length, 1));
  const completed = project(completedInput);
  assert.equal(completed.mode, 'incremental');
  assertMatchesFullBuild(completed, completedInput);
  assert.ok(!completed.visibleTranscript.some((entry) => entry.id === 'echo'));

  // A spawn the agent makes itself carries a different prompt and stays.
  const nested = inChild('nested', {
    kind: 'tool_call',
    author: undefined,
    text: undefined,
    toolName: 'Task',
    toolUseId: 'nested-use',
    toolArgs: { subagent_type: 'researcher', prompt: 'a different task' },
    ts: 4,
  });
  const appendedEvents = [...completedEvents, nested];
  const appendedInput = paneInput(appendedEvents, appendMutation(2, completedEvents.length, 3));
  const appended = project(appendedInput);
  assert.equal(appended.mode, 'incremental');
  assertMatchesFullBuild(appended, appendedInput);
  assert.ok(appended.visibleTranscript.some((entry) => entry.id === 'nested'));

  // Unfolded even once the agent settles: the pane reads every step verbatim.
  const settledInput = paneInput(appendedEvents, appendMutation(2, completedEvents.length, 3), {
    pending: false,
  });
  const settled = project(settledInput);
  assertMatchesFullBuild(settled, settledInput);
  assert.ok(settled.feedItems.every((item) => item.type !== 'worked'));
  // Pending cannot shape an unfolded feed, so settlement reuses the projection
  // outright instead of rebuilding it.
  assert.equal(settled.feedItems, appended.feedItems);
});

test('production projection paths report exact rebuild and reuse metrics', () => {
  resetRendererPerfForTest();
  const project = createChatFeedProjector();
  const initial = [
    user('user-1', 1),
    event('answer-1', { ts: 2 }),
    user('user-2', 3),
    event('answer-2', { ts: 4 }),
  ];
  const initialInput = input(initial, undefined);

  project(initialInput);
  project(initialInput);

  const visibleAppend = [...initial, event('answer-3', { ts: 5 })];
  project(input(visibleAppend, appendMutation(1, initial.length, initial.length)));

  const childAppend = event('child-a-1', {
    sourceSessionId: 'child-a',
    role: 'worker',
    ts: 6,
  });
  project(
    input(
      [...visibleAppend, childAppend],
      appendMutation(2, visibleAppend.length, visibleAppend.length),
    ),
  );

  const metrics = getRendererPerfSnapshot().feedProjection;
  assert.equal(metrics.fullBuilds, 1);
  assert.equal(metrics.incrementalBuilds, 1);
  assert.equal(metrics.cacheHits, 1);
  assert.equal(metrics.invisibleAppendHits, 1);
  assert.equal(metrics.eventsRebuilt, 7);
  assert.equal(metrics.eventsReused, 11);
  assert.equal(metrics.durationMs.count, 4);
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

test('long-history prepends build only the older page and retain the existing feed suffix', () => {
  const project = createChatFeedProjector();
  const existing = Array.from({ length: 2_000 }, (_, turn) => [
    user(`recent-user-${String(turn)}`, turn * 2 + 4_000),
    event(`recent-answer-${String(turn)}`, { ts: turn * 2 + 4_001 }),
  ]).flat();
  const initial = project(input(existing, undefined, { pending: false }));
  const older = Array.from({ length: 800 }, (_, turn) => [
    user(`older-user-${String(turn)}`, turn * 2),
    event(`older-answer-${String(turn)}`, { ts: turn * 2 + 1 }),
  ]).flat();
  const prepended = [...older, ...existing];
  const nextInput = input(prepended, prependMutation(1, existing.length, older.length), {
    pending: false,
  });

  const next = project(nextInput);

  assert.equal(next.mode, 'incremental');
  assert.equal(next.updateKind, 'prepend');
  assert.equal(next.reusedVisibleEventCount, existing.length);
  assert.equal(next.feedItems.at(-1), initial.feedItems.at(-1));
  assert.equal(next.feedItems.at(-500), initial.feedItems.at(-500));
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

test('plain text growth reuses tool rows and preserves settlement and final-response controls', () => {
  const project = createChatFeedProjector();
  const tools = Array.from({ length: 1000 }, (_, index) => [
    event(`call-${index}`, { kind: 'tool_call', toolName: 'Read', toolUseId: `tool-${index}` }),
    event(`result-${index}`, { kind: 'tool_result', toolUseId: `tool-${index}` }),
  ]).flat();
  const answer = event('answer', { text: 'Done', ts: 2002 });
  const events = [user('prompt', 0), ...tools, answer];
  const initial = project(input(events, undefined));
  const nextInput = input(
    [...events.slice(0, -1), { ...answer, text: 'Done with the work', endTs: 2003 }],
    appendMutation(1, events.length, events.length - 1),
  );
  const next = project(nextInput);
  assertMatchesFullBuild(next, nextInput);
  assert.equal(next.rebuiltFromVisibleIndex, events.length - 1);
  assert.equal(next.rebuiltFromFeedItemIndex, initial.feedItems.length - 1);
  assert.equal(next.reusedVisibleEventCount, events.length - 1);
  assert.equal(next.feedItems[1], initial.feedItems[1]);
  assert.equal(next.feedItems.at(-1)?.key, initial.feedItems.at(-1)?.key);
  const controls = projectFinalResponseKeys(null, 'fixture', next.feedItems, next.updateKind);
  assert.equal(isCopyableFinalResponse('answer', controls, true), false);

  const settledInput = { ...nextInput, pending: false };
  const settled = project(settledInput);
  assertMatchesFullBuild(settled, settledInput);
  assert.equal(settled.feedItems[1].type, 'worked');
  assert.equal(settled.feedItems.at(-1)?.key, 'answer');
  const settledControls = projectFinalResponseKeys(
    controls,
    'fixture',
    settled.feedItems,
    settled.updateKind,
  );
  assert.equal(isCopyableFinalResponse('answer', settledControls, false), true);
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

test('settled merged answers and pinned spec transitions keep the full grouping semantics', () => {
  for (const specContent of [undefined, 'Done with the work']) {
    const project = createChatFeedProjector();
    const answer = event('answer', { text: 'Done', ts: 4 });
    const events = [user('prompt', 0), event('note', { text: 'Earlier fragment' }), answer];
    const overrides = { pending: false, options: { ...PRIMARY_OPTIONS, specContent } };
    project(input(events, undefined, overrides));
    const nextInput = input(
      [...events.slice(0, -1), { ...answer, text: 'Done with the work', endTs: 5 }],
      appendMutation(1, events.length, events.length - 1),
      overrides,
    );
    assertMatchesFullBuild(project(nextInput), nextInput);
  }
});
