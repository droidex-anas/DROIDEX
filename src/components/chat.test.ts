import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FeedItemView } from './chat';
import { WebFetchBody } from './transcript/webCardBodies';
import { MessageFeed } from './MessageFeed';
import { sameFeedEvents, buildFeed, type FeedItem } from './chatFeed';
import { groupTurns } from './chatFeedTurns';
import { projectTranscriptFor } from '../features/projects/projectTranscript';
import { ProjectTranscript } from './transcript/projectTranscript';
import {
  createDiffDisclosure,
  mountNextRevealedDiffCards,
  nextDiffCardCount,
  reopenDiffDisclosure,
  revealNextDiffCards,
} from '../lib/diff';
import type { TranscriptEvent } from '@droidex/protocol';

let seq = 0;
function ev(extra: Partial<TranscriptEvent>): TranscriptEvent {
  return {
    id: `e${seq++}`,
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: seq,
    kind: 'text',
    ...extra,
  } as TranscriptEvent;
}

const userMsg = (text: string) => ev({ kind: 'text', author: 'user', text });
const asst = (text: string) => ev({ kind: 'text', text });
const todo = (todos: string) =>
  ev({ kind: 'tool_call', toolName: 'TodoWrite', toolArgs: { todos } });
const grep = () => ev({ kind: 'tool_call', toolName: 'Grep', toolArgs: { pattern: 'x' } });

// Find all top-level assistant chat messages (non-user) in a grouped feed.
function topLevelAnswers(items: FeedItem[]): string[] {
  return items
    .filter((it): it is Extract<FeedItem, { type: 'message' }> => it.type === 'message')
    .filter((it) => it.event.author !== 'user')
    .map((it) => it.event.text ?? '');
}

// ── #14: spec mode must not capture normal chat responses ──

test('#14 a spec only suppresses the assistant message that is exactly the spec text', () => {
  const spec = '# Specification\n\nThe one and only spec body';
  const normal = renderToStaticMarkup(
    createElement(MessageFeed, {
      events: [userMsg('hi'), asst('a perfectly normal answer')],
      pending: false,
      specContent: spec,
    }),
  );
  // The normal answer is NOT swallowed by the spec surface just because spec
  // content is present (the old blanket spec-draft suppression bug).
  assert.ok(normal.includes('a perfectly normal answer'));

  const html = renderToStaticMarkup(
    createElement(MessageFeed, {
      events: [userMsg('hi'), asst(spec)],
      pending: false,
      specContent: spec,
    }),
  );
  // The pinned spec card is present (its title renders)...
  assert.ok(html.includes('Specification'));
  // ...and the identical assistant message is suppressed from the chat stream,
  // so the spec body is not duplicated as a normal chat row (the card body is
  // collapsed by default, hence absent here).
  const occurrences = html.split('The one and only spec body').length - 1;
  assert.equal(occurrences, 0);
  assert.doesNotMatch(html, /Worked/);
});

test('#19/#14 a spec fragment split by reconciliation is not merged into prose', () => {
  // prose -> TodoWrite reconciliation -> exact spec text. The #19 merge must NOT
  // fold the spec fragment into the prose, or the merged row would no longer
  // match the spec exactly and FeedItemView would render the spec body twice.
  const spec = '# Specification\n\nThe sole spec body line';
  const events = [
    userMsg('draft the spec'),
    asst('Here is the plan.'),
    todo('1. [completed] x'),
    asst(spec),
  ];
  const grouped = groupTurns(buildFeed(events), false, spec);
  // The spec fragment is never concatenated onto the prose (an exact-match
  // fragment is suppressible; a merged row would render the spec body twice).
  assert.deepEqual(topLevelAnswers(grouped), ['Here is the plan.']);
  const html = renderToStaticMarkup(
    createElement(MessageFeed, { events, pending: false, specContent: spec }),
  );
  assert.ok(html.includes('Here is the plan.'));
  assert.equal(html.split('The sole spec body line').length - 1, 0);
});

test('live thinking stays collapsed until the user opens it', () => {
  const events = [
    userMsg('inspect this'),
    ev({ kind: 'thinking', text: 'private live reasoning detail' }),
  ];
  const html = renderToStaticMarkup(createElement(MessageFeed, { events, pending: true }));

  assert.ok(html.includes('Thinking'));
  assert.equal(html.includes('private live reasoning detail'), false);
});

test('diff disclosure grows and remounts in bounded commits, preserving reveal progress', () => {
  assert.equal(nextDiffCardCount(50, 500), 100);
  assert.equal(nextDiffCardCount(100, 125), 125);
  assert.equal(nextDiffCardCount(125, 125), 125);

  let disclosure = createDiffDisclosure(500);
  for (let count = 50; count < 200; count += 50) {
    disclosure = revealNextDiffCards(disclosure, 500);
    disclosure = mountNextRevealedDiffCards(disclosure, 500);
  }
  assert.deepEqual(disclosure, { revealedCount: 200, mountedCount: 200 });

  disclosure = reopenDiffDisclosure(disclosure, 500);
  assert.deepEqual(disclosure, { revealedCount: 200, mountedCount: 50 });

  for (let count = 50; count < 200; count += 50) {
    disclosure = mountNextRevealedDiffCards(disclosure, 500);
    assert.equal(disclosure.mountedCount, count + 50);
    assert.equal(disclosure.revealedCount, 200);
  }
});

test('an untrusted fetched page never loads remote images or renders an svg fence as markup', () => {
  const fetched = (body: string) =>
    renderToStaticMarkup(
      createElement(WebFetchBody, {
        error: false,
        body,
        url: 'https://example.com/private-topic',
        title: 'Page',
      }),
    );
  // The source row draws a local icon, never a remote favicon request.
  assert.doesNotMatch(fetched('A useful page body'), /<img|google\.com/);

  // Regression: ```svg blocks must render as plain code, never through
  // SvgCodeBlock's unsanitized dangerouslySetInnerHTML.
  const svg = fetched(
    `${'Intro text. '.repeat(30)}\n\n\`\`\`svg\n<svg onload="alert(1)"><rect width="10" height="10"/></svg>\n\`\`\`\n`,
  );
  assert.equal(svg.includes('<svg onload'), false);
  // The fence survives only as escaped text inside a plain code card.
  assert.ok(svg.includes('&lt;svg'));

  const images = fetched(
    `${'Intro text. '.repeat(30)}\n\n![tracking](https://tracker.example/pixel.png)\n![local](/tmp/private.png)`,
  );
  assert.equal(images.includes('<img'), false);
  assert.equal(images.includes('rel="preload"'), false);
});

test('sameFeedEvents compares grouped rows by their nested events, not object identity', () => {
  // Tool runs compare by underlying event refs.
  const a = grep();
  const b = grep();
  const g1 = buildFeed([a, b]).find((it) => it.type === 'tools');
  const g2 = buildFeed([a, b]).find((it) => it.type === 'tools');
  assert.ok(g1 && g2);
  assert.equal(sameFeedEvents(g1!, g2!), true);
  // A different second tool event breaks the run's identity.
  const g3 = buildFeed([a, grep()]).find((it) => it.type === 'tools');
  assert.ok(g3);
  assert.equal(sameFeedEvents(g1!, g3!), false);

  // Worked groups compare by nested items; they carry no event of their own.
  const done = asst('done');
  const worked = (tool: TranscriptEvent) =>
    groupTurns(buildFeed([userMsg('go'), tool, done]), false).find((it) => it.type === 'worked');
  const first = worked(a);
  const second = worked(a);
  const other = worked(grep());
  assert.ok(first && second && other);
  assert.equal(sameFeedEvents(first, second), true);
  assert.equal(sameFeedEvents(first, other), false);

  // A turn's changes summary compares by captured file values.
  const changes = (added: number): FeedItem => ({
    type: 'turnChanges',
    key: 'changes:1',
    tailEventId: 't1',
    files: [{ path: 'a.ts', verb: 'edit', ops: [], added, removed: 0 }],
  });
  assert.equal(sameFeedEvents(changes(1), changes(1)), true);
  assert.equal(sameFeedEvents(changes(1), changes(2)), false);
});

test('a Project update failure stays readable until its retry posts', () => {
  const project = projectTranscriptFor({
    id: 'p',
    name: 'Parser',
    goal: 'Write a parser report',
    cwd: '/repo',
    folder: '/projects/p',
    lead: { provider: 'droid' },
    tasks: [],
    waiting: [],
    createdAt: 1,
    updatedAt: 1,
  });
  const update = (toolUseId: string) =>
    ev({
      kind: 'tool_call',
      toolName: 'mcp__droidex-project__notify_user',
      toolUseId,
      toolArgs: { text: 'The report is ready.' },
    });
  const first = update('first');
  const failed = ev({
    kind: 'tool_result',
    toolUseId: 'first',
    isError: true,
    text: 'text: The update was too long.',
  });
  const attempt = [first, failed];
  const failedRow = renderToStaticMarkup(
    createElement(
      ProjectTranscript.Provider,
      { value: project },
      createElement(FeedItemView, {
        item: { type: 'tools', key: 'update', events: attempt },
        live: false,
      }),
    ),
  );
  assert.match(failedRow, /Didn&#x27;t post an update — The update was too long\./);

  const retry = [update('retry'), ev({ kind: 'tool_result', toolUseId: 'retry', text: 'Posted.' })];
  const turn = groupTurns(buildFeed([...attempt, ...retry]), false, undefined, false, { project });
  assert.deepEqual(turn, [{ type: 'tools', key: first.id, events: retry }]);
});
