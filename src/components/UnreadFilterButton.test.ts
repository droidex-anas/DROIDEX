import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UnreadFilterButton } from './UnreadFilterButton';

const render = (unreadOnly: boolean, unreadCount: number) =>
  renderToStaticMarkup(
    createElement(UnreadFilterButton, { unreadOnly, unreadCount, onToggle: () => undefined }),
  );

test('the unread bell names its filter state and reads out the unread count', () => {
  const off = render(false, 12);
  assert.match(off, /aria-label="Show unread only, 12 unread"/);
  assert.match(off, /aria-pressed="false"/);
  assert.match(off, /bg-presence-blue/);

  const on = render(true, 0);
  assert.match(on, /aria-label="Show all sessions"/);
  assert.match(on, /aria-pressed="true"/);
  assert.doesNotMatch(on, /bg-presence-blue/);
});
