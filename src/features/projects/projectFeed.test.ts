import assert from 'node:assert/strict';
import test from 'node:test';
import { firstShownChat, readToStart, type ChatHistory } from './projectFeed';

const loaded: ChatHistory = { loaded: true, olderCursor: undefined };
const paged: ChatHistory = { loaded: true, olderCursor: 'c1' };
const notYet: ChatHistory = { loaded: false, olderCursor: undefined };

test('an earlier lead joins the feed only once the newer chat is read to its first message', () => {
  assert.equal(firstShownChat([loaded, loaded]), 0);
  assert.equal(firstShownChat([loaded, paged]), 1);
  assert.equal(firstShownChat([loaded, loaded, paged]), 2);
  assert.equal(firstShownChat([loaded, paged, loaded]), 1);
});

test('a newer chat whose first page has not arrived keeps the earlier lead out', () => {
  assert.equal(readToStart(notYet), false);
  assert.equal(firstShownChat([loaded, notYet]), 1);
});

test('a single chat is always shown', () => {
  assert.equal(firstShownChat([notYet]), 0);
  assert.equal(firstShownChat([]), 0);
});
