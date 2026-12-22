import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PrWatch } from '@droidex/protocol';
import { initialState, StaticStoreProvider } from '../hooks/useStore';
import { AutoFixPr } from './AutoFixPr';

// GitHub's link keeps the owner's casing; a watch's URL is canonical.
const url = 'https://github.com/Org/Repo/pull/12';
const prUrl = url.toLowerCase();

function render(autoFix?: Partial<NonNullable<PrWatch['autoFix']>>, state = 'OPEN') {
  const fix = { appSessionId: 'chat', status: 'watching', maxWakes: 5, wakesUsed: 1 } as const;
  const watch: PrWatch = {
    prUrl,
    prNumber: 12,
    chats: ['chat'],
    autoFix: autoFix && { ...fix, ...autoFix },
  };
  return renderToStaticMarkup(
    createElement(StaticStoreProvider, {
      state: { ...initialState, prWatches: { [prUrl]: watch } },
      dispatch: () => {},
      children: createElement(AutoFixPr, {
        appSessionId: 'chat',
        pr: { url, number: 12, state },
        surface: 'card',
      }),
    }),
  );
}

test('the one Auto-fix switch says what it is doing, and never fails silently', () => {
  assert.match(render(), /aria-checked="false"/);
  assert.match(render({}), /Watching checks and review comments[^]*aria-checked="true"/);
  assert.match(render({ status: 'settling' }), /Waiting for checks and reviewers to finish/);
  assert.match(render({ error: 'Open the chat to continue.' }), /Open the chat to continue\./);
  const paused = render({ status: 'paused', pausedReason: 'Paused after 5 tries' });
  assert.match(paused, /Paused after 5 tries/);
  assert.match(paused, /Resume/);
  // One chat fixes a PR at a time, and a one-time report is not Auto-fix.
  assert.match(render({ appSessionId: 'other' }), /On in another chat[^]*aria-checked="false"/);
  assert.match(render({ once: true }), /Reports when checks finish[^]*aria-checked="false"/);
  assert.equal(render({}, 'MERGED'), '');
});
