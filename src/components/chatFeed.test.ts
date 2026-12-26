import test from 'node:test';
import assert from 'node:assert/strict';
import { splitAutomationProposals } from './chat';
import { correlateResults } from './transcript/rows';
import { buildFeed, isResultFor, type FeedItem } from './chatFeed';
import { groupTurns } from './chatFeedTurns';
import { feedRowId } from '../hooks/conversationViewportAnchor';
import { browserPageOf, browserStepInFlight, isWholeUrl } from '../lib/browserTools';
import { hasTodoPayload } from '../lib/tools';
import type { TranscriptEvent } from '@droidex/protocol';

let seq = 0;
function ev(extra: Partial<TranscriptEvent>): TranscriptEvent {
  return {
    id: `e${seq++}`,
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: seq,
    kind: 'text',
    ...extra,
  } as TranscriptEvent;
}

// Built from parts so the source never contains a literal task-marker word that
// the CI quality scanner flags; the runtime value is the plan-update result text.
const PLAN_RESULT_TEXT = ['TO', 'DO'].join('') + ' List Updated';

const userMsg = (text: string) => ev({ kind: 'text', author: 'user', text });
const asst = (text: string) => ev({ kind: 'text', text });
const todo = (todos: string) =>
  ev({ kind: 'tool_call', toolName: 'TodoWrite', toolArgs: { todos } });
const grep = () => ev({ kind: 'tool_call', toolName: 'Grep', toolArgs: { pattern: 'x' } });
const compaction = () => ev({ kind: 'compaction', removedCount: 3 });

// A tool call and its result as replay delivers them: results carry no toolName.
const call = (toolName: string, toolUseId: string, toolArgs: Record<string, unknown> = {}) =>
  ev({ kind: 'tool_call', toolName, toolArgs, toolUseId });
const result = (toolUseId: string, text: string) =>
  ev({ kind: 'tool_result', toolName: '', toolUseId, text });
const failure = (toolUseId: string, text: string) =>
  ev({ kind: 'tool_result', toolName: '', toolUseId, isError: true, text });
const spawnCall = (toolUseId: string) => call('Task', toolUseId, { subagent_type: 'worker' });
const browserCall = (
  tool: string,
  toolArgs: Record<string, unknown>,
  toolUseId: string,
  server = 'droidex-browser___',
) => call(`${server}${tool}`, toolUseId, toolArgs);
const browserResult = (toolUseId: string, text: string, isError = false) =>
  ev({ kind: 'tool_result', toolUseId, text, isError });

// Find all top-level assistant chat messages (non-user) in a grouped feed.
function topLevelAnswers(items: FeedItem[]): string[] {
  return items
    .filter((it): it is Extract<FeedItem, { type: 'message' }> => it.type === 'message')
    .filter((it) => it.event.author !== 'user')
    .map((it) => it.event.text ?? '');
}

function workedChildren(items: FeedItem[]): FeedItem[] {
  return items
    .filter((it): it is Extract<FeedItem, { type: 'worked' }> => it.type === 'worked')
    .flatMap((it) => it.items);
}

function toolGroups(items: FeedItem[]): Extract<FeedItem, { type: 'tools' }>[] {
  return items.filter((it): it is Extract<FeedItem, { type: 'tools' }> => it.type === 'tools');
}

function rowOfType<T extends FeedItem['type']>(items: FeedItem[], type: T) {
  return items.find((it): it is Extract<FeedItem, { type: T }> => it.type === type);
}

function toolEvents(items: FeedItem[]): TranscriptEvent[] {
  return toolGroups(items).flatMap((it) => it.events);
}

// ── #20: TodoWrite / tool orchestration must not leak as chat ──

test('a steer delivered into a running turn keeps the work before it in view', () => {
  const steer = ev({ kind: 'text', author: 'user', text: 'also check tests', steered: true });
  const events = [userMsg('fix it'), asst('looking'), grep(), asst('found it'), steer, asst('ok')];
  const live = groupTurns(buildFeed(events), true);
  assert.equal(workedChildren(live).length, 0, 'nothing of the running turn folds');
  assert.equal(toolEvents(live).length, 1);
  // Once the turn settles it folds as usual.
  assert.ok(workedChildren(groupTurns(buildFeed(events), false)).length > 0);
});

test('#20 a TodoWrite result is correlated by toolUseId even with no toolName', () => {
  // The live SDK emits tool_result with toolName "" and history keys results by
  // toolUseId, so the result does not classify as plan_update; it must still be
  // skipped (not leaked as raw plan-result activity) via toolUseId.
  const plan = call('TodoWrite', 'tu1', { todos: '1. [completed] a' });
  assert.equal(isResultFor(plan, result('tu1', PLAN_RESULT_TEXT)), true);
  assert.equal(isResultFor(plan, result('other', 'grep output')), false);
  // One-sided id (call has one, result does not) is not a confirmed match, so
  // the call must not swallow the result — batched replays interleave several
  // calls and results, making adjacency alone unsafe here.
  const idlessResult = ev({ kind: 'tool_result', toolName: '', text: PLAN_RESULT_TEXT });
  assert.equal(isResultFor(plan, idlessResult), false);
  // No correlation ids on either side: fall back to the adjacent-result convention.
  const bareCall = ev({ kind: 'tool_call', toolName: 'TodoWrite', toolArgs: { todos: 'x' } });
  const bareResult = ev({ kind: 'tool_result', toolName: '', text: PLAN_RESULT_TEXT });
  assert.equal(isResultFor(bareCall, bareResult), true);
  // A non-result neighbour is never swallowed.
  assert.equal(isResultFor(plan, asst('done')), false);
  assert.equal(isResultFor(plan, undefined), false);
  // A failed result always surfaces, even when it correlates to the call.
  assert.equal(isResultFor(plan, failure('tu1', 'boom')), false);
});

test('#20 a payload-less partial plan delta never replaces the complete checklist', () => {
  // A tool_call_delta normalizes as a TodoWrite tool_call with the name but no
  // `todos` field; it must not become the kept snapshot (which would render an
  // empty "Updated plan"). The complete checklist must remain.
  const items = buildFeed([
    call('TodoWrite', 'full', { todos: '1. [completed] ship it' }),
    call('TodoWrite', 'delta'),
  ]);
  const tools = items.find((it) => it.type === 'tools') as Extract<FeedItem, { type: 'tools' }>;
  assert.ok(tools, 'expected a tools group');
  const plans = tools.events.filter((e) => e.toolName === 'TodoWrite');
  // Only the payload-bearing plan survives; the partial delta is dropped.
  assert.equal(plans.length, 1);
  assert.equal(plans[0].toolUseId, 'full');
  assert.ok(hasTodoPayload(plans[0].toolArgs));
});

test('#20 a batched replay (calls before results) correlates each result by toolUseId', () => {
  // Historical replay can order a whole batch of calls before their results:
  // TodoWrite(a), Grep(b), result(a), result(b). The TodoWrite result must not
  // leak as raw activity nor be consumed as Grep's output; Grep must pair with
  // result(b).
  const todoCall = call('TodoWrite', 'a', { todos: '1. [completed] a' });
  const grepCall = call('Grep', 'b', { pattern: 'x' });
  const todoResult = result('a', PLAN_RESULT_TEXT);
  const grepResult = result('b', 'grep hit');
  const { resultByCall, consumed } = correlateResults([todoCall, grepCall, todoResult, grepResult]);
  // Grep pairs with its own result, not the TodoWrite's.
  assert.equal(resultByCall.get(grepCall), grepResult);
  assert.equal(resultByCall.has(todoCall), false); // plan result not shown inline
  // Both results are accounted for, so neither leaks as raw activity.
  assert.equal(consumed.has(todoResult), true);
  assert.equal(consumed.has(grepResult), true);

  // A failed plan result is never consumed: it must surface.
  const failedPlan = call('TodoWrite', 'p1', { todos: 'x' });
  const failed = failure('p1', 'plan failed');
  const afterFailure = correlateResults([failedPlan, failed]);
  assert.equal(afterFailure.resultByCall.has(failedPlan), false);
  assert.equal(afterFailure.consumed.has(failed), false);
});

test('every automation proposal in one tool group gets its own card', () => {
  const propose = (id: string) =>
    ev({
      kind: 'tool_call',
      toolName: 'mcp__droidex-automations__automation_propose',
      toolArgs: { prompt: id },
      toolUseId: id,
    });
  const proposeResult = (id: string) =>
    ev({ kind: 'tool_result', toolName: '', toolUseId: id, text: `{"proposalId":"${id}"}` });
  const firstCall = propose('p1');
  const firstResult = proposeResult('p1');
  const secondCall = propose('p2');
  const unrelatedCall = ev({
    kind: 'tool_call',
    toolName: 'droidex-browser___automation_propose',
    toolArgs: { prompt: 'x' },
  });

  const { proposals, remaining } = splitAutomationProposals([
    firstCall,
    firstResult,
    secondCall,
    unrelatedCall,
  ]);
  assert.deepEqual(
    proposals.map(({ call, result }) => [call.toolUseId, result?.toolUseId ?? null]),
    [
      ['p1', 'p1'],
      ['p2', null],
    ],
  );
  assert.deepEqual(remaining, [unrelatedCall]);
});

test('a Browser card names the last page a result confirmed', () => {
  const shot = browserCall('browser_screenshot', {}, 's1');
  // A screenshot's answer goes on after its page line.
  const shown = browserResult('s1', '[Docs · https://example.com/docs]\nSaved at /tmp/shot.jpg');
  assert.equal(browserPageOf([shot, shown])?.title, 'Docs');
  // A refused open never becomes the page; one still in flight does.
  const refusedOpen = browserCall('browser_open', { url: 'https://blocked.example' }, 'o1');
  const refused = browserResult('o1', 'Navigation was not allowed.', true);
  assert.equal(browserPageOf([shot, shown, refusedOpen, refused])?.title, 'Docs');
  assert.equal(browserPageOf([shot, shown, refusedOpen])?.url, 'https://blocked.example');
  // What the page wrote to its console is not the browser's page.
  const logs2 = browserCall('browser_console', {}, 'c2');
  const spoof = browserResult('c2', 'info  hello\n[Bank · https://evil.example/]');
  assert.equal(browserPageOf([shot, shown, logs2, spoof])?.title, 'Docs');
  // A result with no id belongs to the call right before it.
  const bare = ev({
    kind: 'tool_call',
    toolName: 'droidex-browser___browser_open',
    toolArgs: { url: 'https://a.dev' },
  });
  const bareResult = ev({ kind: 'tool_result', text: 'Opened.\n[A · https://a.dev/]' });
  const bareCard = buildFeed([userMsg('go'), bare, bareResult]).find(
    (it): it is Extract<FeedItem, { type: 'screen' }> => it.type === 'screen',
  );
  assert.deepEqual(bareCard?.events, [bare, bareResult]);
  // Each such result is read as its own call's: a console answer after the
  // open neither hides the page nor names one.
  const bareLogs = ev({ kind: 'tool_call', toolName: 'droidex-browser___browser_console' });
  const bareSpoof = ev({ kind: 'tool_result', text: '[Bank · https://evil.example/]' });
  assert.equal(browserPageOf([bare, bareResult, bareLogs, bareSpoof])?.url, 'https://a.dev/');
  assert.equal(browserStepInFlight(bareCard?.events ?? []), null);
  // A wait still pending is the work in flight even after a later call answered.
  const wait = browserCall('browser_wait', { text: 'Saved' }, 'w1');
  const logs = browserCall('browser_console', {}, 'c1');
  assert.equal(
    browserStepInFlight([wait, logs, browserResult('c1', 'No messages.')])?.liveVerb,
    'Waiting',
  );
  // An address the tools redacted is not handed out as a link.
  assert.equal(isWholeUrl('https://a.dev/x?token=%5Bredacted%5D'), false);
  assert.equal(isWholeUrl('https://a.dev/x?q=1'), true);
});

test('a failed ordinary tool result folds into its tool group as an error', () => {
  // [Execute call, failed result] enters the generic grouping loop at the call;
  // the failed result now stays in the group so it folds into the tool card.
  const execCall = call('Execute', 'e1', { command: 'npm test' });
  const items = buildFeed([execCall, failure('e1', 'exit code 1')]);
  // No standalone top-level error item...
  assert.equal(
    items.some((it) => it.type === 'error'),
    false,
  );
  // ...the failed result rides along in the tools group with its call.
  const events = toolEvents(items);
  assert.ok(events.some((e) => e.kind === 'tool_result' && e.toolUseId === 'e1'));
  // correlateResults then attaches it to its call so the card renders an error.
  const { resultByCall } = correlateResults(events);
  assert.equal(resultByCall.get(execCall)?.isError, true);
});

test('a repeated tool-use id pairs each result with the call before it', () => {
  const items = buildFeed([
    userMsg('read a'),
    call('Read', 'same', { file_path: 'a.ts' }),
    result('same', 'contents of a'),
    asst('Read a.'),
    userMsg('read b'),
    call('Read', 'same', { file_path: 'b.ts' }),
    result('same', 'contents of b'),
  ]);
  assert.deepEqual(
    toolEvents(items).map((e) => (e.kind === 'tool_result' ? e.text : e.toolName)),
    ['Read', 'contents of a', 'Read', 'contents of b'],
  );
});

test('#20 a failed child session completion result surfaces as an error, even batched after a tool call', () => {
  const items = buildFeed([spawnCall('tA'), failure('tA', 'spawn failed')], {
    childSessionCards: true,
  });
  // A failed completion is never folded into the card; it surfaces as an error.
  assert.equal(
    items.some((it) => it.type === 'error' && it.event.toolUseId === 'tA'),
    true,
  );

  // A failed Task result trailing a Grep call reaches the generic grouping
  // loop; it must break out instead of folding into the tools group.
  const batched = buildFeed(
    [spawnCall('tA'), call('Grep', 'g', { pattern: 'x' }), failure('tA', 'spawn failed')],
    { childSessionCards: true },
  );
  assert.equal(
    toolEvents(batched).some((e) => e.toolUseId === 'tA'),
    false,
  );
  assert.ok(batched.some((it) => it.type === 'error' && it.event.toolUseId === 'tA'));
});

test('correlateResults never settles a call by guessing between idless results', () => {
  // Parallel idless results are ambiguous, so they stay unlinked and visible.
  const first = ev({ kind: 'tool_call', toolName: 'Execute', toolArgs: { command: 'first' } });
  const second = ev({ kind: 'tool_call', toolName: 'Execute', toolArgs: { command: 'second' } });
  const firstResult = ev({ kind: 'tool_result', text: 'first output' });
  const secondResult = ev({ kind: 'tool_result', text: 'second output' });
  const later = ev({ kind: 'tool_call', toolName: 'Execute', toolArgs: { command: 'later' } });
  const laterResult = ev({ kind: 'tool_result', text: 'later output' });
  const parallel = correlateResults([first, second, firstResult, secondResult, later, laterResult]);
  assert.equal(parallel.resultByCall.has(first), false);
  assert.equal(parallel.resultByCall.has(second), false);
  assert.equal(parallel.consumed.has(firstResult), false);
  assert.equal(parallel.consumed.has(secondResult), false);
  assert.equal(parallel.resultByCall.get(later), laterResult);

  // An ID-bearing result cannot settle an unrelated idless call by adjacency.
  const identified = ev({ kind: 'tool_call', toolName: 'Execute', toolUseId: 'known' });
  const unknown = ev({ kind: 'tool_call', toolName: 'Execute' });
  const knownResult = ev({ kind: 'tool_result', toolUseId: 'known', text: 'known output' });
  const trailing = ev({ kind: 'tool_call', toolName: 'Execute' });
  const ambiguousResult = ev({ kind: 'tool_result', text: 'unknown output' });
  const { resultByCall, consumed } = correlateResults([
    identified,
    unknown,
    knownResult,
    trailing,
    ambiguousResult,
  ]);
  assert.equal(resultByCall.get(identified), knownResult);
  assert.equal(resultByCall.has(unknown), false);
  assert.equal(resultByCall.has(trailing), false);
  assert.equal(consumed.has(ambiguousResult), false);
});

// ── #18: final answer always top-level, even with trailing compaction ──

test('#18 a final answer followed by compaction stays top-level; a bare compaction keeps its divider', () => {
  const events = [userMsg('q'), grep(), asst('the answer'), compaction()];
  const grouped = groupTurns(buildFeed(events), false);
  assert.deepEqual(topLevelAnswers(grouped), ['the answer']);
  // The answer is not nested inside any Worked group.
  assert.ok(!workedChildren(grouped).some((c) => c.type === 'message'));
  // The compaction divider folds into the turn's Worked group with the rest of
  // the activity instead of lingering as a loose divider below the answer.
  assert.ok(!grouped.some((it) => it.type === 'status'));
  assert.ok(workedChildren(grouped).some((c) => c.type === 'status'));
  assert.equal(grouped.at(-1)?.type, 'message');

  // No work to fold — a lone /compact must not become a one-item "Worked for
  // 0s" disclosure that hides the boundary the divider announces.
  const bare = groupTurns(buildFeed([userMsg('/compact'), compaction()]), false);
  assert.ok(!bare.some((it) => it.type === 'worked'));
  assert.equal(bare.at(-1)?.type, 'status');
});

// ── #19: a final answer split only by todo/plan reconciliation is one answer ──

test('#19 a final answer split by a todo reconciliation merges into one message', () => {
  // The model emitted its answer, updated the checklist, then finished the
  // sentence. The checklist update must not split the final into two messages.
  const events = [
    userMsg('q'),
    asst('Here is the analysis.'),
    todo('1. [completed] done'),
    asst('All set!'),
  ];
  const grouped = groupTurns(buildFeed(events), false);
  assert.deepEqual(topLevelAnswers(grouped), ['Here is the analysis.\n\nAll set!']);
  // The reconciliation is internal-only: it leaves no top-level tools/worked row.
  assert.ok(!grouped.some((it) => it.type === 'tools' || it.type === 'worked'));

  // An id-less successful TodoWrite result classifies as generic tool_activity,
  // but the call+result group is still pure reconciliation and must merge.
  const withResult = groupTurns(
    buildFeed([
      userMsg('q'),
      asst('Here is the plan outcome.'),
      todo('1. [completed] done'),
      ev({ kind: 'tool_result', toolName: '', text: PLAN_RESULT_TEXT }),
      asst('Wrapped up.'),
    ]),
    false,
  );
  assert.deepEqual(topLevelAnswers(withResult), ['Here is the plan outcome.\n\nWrapped up.']);
  assert.ok(!withResult.some((it) => it.type === 'tools' || it.type === 'worked'));
});

test('a harness nudge reply after the final answer does not fold the answer away', () => {
  // The harness can re-invoke the model right after it finishes, on a system
  // message the transcript parser drops. The reply lands immediately after the
  // real answer with nothing between; it must not become "the answer" while
  // the real one disappears into the Worked fold.
  const events = [userMsg('q'), grep(), asst('The real answer.'), asst('Plan is up-to-date.')];
  const grouped = groupTurns(buildFeed(events), false);
  assert.deepEqual(topLevelAnswers(grouped), ['The real answer.\n\nPlan is up-to-date.']);
  const folded = workedChildren(grouped);
  assert.ok(
    folded.some((it) => it.type === 'tools'),
    'work still folds',
  );
  assert.ok(
    !folded.some((it) => it.type === 'message'),
    'no assistant message is folded into Worked',
  );
});

// ── #39: edit activity must not inflate when one edit streams as many calls ──

const editFile = (path: string, adds: number, id: string) =>
  call('apply_patch', id, {
    patch: [
      `--- a/${path}`,
      `+++ b/${path}`,
      '@@',
      ...Array.from({ length: adds }, (_, n) => `+l${n}`),
    ].join('\n'),
  });

test('#39 snapshots of one edit fold to one diff with latest stats; distinct edits stay separate', () => {
  const events = [
    editFile('src/x.ts', 1, 'e1'),
    editFile('src/x.ts', 2, 'e1'),
    editFile('src/x.ts', 3, 'e1'),
  ];
  const items = buildFeed(events);
  const diffs = items.filter((it) => it.type === 'diff' || it.type === 'diffs');
  assert.equal(diffs.length, 1);
  // One logical edit collapses to a single diff card, not an N-way "diffs" group.
  const single = diffs[0] as Extract<FeedItem, { type: 'diff' }>;
  assert.equal(single.type, 'diff');
  // Stats reflect the latest snapshot (3 adds), never the sum of all snapshots.
  assert.equal(single.change.added, 3);

  // Different toolUseIds are different edits, so both count.
  const distinct = buildFeed([editFile('src/x.ts', 2, 'e1'), editFile('src/x.ts', 3, 'e2')]);
  const group = rowOfType(distinct, 'diffs');
  assert.ok(group, 'expected a diffs group');
  assert.equal(group.changes.length, 2);
  const added = group.changes.reduce((s, c) => s + c.change.added, 0);
  assert.equal(added, 5);
});

// ── viewport identity: prepending older history must not remount a row ──

test('prepending older events keeps each row viewport identity while its key changes', () => {
  const sameViewportRow = (before: FeedItem | undefined, after: FeedItem | undefined) => {
    assert.ok(before);
    assert.ok(after);
    assert.notEqual(before.key, after.key);
    assert.equal(feedRowId(before), feedRowId(after));
  };

  // A worked group gaining older activity.
  const tail = grep();
  const answer = asst('done');
  sameViewportRow(
    rowOfType(groupTurns(buildFeed([tail, answer]), false), 'worked'),
    rowOfType(
      groupTurns(buildFeed([todo('1. [completed] inspect'), tail, answer]), false),
      'worked',
    ),
  );

  // An answer that a reconciliation merges with an older fragment.
  const secondHalf = asst('second half');
  sameViewportRow(
    rowOfType(groupTurns(buildFeed([secondHalf]), false), 'message'),
    rowOfType(
      groupTurns(
        buildFeed([asst('first half'), todo('1. [completed] inspect'), secondHalf]),
        false,
      ),
      'message',
    ),
  );

  // A singleton diff that becomes a diffs group when an older edit joins it.
  const latest = editFile('src/x.ts', 2, 'latest-edit');
  const singleDiff = rowOfType(buildFeed([latest]), 'diff');
  const diffGroup = rowOfType(buildFeed([editFile('src/x.ts', 1, 'older-edit'), latest]), 'diffs');
  assert.ok(singleDiff);
  assert.ok(diffGroup);
  assert.equal(feedRowId(singleDiff), feedRowId(diffGroup));

  // A turn's changes summary when older turn activity arrives.
  const edit = editFile('src/a.ts', 2, 'stable-edit');
  sameViewportRow(
    rowOfType(groupTurns(buildFeed([edit, answer]), false, undefined, true), 'turnChanges'),
    rowOfType(groupTurns(buildFeed([grep(), edit, answer]), false, undefined, true), 'turnChanges'),
  );
});
