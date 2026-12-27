import assert from 'node:assert/strict';
import test from 'node:test';
import { firstShownChat, readToStart, type ChatHistory } from './projectFeed';

const loaded: ChatHistory = { loaded: true, olderCursor: undefined };
const paged: ChatHistory = { loaded: true, olderCursor: 'c1' };
const notYet: ChatHistory = { loaded: false, olderCursor: undefined };

test('a newer chat whose first page has not arrived keeps the earlier lead out, unless the feed saw it open', () => {
  assert.equal(readToStart(notYet), false);
  assert.equal(firstShownChat([loaded, notYet]), 1);
  assert.equal(firstShownChat([loaded, { ...notYet, opened: true }]), 0);
  assert.equal(firstShownChat([loaded, { ...paged, opened: true }]), 1);
});
