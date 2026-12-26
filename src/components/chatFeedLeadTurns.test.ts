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
    notify('n4'),
    failure('n4', 'Refused.'),
    // Stop can leave a call with no result at all.
    notify('n5'),
  ]);
  const live = groupTurns(turn, true, undefined, false, { foldLiveTurn: true });
  const settled = groupTurns(turn, false);
  assert.deepEqual(calls(settled), ['n2']);
  // The first update folds once the turn settles; an opened fold stays open.
  const fold = (items: FeedItem[]) => items.find((it) => it.type === 'worked')?.key;
  assert.notEqual(fold(live), undefined);
  assert.equal(fold(settled), fold(live));
});
