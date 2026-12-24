import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { SidebarSessionList, type SidebarSessionListProps } from './SidebarSessionList.js';
import { SIDEBAR_VISIBLE_SESSION_LIMIT } from '../lib/workspaces.js';
import type { SessionSummary } from '@droidex/protocol';

function session(appSessionId: string, updatedAt: number): SessionSummary {
  return {
    appSessionId,
    providerSessionId: appSessionId,
    provider: 'droid',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: appSessionId,
    goal: appSessionId,
    cwd: '/repo/app',
    workspaceKind: 'folder',
    autonomy: 'low',
    phase: 'paused',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: updatedAt,
    updatedAt,
  };
}

function render(overrides: Partial<SidebarSessionListProps> = {}): string {
  return renderToStaticMarkup(
    createElement(SidebarSessionList, {
      sessions: [],
      visibleCount: SIDEBAR_VISIBLE_SESSION_LIMIT,
      activeAppSessionId: null,
      renderRow: (item) => createElement('div', { key: item.appSessionId }, item.appSessionId),
      onShowMore: () => undefined,
      onShowLess: () => undefined,
      ...overrides,
    }),
  );
}

const eight = Array.from({ length: 8 }, (_, index) => session(`s-${String(index)}`, index));

test('the list pages to the visible count, offers more, and collapses again', () => {
  const html = render({ sessions: eight });

  assert.ok(html.includes('s-4'));
  assert.ok(!html.includes('s-5'));
  assert.ok(html.includes('Show more'));
  assert.ok(!html.includes('Show less'));

  const expanded = render({ sessions: eight, visibleCount: 10 });
  assert.ok(expanded.includes('s-7'));
  assert.ok(!expanded.includes('Show more'));
  assert.ok(expanded.includes('Show less'));
});

test('the active session stays visible below the paged window', () => {
  const html = render({ sessions: eight, activeAppSessionId: 's-7' });

  assert.ok(html.includes('s-7'));
  assert.ok(!html.includes('s-6'));
});
