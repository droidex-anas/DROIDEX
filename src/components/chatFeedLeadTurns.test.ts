import test from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptEvent } from '@droidex/protocol';
import { buildFeed, type FeedItem } from './chatFeed';
import { groupTurns } from './chatFeedTurns';

let seq = 0;
const ev = (extra: Partial<TranscriptEvent>): TranscriptEvent => ({
  id: `e${String(seq++)}`,
  appSessionId: 'lead',
  sourceSessionId: 'lead',
  role: 'primary',
  ts: seq,
  kind: 'text',
  ...extra,
});
const userMsg = (text: string) => ev({ kind: 'text', author: 'user', text });
const asst = (text: string) => ev({ kind: 'text', text });
const grep = () => ev({ kind: 'tool_call', toolName: 'Grep', toolArgs: { pattern: 'x' } });
const call = (toolName: string, toolUseId: string, toolArgs: Record<string, unknown> = {}) =>
  ev({ kind: 'tool_call', toolName, toolArgs, toolUseId });
const result = (toolUseId: string, text: string) =>
  ev({ kind: 'tool_result', toolName: '', toolUseId, text });
const failure = (toolUseId: string, text: string) =>
  ev({ kind: 'tool_result', toolName: '', toolUseId, isError: true, text });

function toolGroups(items: FeedItem[]): Extract<FeedItem, { type: 'tools' }>[] {
  return items.filter((it): it is Extract<FeedItem, { type: 'tools' }> => it.type === 'tools');
}

function workedChildren(items: FeedItem[]): FeedItem[] {
  return items
    .filter((it): it is Extract<FeedItem, { type: 'worked' }> => it.type === 'worked')
    .flatMap((it) => it.items);
}

test('a settled lead turn reads as one reply, its last update, with the rest in its fold', () => {
  const notify = (id: string, text: string) =>
    call('mcp__droidex-project__notify_user', id, { kind: 'result', text });
  const calls = (items: FeedItem[]) =>
    toolGroups(items).flatMap((it) =>
      it.events.flatMap((e) => (e.kind === 'tool_call' ? [e.toolUseId] : [])),
    );
  const turn = buildFeed([
    userMsg('How is it going?'),
    notify('n1', 'Starting T1.'),
    result('n1', 'Posted.'),
    asst('Checking T1.'),
    grep(),
    notify('n2', 'T1 is done.'),
    result('n2', 'Posted.'),
    notify('n3', 'T1 is done, again.'),
    failure('n3', 'Refused.'),
  ]);

  const settled = groupTurns(turn, false);
  assert.deepEqual(
    settled.map((it) => it.type),
    ['message', 'worked', 'tools'],
  );
  assert.deepEqual(calls(settled), ['n2']);
  const folded = workedChildren(settled);
  assert.deepEqual(calls(folded).filter(Boolean), ['n1', 'n3']);
  assert.equal(
    folded.some((it) => it.type === 'message' && it.event.text === 'Checking T1.'),
    true,
  );

  // While the turn runs, each update shows as the lead posts it.
  assert.deepEqual(calls(groupTurns(turn, true)).filter(Boolean), ['n1', 'n2', 'n3']);
});

test('an update that was interrupted or never answered is not the reply, and the fold keeps its key', () => {
  const notify = (id: string) =>
    call('mcp__droidex-project__notify_user', id, { kind: 'result', text: id });
  const calls = (items: FeedItem[]) =>
    toolGroups(items).flatMap((it) =>
      it.events.flatMap((e) => (e.kind === 'tool_call' ? [e.toolUseId] : [])),
    );
  const turn = buildFeed([
    userMsg('Ship it'),
    notify('n1'),
    result('n1', 'Posted.'),
    asst('Searching.'),
    grep(),
    asst('Posting.'),
    notify('n2'),
    result('n2', 'Posted.'),
    notify('n3'),
    ev({ kind: 'tool_result', toolName: '', toolUseId: 'n3', text: 'Stopped.', interrupted: true }),
    // Stop can leave a call with no result at all.
    notify('n4'),
  ]);
  const live = groupTurns(turn, true, undefined, false, { foldLiveTurn: true });
  const settled = groupTurns(turn, false);
  assert.deepEqual(calls(settled), ['n2']);
  // The first update folds once the turn settles; an opened fold stays open.
  const fold = (items: FeedItem[]) => items.find((it) => it.type === 'worked')?.key;
  assert.notEqual(fold(live), undefined);
  assert.equal(fold(settled), fold(live));
});

test("a lead's closing prose after its update is the turn's reply, and the update folds", () => {
  const turn = buildFeed([
    userMsg('How is it going?'),
    call('mcp__droidex-project__notify_user', 'n1', { kind: 'result', text: 'T1 is underway.' }),
    result('n1', 'Posted.'),
    grep(),
    asst('T1 is done: the parser reads every fixture.'),
  ]);
  const settled = groupTurns(turn, false);
  assert.deepEqual(
    settled.map((it) => it.type),
    ['message', 'worked', 'message'],
  );
  const reply = settled.at(-1);
  assert.equal(
    reply?.type === 'message' && reply.event.text,
    'T1 is done: the parser reads every fixture.',
  );
  assert.equal(
    toolGroups(workedChildren(settled)).some((it) => it.events.some((e) => e.toolUseId === 'n1')),
    true,
  );
});
