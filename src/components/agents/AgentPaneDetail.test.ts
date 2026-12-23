import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TranscriptEvent } from '@droidex/protocol';
import { childSummary } from '../../test/childSummary';
import { AgentPaneDetail } from './AgentPaneDetail';
import { buildAgentRows } from './agentMonitorModel';

test('the pane detail renders only the selected child’s conversation through the chat feed', () => {
  const [detail] = buildAgentRows({
    agents: [childSummary('parent', 'child-a', { status: 'running', label: 'Worker 1' })],
    models: [],
    provider: 'droid',
    turnLive: true,
  });
  const childEvent = (id: string, extra: Partial<TranscriptEvent>): TranscriptEvent => ({
    id,
    appSessionId: 'parent',
    sourceSessionId: 'child-a',
    role: 'worker',
    kind: 'text',
    ts: 1_000,
    ...extra,
  });
  const html = renderToStaticMarkup(
    createElement(AgentPaneDetail, {
      row: detail,
      transcript: [
        childEvent('parent-reply', {
          sourceSessionId: 'primary',
          role: 'primary',
          text: 'parent-only',
        }),
        childEvent('task', { author: 'user', text: 'Check the browser changes' }),
        childEvent('thinking', { kind: 'thinking', text: 'Inspecting the preview lifecycle' }),
        childEvent('reply', { text: 'The child transcript is visible' }),
        childEvent('sibling', { sourceSessionId: 'child-b', text: 'sibling-only' }),
      ],
      transcriptMutation: undefined,
      toolActivity: { density: 'balanced', inlineDiffs: true },
      onBack: () => undefined,
      onOpenNested: () => undefined,
      onRetryHistory: () => undefined,
      onLoadEarlier: () => undefined,
      expanded: false,
      onToggleExpanded: () => undefined,
    }),
  );
  const text = html.replace(/<!--.*?-->/g, '');
  assert.ok(text.includes('Worker 1'));
  assert.ok(text.includes('Check the browser changes'));
  assert.ok(text.includes('The child transcript is visible'));
  assert.equal(text.includes('parent-only'), false);
  assert.equal(text.includes('sibling-only'), false);
});
