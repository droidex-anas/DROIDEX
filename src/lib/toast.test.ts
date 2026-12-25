import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closeToast,
  dismissChatCards,
  dismissToast,
  pushChatCard,
  pushToast,
  setStandingToast,
  subscribeToasts,
} from './toast';

test('subscribers see pushes and targeted dismissals until they unsubscribe', () => {
  const snapshots: { id: number; message: string; variant: string; ttl: number }[][] = [];
  const unsubscribe = subscribeToasts((toasts) => {
    snapshots.push(toasts);
  });
  assert.deepEqual(snapshots, [[]]);

  const first = pushToast('Opened VS Code', 'success', 0);
  const second = pushToast('two', 'error', 0);
  assert.deepEqual(snapshots.at(-1), [
    { id: first, message: 'Opened VS Code', variant: 'success', ttl: 0 },
    { id: second, message: 'two', variant: 'error', ttl: 0 },
  ]);

  dismissToast(first);
  assert.deepEqual(
    snapshots.at(-1)?.map((toast) => toast.id),
    [second],
  );

  unsubscribe();
  pushToast('ignored', 'info', 0);
  assert.equal(snapshots.length, 4);
});

test('a standing toast changes in place, and stays closed until its state changes', () => {
  let shown: { id: number; message: string }[] = [];
  let closed = 0;
  const unsubscribe = subscribeToasts((toasts) => {
    shown = toasts.filter((toast) => toast.message.startsWith('Runtime'));
  });
  const restarting = { message: 'Runtime restarting', variant: 'loading' } as const;
  const stopped = {
    message: 'Runtime stopped',
    variant: 'warning',
    onClose: () => closed++,
  } as const;

  const first = setStandingToast(null, restarting);
  const second = setStandingToast(first, stopped);
  assert.equal(second, first);
  assert.deepEqual(
    shown.map((toast) => toast.message),
    ['Runtime stopped'],
  );

  assert.ok(second !== null);
  closeToast(second);
  assert.equal(closed, 1);
  assert.deepEqual(shown, []);

  const third = setStandingToast(second, restarting);
  assert.equal(shown.length, 1);
  assert.equal(setStandingToast(third, null), null);
  assert.deepEqual(shown, []);
  assert.equal(closed, 1);
  unsubscribe();
});

test('more news from a chat changes its card in place, and a card that waits for you stays', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let cards: { id: number; body?: string }[] = [];
  t.after(
    subscribeToasts((toasts) => {
      cards = toasts.flatMap(({ id, chat }) => (chat ? [{ id, body: chat.body }] : []));
    }),
  );
  const news = { appSessionId: 'c1', from: { provider: 'droid' }, open: () => {} } as const;

  pushChatCard('Chat', { ...news, body: 'On it.' });
  const [{ id }] = cards;
  pushChatCard('Chat', { ...news, body: 'Merge it?', status: 'input' });
  assert.deepEqual(cards, [{ id, body: 'Merge it?' }]);
  t.mock.timers.tick(60_000);
  assert.deepEqual(cards, [{ id, body: 'Merge it?' }]);

  dismissChatCards(({ appSessionId }) => appSessionId === 'c1');
  assert.deepEqual(cards, []);
});
