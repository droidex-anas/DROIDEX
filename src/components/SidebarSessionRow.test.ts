import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionRow, areSessionRowPropsEqual, type SessionRowProps } from './SidebarSessionRow';
import type { SessionSummary } from '@droidex/protocol';

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    appSessionId: 'sess-a',
    provider: 'droid',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: 'Build the thing',
    goal: '',
    cwd: '',
    autonomy: 'off',
    phase: 'completed',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

const NO_WORKSPACE: SessionRowProps['workspace'] = { kind: 'none' };

function makeProps(overrides: Partial<SessionRowProps> = {}): SessionRowProps {
  return {
    session: makeSession(),
    title: 'Build the thing',
    active: false,
    unread: false,
    running: false,
    agentsWorking: false,
    attention: null,
    needsYouCount: 0,
    activityStatus: 'ready',
    modelLabel: 'Model Alpha',
    workspace: NO_WORKSPACE,
    inbox: false,
    design: false,
    renaming: false,
    now: 5_000,
    onSelect: () => undefined,
    onOpenInTab: () => undefined,
    onMenu: () => undefined,
    onRenameCommit: () => undefined,
    onRenameCancel: () => undefined,
    onReply: () => undefined,
    ...overrides,
  };
}

const render = (props: SessionRowProps) => renderToStaticMarkup(createElement(SessionRow, props));

// Stable callbacks shared across prop pairs so only the tested field differs.
const STABLE = {
  onSelect: () => undefined,
  onOpenInTab: () => undefined,
  onMenu: () => undefined,
  onRenameCommit: () => undefined,
  onRenameCancel: () => undefined,
  onReply: () => undefined,
};

test('areSessionRowPropsEqual ignores unrelated session updates', () => {
  const prev = makeProps({ session: makeSession(), ...STABLE });
  const next = makeProps({
    session: makeSession({ contextTokens: 500, tokensIn: 200, tokensOut: 300 }),
    ...STABLE,
  });
  assert.equal(areSessionRowPropsEqual(prev, next), true);
  // The harness title is not row-visible (the resolved `title` prop is), so a
  // title-only summary change must not re-render the row.
  const retitled = makeProps({ session: makeSession({ title: 'New generated' }), ...STABLE });
  assert.equal(areSessionRowPropsEqual(prev, retitled), true);
});

test('areSessionRowPropsEqual detects every row-visible prop change', () => {
  const props = makeProps({ ...STABLE });
  const changes: [Partial<SessionRowProps>, Partial<SessionRowProps>][] = [
    [{}, { session: makeSession({ appSessionId: 'sess-b' }) }],
    [{}, { session: makeSession({ provider: 'codex' }) }],
    [{}, { session: makeSession({ updatedAt: 2_000 }) }],
    [{}, { session: makeSession({ droidProfile: 'alt' }) }],
    [{}, { session: makeSession({ reasoningEffort: 'ultra' }) }],
    [{ title: 'Old' }, { title: 'New' }],
    [{ active: false }, { active: true }],
    [{ unread: false }, { unread: true }],
    [{ running: false }, { running: true }],
    [{ attention: null }, { attention: 'approval' }],
    [{ needsYouCount: 0 }, { needsYouCount: 2 }],
    [{ modelLabel: 'Model Alpha' }, { modelLabel: 'Model Beta' }],
    [{}, { modelReasoningEffort: 'high' }],
    [{}, { session: makeSession({ fastMode: true }) }],
    [
      { workspace: NO_WORKSPACE },
      {
        workspace: {
          kind: 'workspace',
          workspaceCwd: '/repo/app',
          workspaceName: 'app',
        },
      },
    ],
    [{ now: 5_000 }, { now: 35_000 }],
    [{ renaming: false }, { renaming: true }],
    [{ agentsWorking: false }, { agentsWorking: true }],
    // A new callback identity must reach the row, or it would call a stale handler.
    [{}, { onMenu: () => undefined }],
  ];
  for (const [before, after] of changes) {
    assert.equal(
      areSessionRowPropsEqual({ ...props, ...before }, { ...props, ...after }),
      false,
      Object.keys(after).join(),
    );
  }
});

test('SessionRow renders the display title, its actions button, and targets the row by appSessionId', () => {
  const html = render(
    makeProps({
      session: makeSession({ appSessionId: 'sess-a', title: 'Generated' }),
      title: 'Renamed',
    }),
  );
  assert.match(html, /Renamed/);
  assert.doesNotMatch(html, /Generated/);
  assert.match(html, /data-app-session-id="sess-a"/);
  assert.match(render(makeProps()), /aria-label="Actions for Build the thing"/);
});

test('SessionRow in rename mode renders an inline editor instead of the row', () => {
  const html = render(makeProps({ renaming: true, title: 'Old name' }));
  assert.match(html, /aria-label="Rename Old name"/);
  assert.match(html, /value="Old name"/);
  assert.doesNotMatch(html, /data-testid="session-row"/);
});

test('SessionRow: the active row exposes aria-current, an unread row exposes a hidden label', () => {
  assert.match(render(makeProps({ active: true })), /aria-current="true"/);
  assert.doesNotMatch(render(makeProps({ active: false })), /aria-current/);
  assert.match(render(makeProps({ unread: true })), /sr-only">Unread:</);
  assert.doesNotMatch(render(makeProps({ unread: false })), /Unread:/);
});

test('SessionRow counts what the chats it started wait on the user for', () => {
  assert.match(render(makeProps({ needsYouCount: 2 })), /role="img" aria-label="2 waiting on you"/);
  assert.doesNotMatch(render(makeProps()), /waiting on you/);
});

test('SessionRow: the leading mark names in words what is working, and keeps the time', () => {
  const cases: [string, Partial<SessionRowProps>, string][] = [
    ['a running chat', { running: true }, 'working'],
    [
      'an ultracode chat',
      { running: true, session: makeSession({ provider: 'claude', reasoningEffort: 'ultra' }) },
      'working on ultracode',
    ],
    [
      'a high-effort chat',
      { running: true, session: makeSession({ reasoningEffort: 'high' }) },
      'working',
    ],
    // The main agent idles through a wave and wakes when it finishes.
    ['a sleeping chat whose agents work', { agentsWorking: true }, 'agents working'],
    [
      'its own turn back in flight beside its agents',
      { running: true, agentsWorking: true },
      'working',
    ],
  ];
  for (const [name, props, label] of cases) {
    const html = render(makeProps({ now: 60_000, ...props }));
    assert.match(html, /data-icon="spinner"/, name);
    assert.match(html, new RegExp(`aria-label="${label}"`), name);
    assert.match(html, />now</, name);
  }

  const idle = render(makeProps({ now: 60_000 }));
  assert.doesNotMatch(idle, /data-icon="spinner"/);
  assert.match(idle, />now</);
  // A blocked running row shows its waiting status instead of the spinner.
  const blocked = render(
    makeProps({ running: true, attention: 'approval', activityStatus: 'approval', now: 60_000 }),
  );
  assert.match(blocked, /aria-label="Needs approval"/);
  assert.doesNotMatch(blocked, /data-icon="spinner"/);
});

test('SessionRow: idle list rows lead with the linked PR, not a status glyph', () => {
  const html = render(
    makeProps({
      session: makeSession({ provider: 'codex' }),
      activityStatus: 'failed',
      pr: { kind: 'open', checks: 'fail', number: 1 },
    }),
  );
  const pr = html.indexOf('aria-label="Open, checks failing"');
  const harness = html.indexOf('aria-label="Codex chat"');
  assert.ok(pr >= 0 && harness > pr);
  assert.doesNotMatch(html, /aria-label="Failed"/);
});

test('SessionRow: a working list row puts its spinner before its PR', () => {
  const html = render(
    makeProps({ running: true, pr: { kind: 'open', checks: 'pending', number: 1 } }),
  );
  const spinner = html.indexOf('aria-label="working"');
  const pr = html.indexOf('aria-label="Open, checks running"');
  assert.ok(spinner >= 0 && pr > spinner);
});

test('SessionRow: inbox rows name the harness, the workspace and the reason, and the time', () => {
  const html = render(
    makeProps({
      inbox: true,
      detail: 'Ready to start',
      activityStatus: 'plan',
      workspace: { kind: 'workspace', workspaceCwd: '/repo/app', workspaceName: 'app' },
      now: 60_000,
    }),
  );
  assert.match(html, /aria-label="Droid chat"/);
  assert.match(html, />app · Ready to start</);
  assert.match(html, />now</);
});

test('SessionRow: a working inbox row names its state instead of the time', () => {
  const working = render(
    makeProps({
      inbox: true,
      detail: 'Editing files',
      activityStatus: 'working',
      running: true,
      now: 60_000,
    }),
  );
  assert.match(working, /shimmer-text">Editing files</);
  assert.match(working, />Working</);
  assert.doesNotMatch(working, />now</);
});

test('activity status changes invalidate the row memo and expose readable status text', () => {
  const props = makeProps({ ...STABLE, inbox: true, detail: 'Finished' });
  assert.equal(areSessionRowPropsEqual(props, { ...props }), true);
  for (const activityStatus of ['review', 'failed'] as const) {
    const next = { ...props, activityStatus };
    assert.equal(areSessionRowPropsEqual(props, next), false);
    const label = activityStatus === 'review' ? 'Ready to review' : 'Failed';
    const html = render(next);
    assert.ok(html.includes(`aria-label="${label}"`));
  }
});
