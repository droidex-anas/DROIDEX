import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionSummary } from '../test/sessionSummary';
import { foldedStatus, nestChats } from './nestedChats';

const chat = (id: string, starter?: string) =>
  sessionSummary(
    id,
    starter ? { startedBy: { by: 'chat', appSessionId: starter, reportBack: true } } : {},
  );

function seats(sessions: ReturnType<typeof chat>[], takenOut: string[] = []) {
  const { rows, nested } = nestChats(sessions, ({ appSessionId }) =>
    takenOut.includes(appSessionId),
  );
  return rows.map(({ appSessionId }) => [
    appSessionId,
    ...(nested.get(appSessionId) ?? []).map((under) => under.appSessionId),
  ]);
}

test('a chat sits under its starter, and what it started sits beside it', () => {
  const sessions = [chat('grandchild', 'child'), chat('child', 'lead'), chat('lead'), chat('own')];
  assert.deepEqual(seats(sessions), [['lead', 'grandchild', 'child'], ['own']]);
});

test('a chat taken out is a row that keeps the chats it started', () => {
  const sessions = [chat('lead'), chat('child', 'lead'), chat('grandchild', 'child')];
  assert.deepEqual(seats(sessions, ['child']), [['lead'], ['child', 'grandchild']]);
});

test('a chat whose starter is not listed is an ordinary row', () => {
  assert.deepEqual(seats([chat('child', 'archived')]), [['child']]);
});

test('a chat stands alone when the row it would sit under does', () => {
  const sessions = [chat('lead'), chat('child', 'lead'), chat('grandchild', 'child')];
  const { rows } = nestChats(sessions, (_, row) => row.appSessionId === 'lead');
  assert.deepEqual(
    rows.map(({ appSessionId }) => appSessionId),
    ['lead', 'child'],
  );
});

test('a folded row shows what needs the user before what is working or done', () => {
  assert.equal(foldedStatus(['ready', 'working', 'failed', 'review']), 'failed');
  assert.equal(foldedStatus(['working', 'failed', 'approval']), 'approval');
  assert.equal(foldedStatus(['review', 'working']), 'working');
  assert.equal(foldedStatus(['ready', 'settled']), undefined);
});
