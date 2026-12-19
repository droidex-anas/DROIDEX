import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';
import { firstShownChat, readToStart, shownTranscripts, type ChatHistory } from './projectFeed';

const loaded: ChatHistory = { loaded: true, olderCursor: undefined };
const paged: ChatHistory = { loaded: true, olderCursor: 'c1' };
const notYet: ChatHistory = { loaded: false, olderCursor: undefined };

test('an earlier lead joins the feed only once the newer chat is read to its first message', () => {
  assert.equal(firstShownChat([loaded, loaded]), 0);
  assert.equal(firstShownChat([loaded, paged]), 1);
  assert.equal(firstShownChat([loaded, loaded, paged]), 2);
  assert.equal(firstShownChat([loaded, paged, loaded]), 1);
});

test('a newer chat whose first page has not arrived keeps the earlier lead out, unless the feed saw it open', () => {
  assert.equal(readToStart(notYet), false);
  assert.equal(firstShownChat([loaded, notYet]), 1);
  assert.equal(firstShownChat([loaded, { ...notYet, opened: true }]), 0);
  assert.equal(firstShownChat([loaded, { ...paged, opened: true }]), 1);
});

test("an earlier lead's transcript counts only once the feed shows it", () => {
  const said = (appSessionId: string): TranscriptEvent[] => [
    { id: appSessionId, appSessionId, role: 'primary', kind: 'text', text: 'Hi', ts: 1 },
  ];
  const transcripts = { old: said('old'), new: said('new') };
  const chats = [{ appSessionId: 'old' }, { appSessionId: 'new' }];
  const paging = { transcripts, historyLoaded: { new: true }, historyCursor: { new: 'c1' } };
  assert.deepEqual(Object.keys(shownTranscripts(paging, chats)), ['new']);
  const read = { transcripts, historyLoaded: { new: true }, historyCursor: {} };
  assert.deepEqual(Object.keys(shownTranscripts(read, chats)), ['old', 'new']);
});

test('a single chat is always shown', () => {
  assert.equal(firstShownChat([notYet]), 0);
  assert.equal(firstShownChat([]), 0);
});
