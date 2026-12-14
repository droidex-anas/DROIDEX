import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PrAutoFixWatch } from '@droidex/protocol';
import { initialState, reducer, StaticStoreProvider } from '../hooks/useStore';
import { adaptEvent } from '../hooks/storeEvents';
import { isServerEvent } from '../lib/bridgeWireValidation';
import { AutoFixPr } from './AutoFixPr';
import { ChatHeader } from './ChatHeader';

const pr = {
  number: 12,
  url: 'https://github.com/o/r/pull/12',
  title: 'Test',
  state: 'OPEN',
  isDraft: false,
  headRefName: 'branch',
};
const watch: PrAutoFixWatch = {
  appSessionId: 'chat',
  prNumber: 12,
  prUrl: pr.url,
  enabled: true,
  repoCwd: '/repo',
  status: 'watching',
  maxWakes: 5,
  wakesUsed: 1,
  lastCheckedAt: 1000,
};
test('watch snapshot, update and removal are routed only to the owning chat', () => {
  const apply = (state: typeof initialState, event: unknown) => {
    assert.ok(isServerEvent(event));
    const action = adaptEvent(event);
    assert.ok(action);
    return reducer(state, action);
  };
  const state = apply(initialState, { type: 'pr_autofix.snapshot', prAutoFixWatches: [watch] });
  assert.equal(state.prAutoFixWatches.chat?.wakesUsed, 1);
  const update = {
    type: 'pr_autofix.updated',
    appSessionId: 'chat',
    watch: { ...watch, wakesUsed: 2 },
  };
  assert.ok(!isServerEvent({ ...update, appSessionId: 'another' }));
  assert.ok(!isServerEvent({ ...update, watch: { ...watch, maxWakes: 11 } }));
  const next = apply(state, update);
  assert.equal(next.prAutoFixWatches.chat?.wakesUsed, 2);
  assert.deepEqual(apply(next, { ...update, watch: null }).prAutoFixWatches, {});
});
test('open PR chip and switch reflect live state, pause, reset affordance and closure', () => {
  function render(w?: PrAutoFixWatch, state = 'OPEN') {
    const props = { appSessionId: 'chat', pr: { ...pr, state } };
    const children = createElement(
      'div',
      null,
      createElement(ChatHeader, {
        ...props,
        title: 'Chat',
        live: false,
        leadPx: 0,
        trailPx: 0,
        tile: undefined,
      }),
      createElement(AutoFixPr, { ...props, surface: 'panel' }),
    );
    return renderToStaticMarkup(
      createElement(StaticStoreProvider, {
        state: { ...initialState, prAutoFixWatches: { chat: w } },
        dispatch: () => {},
        children,
      }),
    );
  }
  assert.match(render(), /Auto-fix PR: Off/);
  assert.match(render(watch), /aria-checked="true"/);
  assert.match(render({ ...watch, status: 'fixing' }), /Fixing/);
  const paused = render({ ...watch, status: 'paused', wakesUsed: 5 });
  assert.match(paused, /Paused \(5\/5\)/);
  assert.match(paused, /Resume/);
  assert.doesNotMatch(
    render({ ...watch, prState: 'MERGED', enabled: false, status: 'stopped' }, 'MERGED'),
    /Auto-fix PR/,
  );
  assert.match(
    render({ ...watch, prState: 'CLOSED', enabled: false, status: 'stopped' }),
    /Auto-fix PR: Off/,
  );
  assert.doesNotMatch(render(watch, 'CLOSED'), /Auto-fix PR/);
});
test("a chat's header follows its watch to another PR, unless the caller chose the PR", () => {
  const pr8 = { ...pr, number: 8, url: 'https://github.com/o/r/pull/8' };
  const header = (keepPr: boolean) =>
    renderToStaticMarkup(
      createElement(StaticStoreProvider, {
        state: { ...initialState, prAutoFixWatches: { chat: { ...watch, prState: 'OPEN' } } },
        dispatch: () => {},
        children: createElement(AutoFixPr, {
          appSessionId: 'chat',
          pr: pr8,
          surface: 'header',
          keepPr,
        }),
      }),
    );
  assert.match(header(false), /PR #12, Auto-fix PR: Watching/);
  const kept = header(true);
  assert.match(kept, /PR #8, Auto-fix PR: Off/);
  assert.doesNotMatch(kept, /#12/);
});
test("a chat link's owner casing still finds its lowercase watch", () => {
  const props = { appSessionId: 'chat', pr: { ...pr, url: 'https://github.com/O/R/pull/12' } };
  const markup = renderToStaticMarkup(
    createElement(StaticStoreProvider, {
      state: { ...initialState, prAutoFixWatches: { chat: watch } },
      dispatch: () => {},
      children: createElement(AutoFixPr, { ...props, surface: 'panel' }),
    }),
  );
  assert.match(markup, /aria-checked="true"/);
  assert.match(markup, /Watching CI &amp; comments/);
});
