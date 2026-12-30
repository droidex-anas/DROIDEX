import test from 'node:test';
import assert from 'node:assert/strict';
import { nestChats } from './nestedChats.js';
import type { ChatOrganizationMap } from './sidebar.js';

const chat = (appSessionId: string, starter?: string) => ({
  appSessionId,
  cwd: '',
  ...(starter
    ? { startedBy: { by: 'chat' as const, appSessionId: starter, reportBack: true } }
    : {}),
});

function seats(sessions: ReturnType<typeof chat>[], organization: ChatOrganizationMap = {}) {
  const { rows, nested } = nestChats(sessions, {
    organization: (id) => organization[id],
    isFolderOpen: () => true,
  });
  return rows.map(({ appSessionId }) => [
    appSessionId,
    ...(nested.get(appSessionId) ?? []).map((under) => under.appSessionId),
  ]);
}

test('a chat sits under its starter, and what it started sits beside it', () => {
  const sessions = [chat('grandchild', 'child'), chat('child', 'lead'), chat('lead'), chat('own')];
  assert.deepEqual(seats(sessions), [['lead', 'grandchild', 'child'], ['own']]);
});

test("the user's choice beats the starter, and takes the chats under it along", () => {
  const sessions = [chat('lead'), chat('child', 'lead'), chat('grandchild', 'child'), chat('own')];
  assert.deepEqual(seats(sessions, { child: { nestedUnder: null } }), [
    ['lead'],
    ['child', 'grandchild'],
    ['own'],
  ]);
  assert.deepEqual(seats(sessions, { child: { nestedUnder: 'own' } }), [
    ['lead'],
    ['own', 'child', 'grandchild'],
  ]);
});

test('a chat whose parent is not listed falls back to its starter, or is an ordinary row', () => {
  const sessions = [chat('lead'), chat('child', 'lead'), chat('own'), chat('orphan', 'archived')];
  assert.deepEqual(
    seats(sessions, { child: { nestedUnder: 'gone' }, own: { nestedUnder: 'gone' } }),
    [['lead', 'child'], ['own'], ['orphan']],
  );
});

test('a chat whose parents lead back to it is an ordinary row', () => {
  const sessions = [chat('self', 'self'), chat('a', 'b'), chat('b'), chat('child', 'a')];
  assert.deepEqual(seats(sessions, { b: { nestedUnder: 'a' } }), [['self'], ['a', 'child'], ['b']]);
});

test('a chat stands alone when the row it would sit under is in a folder that is not open', () => {
  const sessions = [{ ...chat('lead'), cwd: '/closed' }, chat('child', 'lead')];
  const { rows } = nestChats(sessions, {
    organization: () => undefined,
    isFolderOpen: () => false,
  });
  assert.deepEqual(
    rows.map(({ appSessionId }) => appSessionId),
    ['lead', 'child'],
  );
});
