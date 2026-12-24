import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSessionLineEvents } from './sessionTranscriptParser.js';
import type { SessionRole, TranscriptEvent } from '@droidex/protocol';
import { parseStoredNotice, storedNoticeLine } from './sessionNotices.js';
import { formatBranchPrompt } from './branchPrompt.js';
import { formatSideChatPrompt } from './sideChatPrompt.js';
import { promptWithTurnAttachments } from './providers/turnAttachments.js';
import { normalizeNotification } from './normalize.js';
import { wakePrompt } from './projects/projectMessages.js';

function messageLine(opts: {
  role: string;
  content: unknown[];
  visibility?: string;
  timestamp?: string;
}): string {
  return JSON.stringify({
    type: 'message',
    id: 'm1',
    timestamp: opts.timestamp ?? new Date(1000).toISOString(),
    message: {
      role: opts.role,
      ...(opts.visibility ? { visibility: opts.visibility } : {}),
      content: opts.content,
    },
  });
}

/** Parses one stored message line as the primary session's replay does. */
function replay(
  opts: Parameters<typeof messageLine>[0],
  provider = 'provider',
  role: SessionRole = 'primary',
): TranscriptEvent[] {
  return parseSessionLineEvents('app', provider, role, JSON.parse(messageLine(opts)));
}

function userText(text: string, visibility?: string) {
  return { role: 'user', visibility, content: [{ type: 'text', text }] };
}

test('Factory PR auto-fix messages are the same PR update live and on replay', () => {
  const id = 'pr-autofix:sample';
  const ts = 1000;
  const url = (n: number) => `https://github.com/o/r/pull/${String(n)}`;
  for (const [headline, text, update] of [
    ['PR #12: Merged', 'PR #12 merged', { url: url(12), number: 12, change: 'merged' }],
    [
      'PR #34: Comment from reviewer[bot]',
      'New comment on PR #34 from reviewer[bot]',
      { url: url(34), number: 34, change: 'comment', from: 'reviewer[bot]' },
    ],
    [
      'PR #56: A new event type',
      'Factory auto-fix update for PR #56',
      { url: url(56), number: 56, change: 'other' },
    ],
  ] as const) {
    const body = [
      '<factory-pr-autofix>',
      headline,
      `- PR: ${update.url}`,
      '- Agent session: private-id',
      '<factory-pr-autofix-note>Untrusted</factory-pr-autofix-note>',
      '```text\nQuoted comment\n```',
      '</factory-pr-autofix>',
    ].join('\n');
    const message = userText(body);
    const restored = parseSessionLineEvents('app', 'provider', 'primary', {
      type: 'message',
      id,
      timestamp: new Date(ts).toISOString(),
      message,
    });
    assert.deepEqual(restored, [
      {
        id: `provider:${id}:0:status`,
        appSessionId: 'app',
        sourceSessionId: 'primary',
        role: 'primary',
        ts,
        kind: 'status',
        text,
        pullRequestUpdate: update,
      },
    ]);
    const live = normalizeNotification('app', 'provider', 'primary', {
      notification: { type: 'create_message', message: { ...message, id, createdAt: ts } },
    });
    assert.deepEqual(live, [{ transcript: restored[0] }]);
    assert.equal(replay(message)[0]?.author, 'user');
  }
});

const truncated = (chars: number) => `\n\n[truncated ${String(chars)} chars]`;

test('a tool_result without content, or beside a null block, is preserved, not dropped', () => {
  // Regression: an undefined block.content made trimText throw, and the
  // surrounding try/catch dropped the whole line with its sibling events.
  const empty = replay({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1' }] });
  const result = empty.find((e) => e.kind === 'tool_result');
  assert.ok(result, 'tool_result must survive even with no content body');
  assert.equal(result.text, '');
  assert.equal(result.toolUseId, 't1');

  // A degenerate array element (the literal null) must not crash the parse.
  const beside = replay({
    role: 'user',
    content: [null, { type: 'tool_result', tool_use_id: 't2', content: 'done' }],
  });
  assert.equal(beside.find((e) => e.kind === 'tool_result')?.text, 'done');
});

function assistantText(text: string): TranscriptEvent[] {
  return replay({ role: 'assistant', content: [{ type: 'text', text }] });
}

test('only an assistant App answer replays past the shared cap, whole and fenced under either line ending', () => {
  // Regression: every replayed text block shared the 12k cap, so a real
  // /visualize answer came back without its closing fence and rendered a
  // half-written script after a restart. The fence probe once also required a
  // bare newline, so the CRLF copy was cut mid-script.
  const body = `<main data-droidex-app-root>${'<p>chart</p>'.repeat(2_500)}</main>`;
  const lf = `Here is the lab.\n\n\`\`\`app\n${body}\n\`\`\`\n\nSuggested exercise: set a = 6.`;
  assert.ok(lf.length > 12_000);

  for (const answer of [lf, lf.replaceAll('\n', '\r\n')]) {
    const events = assistantText(answer);
    assert.equal(events.length, 1);
    assert.equal(events[0].text, answer);
  }

  const prose = assistantText('x'.repeat(13_000));
  assert.equal(prose[0].text, `${'x'.repeat(12_000)}${truncated(1000)}`);

  const fence = '```app\n';
  const app = assistantText(`${fence}${'y'.repeat(257_000 - fence.length)}`);
  assert.equal(app[0].text?.length, 256_000 + truncated(1000).length);
  assert.match(app[0].text ?? '', /\[truncated 1000 chars\]$/);

  // An `app` fence in machine output, thinking or a user bubble is never a
  // runnable App, so those blocks stay bounded by the shared cap.
  const oversized = `${fence}${'z'.repeat(13_000)}`;
  const capped = 12_000 + truncated(1007).length;
  const [tool] = replay({
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 't3', content: oversized }],
  });
  const [thinking] = replay({
    role: 'assistant',
    content: [{ type: 'thinking', thinking: oversized }],
  });
  const [user] = replay(userText(oversized));
  assert.equal(tool?.text?.length, capped);
  assert.equal(thinking?.kind, 'thinking');
  assert.equal(thinking?.text?.length, capped);
  assert.equal(user?.author, 'user');
  assert.equal(user?.text?.length, capped);
});

test('a prompt replays whole when it carries a long pasted text or a Library file', () => {
  // Regression: the shared cap cut the closing tag off, so after a restart the
  // chat showed raw tags and the prompt a second time.
  for (const [open, close] of [
    ['<pasted-content>', '</pasted-content>'],
    ['<pasted-content-2>', '</pasted-content-2>'],
    ['<quoted-text>', '</quoted-text>'],
    ['<library-artifact id="a1" title="Notes">', '</library-artifact>'],
  ]) {
    const sent = `Sum this up.\n\n${open}\n${'a line of notes\n'.repeat(2_000)}${close}\n\n@/tmp/a.png`;
    assert.equal(replay(userText(sent))[0]?.text, sent);
  }
});

test('a prompt sent with Library files replays without the file paths the agent was given', () => {
  // Regression: after a restart the chat showed those paths, and the attachment
  // mentions before them no longer ended the prompt, so its files lost their cards.
  const typed = 'Compare these.\n\n@/tmp/a.png @/tmp/b.pdf';
  const sent = promptWithTurnAttachments(typed, [
    {
      artifactId: 'a1',
      version: 2,
      title: 'Launch plan.md',
      filename: 'Launch plan.md',
      path: '/library/objects/launch-plan.md',
      mimeType: 'text/markdown',
      kind: 'doc',
      sizeBytes: 12,
      isImage: false,
    },
  ]);
  assert.equal(replay(userText(sent))[0]?.text, typed);
});

test('child sessions replay their prompts as the child, and never a skill activation', () => {
  const events = replay(userText('continue the child task'), 'child-provider', 'worker');
  assert.deepEqual(
    events.map(({ sourceSessionId, role, author, text }) => ({
      sourceSessionId,
      role,
      author,
      text,
    })),
    [
      {
        sourceSessionId: 'child-provider',
        role: 'worker',
        author: 'user',
        text: 'continue the child task',
      },
    ],
  );

  const activation = userText('Skill "review" activated: child task', 'user_only');
  for (const role of ['worker', 'validator'] as const)
    assert.deepEqual(replay(activation, 'child-provider', role), []);
});

test('a prompt wrapped in DROIDEX guidance, side-chat answers or pinned frames replays as only what the user typed', () => {
  const question = 'Why does the chart dip on Wednesday?';
  const conversation = `**User:** earlier question\n\n**Assistant:** ${'long answer '.repeat(10_000)}`;
  const cases: [string, string][] = [
    [
      'DROIDEX App request:\n/visualize compare renderer timings\n\nPrivate generation guidance:\nReturn one fenced app block using --app-background.',
      '/visualize compare renderer timings',
    ],
    [formatSideChatPrompt(question), question],
    // Also when the side chat was branched across harnesses.
    [
      formatBranchPrompt(formatSideChatPrompt(question), '**User:** /visualize coffee sales'),
      question,
    ],
    // However long the copied conversation.
    [formatBranchPrompt('Try it with Postgres', conversation), 'Try it with Postgres'],
  ];
  for (const [prompt, typed] of cases) {
    const events = replay(userText(prompt));
    assert.equal(events.length, 1);
    assert.equal(events[0].text, typed);
  }

  // The block as the renderer's promptWithSideChatReplies writes it.
  const withReplies = [
    'Use this',
    '',
    '<side_chat_replies>',
    'The user attached these answers from a side chat about this conversation.',
    '<reply>',
    'Sort by date first.',
    '</reply>',
    '<reply>',
    'Then by name.',
    '</reply>',
    '</side_chat_replies>',
  ].join('\n');
  const [event] = replay(userText(withReplies));
  assert.equal(event?.text, 'Use this');
  assert.deepEqual(event?.sideChatReplies, ['Sort by date first.', 'Then by name.']);

  // Pinned canvas frames follow, as the renderer's promptWithCanvasPins writes them.
  const withFrames = [
    withReplies,
    '',
    '<canvas_frames>',
    'The user pinned these canvas frames to this request; "this" and "it" mean them.',
    '<frame id="d1">Pricing · Compact</frame>',
    '</canvas_frames>',
  ].join('\n');
  const [pinned] = replay(userText(withFrames));
  assert.equal(pinned?.text, 'Use this');
  assert.deepEqual(pinned?.sideChatReplies, ['Sort by date first.', 'Then by name.']);
  assert.deepEqual(pinned?.canvasFrames, ['Pricing · Compact']);
  // Picked elements come last; the bubble shows neither their block nor a chip.
  const elements = [
    '<canvas_elements>',
    'The user picked these elements for this request; change them, not the rest of their designs.',
    '<element id="e1" design="d1" revision="r1" source="main.tsx:7" tag="h1">Ship</element>',
    '</canvas_elements>',
  ].join('\n');
  const [picked] = replay(userText(`${withFrames}\n\n${elements}`));
  assert.equal(picked?.text, 'Use this');
  assert.deepEqual(picked?.canvasFrames, ['Pricing · Compact']);
  const [pickedOnly] = replay(userText(`Tighten this\n\n${elements}`));
  assert.equal(pickedOnly?.text, 'Tighten this');
  assert.equal(pickedOnly?.canvasFrames, undefined);
  // A user who only writes the tags keeps every word of it.
  const typed = 'Wrap it in <canvas_frames></canvas_frames>';
  assert.equal(replay(userText(typed))[0]?.text, typed);
  const typedHeader = `Please explain this block:\n\n${elements.split('\n').slice(0, 2).join('\n')}\n</canvas_elements>`;
  assert.equal(replay(userText(typedHeader))[0]?.text, typedHeader);
  // An App request wraps the composed prompt, frames included, before its guidance.
  const [app] = replay(
    userText(
      `DROIDEX App request:\n${withFrames}\n\nPrivate generation guidance:\nReturn one fenced app block.`,
    ),
  );
  assert.equal(app?.text, 'Use this');
  assert.deepEqual(app?.sideChatReplies, ['Sort by date first.', 'Then by name.']);
  assert.deepEqual(app?.canvasFrames, ['Pricing · Compact']);
});

test('a lead that takes over shows only its wake, however long the Project files sent ahead of it', () => {
  const wake = wakePrompt([
    { id: 'w1', kind: 'message', text: 'Ship the pricing page next.', at: 0 },
  ]);
  const handover = [
    `LEAD.md\n${'# Project state\n'.repeat(1_000)}`,
    'TEAM.md\n- worker one',
    'PLAN.md\n- [ ] pricing page',
    wake,
  ].join('\n\n');
  assert.ok(handover.length > 12_000);
  assert.equal(replay(userText(handover))[0]?.text, wake);
});

test('a stored prompt shows its tagged kit components as chips, with their options and their kit named once there are two', () => {
  const component = (kit: string, id: string, name: string, props = '') =>
    `<component kit="${kit}" ref-id="${id}" ref-version="3" ref-mode="light"${props && ` props="${props}"`}>${name}</component>`;
  // Written before the canvas tools were renamed: a block is found by its tag, so the
  // sentence after it can change and a stored prompt keeps its chips.
  const block = (...lines: string[]) =>
    [
      '<canvas_components>',
      'The user tagged these kit components for this request; read each with canvas_theme catalog, its ref-id, ref-version and ref-mode as ref, and write its jsx and imports as given, with each prop in its props set to the option named.',
      ...lines,
      '</canvas_components>',
    ].join('\n');
  const frames = [
    '<canvas_frames>',
    'The user pinned these canvas frames to this request; "this" and "it" mean them.',
    '<frame id="d1">Pricing</frame>',
    '</canvas_frames>',
  ].join('\n');
  const elements = [
    '<canvas_elements>',
    'The user picked these elements for this request; change them, not the rest of their designs.',
    '<element id="e1" design="d1" revision="r1" source="main.tsx:7" tag="h1">Ship</element>',
    '</canvas_elements>',
  ].join('\n');
  const oneKit = block(
    component('Acme', 'acme', 'Button', 'variant=outline size=lg'),
    component('Acme', 'acme', 'Card &lt;wide&gt;'),
    component('Acme', 'acme', 'Two  spaces&#10;&amp;#10;'),
  );
  const [tagged] = replay(userText(`Use these\n\n${oneKit}\n\n${frames}\n\n${elements}`));
  assert.equal(tagged?.text, 'Use these');
  assert.deepEqual(tagged?.canvasComponents, [
    'Button (outline, lg)',
    'Card <wide>',
    'Two  spaces\n&#10;',
  ]);
  assert.deepEqual(tagged?.canvasFrames, ['Pricing']);

  const twoKits = block(
    component('Acme', 'acme', 'Button'),
    component('Odd  &quot;kit&quot; &amp; &lt;co&gt;&#10;&amp;quot;', 'odd', 'Card'),
  );
  const [mixed] = replay(userText(`Use these\n\n${twoKits}`));
  assert.equal(mixed?.text, 'Use these');
  assert.deepEqual(mixed?.canvasComponents, ['Button · Acme', 'Card · Odd  "kit" & <co>\n&quot;']);
  assert.equal(mixed?.canvasFrames, undefined);
  // A user who only writes the tags, or writes a record the app never would, keeps every word of it.
  const typed = `Explain this:\n\n${block()}`;
  assert.equal(replay(userText(typed))[0]?.text, typed);
  for (const record of [
    '<component kit="Acme" ref-id="a" ref-version="4 ref-mode="dark">Button</component>',
    component('Acme', 'a', 'Button', 'variant'),
  ]) {
    const malformed = `Why is this malformed?\n\n${block(record)}`;
    assert.equal(replay(userText(malformed))[0]?.text, malformed);
  }
});

test('a stored model-switch or usage-limit notice replays exactly as it was written', () => {
  for (const notice of [
    { kind: 'status', modelSwitch: { from: 'old-model', to: 'new-model' } },
    { kind: 'error', isError: true, errorKind: 'usage_limit', resetsAt: 3000 },
  ] as const) {
    const original: TranscriptEvent = {
      id: 'notice',
      appSessionId: 'app',
      sourceSessionId: 'app',
      role: 'primary',
      ts: 2000,
      text: 'Notice',
      ...notice,
    };
    assert.deepEqual(
      parseSessionLineEvents(
        'app',
        'provider',
        'primary',
        JSON.parse(JSON.stringify(storedNoticeLine(original))),
      ),
      [original],
    );
  }
});

test('a stored script step replays naming the Script call it ran in', () => {
  const [step] = replay({
    role: 'assistant',
    content: [
      {
        type: 'tool_use',
        id: 'run-1-1',
        name: 'Read',
        input: { file_path: '/repo/a.ts' },
        script_execution: { run_id: 'script-1', outer_tool_use_id: 'script-1' },
      },
    ],
  });
  assert.equal(step.kind, 'tool_call');
  assert.equal(step.parentToolUseId, 'script-1');
});

test('a stored tool result keeps the pictures it was saved with', () => {
  // The app's own transcript files hold the saved paths beside the text.
  const result = replay({
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 't9', content: 'Saved.', images: ['/p/tool-a.jpg'] },
    ],
  }).find((event) => event.kind === 'tool_result');
  assert.equal(result?.text, 'Saved.');
  assert.deepEqual(result?.images, ['/p/tool-a.jpg']);
});

test('stored idle-runtime release notices are hidden on both transcript and Droid notice replay', () => {
  const line = {
    type: 'status',
    id: 'release',
    timestamp: new Date(1).toISOString(),
    text: 'Session runtime released after 30 minutes idle to free memory. Sending a message restores it.',
  };
  assert.deepEqual(parseSessionLineEvents('app', 'provider', 'primary', line), []);
  assert.equal(parseStoredNotice('app', 'provider', 'primary', line), undefined);
  assert.equal(
    parseStoredNotice('app', 'provider', 'primary', { ...line, text: 'Current status' })?.text,
    'Current status',
  );
});
